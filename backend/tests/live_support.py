"""Support for LIVE Gemini tests: real-embedding cache and transient-failure skips.

Embedding cache
    Stores GENUINE Gemini vectors for synthetic JOB texts only, so repeated live runs don't
    re-embed 220 jobs (~220 quota units) every time. Never stores resume or personal data: it
    refuses any text that is not in the job-embedding format ("Title: ...").
    * key   = "<model>|<dims>|sha256(<exact embedded text>)"
    * file  = backend/.cache/live_embeddings/job_embeddings.json (gitignored)
    * write = temp file + os.replace (atomic); load validates every vector (length, finite,
              unit norm) and drops bad entries; a corrupted file is moved aside and rebuilt
    * LIVE_REFRESH_EMBEDDINGS=1 ignores cached vectors and fetches fresh ones (once per session)

Skip policy
    Only recognised TRANSIENT external failures after retries -- HTTP 429, 503, 504 and network
    timeouts -- become `pytest.skip("NOT VERIFIED: ...")`. Everything else (invalid key 400/401/
    403, unknown model 404, 500/502, malformed or schema-invalid output, application bugs,
    unexpected exceptions) propagates and FAILS the test.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import math
import os
import re
import tempfile
import time
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

import pytest

from app.services.embedding_service import EmbeddingError
from app.services.gemini_retry import GeminiError

log = logging.getLogger(__name__)
ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CACHE = ROOT / ".cache" / "live_embeddings" / "job_embeddings.json"
CACHE_VERSION = 1
SKIPPABLE = {429: "quota exceeded", 503: "temporarily unavailable", 504: "deadline exceeded"}


# ------------------------------------------------------------------ skip policy
def skip_reason(exc: BaseException, what: str) -> str | None:
    """The NOT VERIFIED reason for a transient external failure, or None if it must fail."""
    if not isinstance(exc, GeminiError) or not exc.transient:
        return None
    if exc.code in SKIPPABLE:
        return f"NOT VERIFIED: Gemini {what} {SKIPPABLE[exc.code]} ({exc.code})"
    if exc.code is None:
        return f"NOT VERIFIED: Gemini {what} network timeout"
    return None  # 500/502: server bugs are reported as failures, not hidden


@contextlib.contextmanager
def skip_if_transient(what: str) -> Iterator[None]:
    try:
        yield
    except GeminiError as exc:
        reason = skip_reason(exc, what)
        if reason is None:
            raise
        pytest.skip(reason)


def skip_if_transient_meta(code: int | None, transient: bool | None, what: str) -> None:
    """Same policy for failures the app records instead of raising (e.g. extraction_meta)."""
    if transient:
        reason = skip_reason(GeminiError("recorded", code=code, transient=True), what)
        if reason:
            pytest.skip(reason)


_CODE_IN_MESSAGE = re.compile(r"\((\d{3})\)")


def classify_agent_reply(body: dict) -> None:
    """Skip (NOT VERIFIED) when an agent reply failed for a transient Gemini reason; return
    normally otherwise, so the caller's assertions decide pass/fail.

    * stopped_reason == "model_error": uses the structured `model_error` {code, transient}
    * a tool failed with error_kind == "model_unavailable" (transient drafting-model outage):
      the HTTP code is parsed from the tool's error text, e.g. "Gemini request failed (503): ..."
    Permanent model errors and every other tool error are NOT skipped."""
    if body.get("stopped_reason") == "model_error":
        err = body.get("model_error") or {}
        skip_if_transient_meta(err.get("code"), err.get("transient"), "agent chat")
    for t in body.get("tool_calls") or []:
        if t.get("error_kind") == "model_unavailable":
            m = _CODE_IN_MESSAGE.search(t.get("error") or "")
            skip_if_transient_meta(int(m.group(1)) if m else None, True, "outreach drafting")


class PrefetchGate:
    """Session-wide memory of a transient job-index prefetch failure.

    The first transient failure (quota/unavailable/deadline/timeout) is recorded; every later
    test that needs the same prefetch skips at once with the ORIGINAL reason instead of retrying
    the 220-job embedding batch and burning quota again. Permanent errors are re-raised and are
    never recorded, so they fail every time."""

    def __init__(self) -> None:
        self.failure: str | None = None

    def run(self, prefetch) -> None:  # noqa: ANN001
        if self.failure is not None:
            pytest.skip(self.failure)
        try:
            prefetch()
        except GeminiError as exc:
            reason = skip_reason(exc, "job embedding")
            if reason is None:
                raise
            self.failure = reason
            pytest.skip(reason)


JOB_INDEX_GATE = PrefetchGate()  # one per pytest session (module state)


# ------------------------------------------------------------------ cache
def text_key(model: str, dims: int, text: str) -> str:
    return f"{model}|{dims}|{hashlib.sha256(text.encode('utf-8')).hexdigest()}"


def _valid_vector(v: object, dims: int) -> bool:
    if not isinstance(v, list) or len(v) != dims:
        return False
    if not all(isinstance(x, (int, float)) and math.isfinite(x) for x in v):
        return False
    return abs(math.sqrt(sum(x * x for x in v)) - 1.0) < 1e-3  # we store L2-normalised vectors


@dataclass
class EmbeddingCache:
    path: Path = DEFAULT_CACHE
    entries: dict[str, list[float]] = field(default_factory=dict)
    invalid_dropped: int = 0
    recovered_from_corruption: bool = False

    @classmethod
    def load(cls, path: Path, dims: int) -> EmbeddingCache:
        cache = cls(path=path)
        if not path.exists():
            return cache
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or data.get("version") != CACHE_VERSION or not isinstance(data.get("entries"), dict):
                raise ValueError("unexpected cache structure")
        except (OSError, ValueError) as exc:  # JSONDecodeError is a ValueError
            backup = path.with_name(f"{path.name}.corrupt-{int(time.time())}")
            with contextlib.suppress(OSError):
                path.replace(backup)
            log.warning("embedding cache unreadable; moved aside", extra={"fields": {"error": type(exc).__name__}})
            cache.recovered_from_corruption = True
            return cache
        for key, vec in data["entries"].items():
            parts = key.split("|")
            if len(parts) == 3 and parts[1].isdigit() and _valid_vector(vec, int(parts[1])):
                cache.entries[key] = [float(x) for x in vec]
            else:
                cache.invalid_dropped += 1
        return cache

    def get(self, key: str, dims: int) -> list[float] | None:
        v = self.entries.get(key)
        return v if v is not None and _valid_vector(v, dims) else None

    def put(self, key: str, vector: list[float], dims: int) -> None:
        if not _valid_vector(vector, dims):
            raise ValueError("refusing to cache an invalid vector")
        self.entries[key] = vector

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".tmp-", suffix=".json")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump({"version": CACHE_VERSION, "entries": self.entries}, f)
            os.replace(tmp, self.path)  # atomic on the same filesystem
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(tmp)
            raise


_FRESH_THIS_SESSION: set[str] = set()


class CachingEmbedder:
    """Wraps the REAL GeminiEmbedder. Cached entries are earlier genuine Gemini outputs; misses
    go to Gemini. embed_query is never cached (queries and resumes always hit the API)."""

    def __init__(self, inner, cache: EmbeddingCache, *, refresh: bool = False):  # noqa: ANN001
        self.inner = inner
        self.cache = cache
        self.refresh = refresh
        self.model_name = inner.model_name
        self.dims = inner.dim
        self.cache_hits = 0
        self.gemini_texts = 0

    def _key(self, text: str) -> str:
        return text_key(self.model_name, self.dims, text)

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        bad = [t for t in texts if not t.startswith("Title: ")]
        if bad:
            raise ValueError("CachingEmbedder only caches job-embedding texts")
        out: list[list[float] | None] = [None] * len(texts)
        misses: list[int] = []
        for i, t in enumerate(texts):
            k = self._key(t)
            cached = self.cache.get(k, self.dims)
            if cached is not None and (not self.refresh or k in _FRESH_THIS_SESSION):
                out[i] = cached
                self.cache_hits += 1
            else:
                misses.append(i)
        if misses:
            try:
                fresh = self.inner.embed_documents([texts[i] for i in misses])
            except EmbeddingError as exc:
                self._store(texts, misses[: len(exc.completed)], exc.completed, out)
                prefix = []
                for v in out:
                    if v is None:
                        break
                    prefix.append(v)
                raise EmbeddingError(str(exc), completed=prefix, code=exc.code, transient=exc.transient,
                                     retry_after=exc.retry_after) from exc
            self._store(texts, misses, fresh, out)
        return out  # type: ignore[return-value]

    def _store(self, texts: list[str], idx: list[int], vectors: list[list[float]], out: list) -> None:
        for i, v in zip(idx, vectors, strict=True):
            k = self._key(texts[i])
            self.cache.put(k, v, self.dims)
            _FRESH_THIS_SESSION.add(k)
            out[i] = v
            self.gemini_texts += 1
        if idx:
            self.cache.save()

    def embed_query(self, text: str) -> list[float]:
        return self.inner.embed_query(text)

    def source_report(self) -> dict:
        return {"from_cache": self.cache_hits, "from_gemini": self.gemini_texts, "refresh_requested": self.refresh,
                "cache_file": str(self.cache.path.relative_to(ROOT)) if self.cache.path.is_relative_to(ROOT) else "custom",
                "invalid_cache_entries_dropped": self.cache.invalid_dropped,
                "cache_recovered_from_corruption": self.cache.recovered_from_corruption}


def refresh_requested() -> bool:
    return os.environ.get("LIVE_REFRESH_EMBEDDINGS", "").strip() == "1"
