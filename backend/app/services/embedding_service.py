"""Text embeddings via the Gemini API (google-genai SDK).

Model: gemini-embedding-001 (configurable). It supports ``task_type`` -- we embed job
postings as RETRIEVAL_DOCUMENT and search queries as RETRIEVAL_QUERY, an asymmetric setup
that measurably helps short-query -> long-document retrieval. We request 768 dimensions
(Matryoshka truncation of the native 3072): 4x smaller storage, fits pgvector's 2000-dim
HNSW index limit, with small quality loss. Truncated vectors are NOT unit-norm, so we
L2-normalise client-side; cosine distance in pgvector then behaves as expected.

When no API key is configured ``get_embedder()`` returns None, and callers degrade
explicitly (jobs stored as "embedding pending"; search ranks without the semantic signal)
rather than inventing vectors.
"""

import logging
import math
import time
from typing import Protocol

from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from app.core.config import get_settings

log = logging.getLogger(__name__)


class EmbeddingError(RuntimeError):
    pass


class Embedder(Protocol):
    model_name: str

    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    def embed_query(self, text: str) -> list[float]: ...


def l2_normalize(vec: list[float]) -> list[float]:
    norm = math.sqrt(sum(x * x for x in vec))
    if norm == 0:
        raise EmbeddingError("embedding model returned a zero vector")
    return [x / norm for x in vec]


_RETRYABLE = {429, 500, 502, 503, 504}


class GeminiEmbedder:
    def __init__(self, api_key: str, model: str, dim: int, batch_size: int, timeout_s: float):
        self.model_name = model
        self.dim = dim
        self.batch_size = batch_size
        self._client = genai.Client(
            api_key=api_key, http_options=types.HttpOptions(timeout=int(timeout_s * 1000))
        )

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        out: list[list[float]] = []
        for i in range(0, len(texts), self.batch_size):
            out.extend(self._embed(texts[i : i + self.batch_size], "RETRIEVAL_DOCUMENT"))
        return out

    def embed_query(self, text: str) -> list[float]:
        return self._embed([text], "RETRIEVAL_QUERY")[0]

    def _embed(self, texts: list[str], task_type: str, max_attempts: int = 4) -> list[list[float]]:
        config = types.EmbedContentConfig(task_type=task_type, output_dimensionality=self.dim)
        for attempt in range(1, max_attempts + 1):
            started = time.perf_counter()
            try:
                resp = self._client.models.embed_content(
                    model=self.model_name, contents=texts, config=config
                )
            except genai_errors.APIError as exc:
                if exc.code in _RETRYABLE and attempt < max_attempts:
                    backoff = 2 ** (attempt - 1)
                    log.warning(
                        "embedding retry",
                        extra={"fields": {"code": exc.code, "attempt": attempt, "sleep_s": backoff}},
                    )
                    time.sleep(backoff)
                    continue
                raise EmbeddingError(f"Gemini embedding failed ({exc.code}): {exc.message}") from exc
            except Exception as exc:  # network errors, timeouts
                if attempt < max_attempts:
                    time.sleep(2 ** (attempt - 1))
                    continue
                raise EmbeddingError(f"Gemini embedding failed: {exc}") from exc

            elapsed_ms = (time.perf_counter() - started) * 1000
            embeddings = resp.embeddings or []
            if len(embeddings) != len(texts):
                raise EmbeddingError(f"expected {len(texts)} embeddings, got {len(embeddings)}")
            vectors = []
            for e in embeddings:
                if not e.values or len(e.values) != self.dim:
                    raise EmbeddingError(f"unexpected embedding dimension {len(e.values or [])}")
                vectors.append(l2_normalize(list(e.values)))
            log.info(
                "embeddings generated",
                extra={"fields": {"n": len(texts), "task": task_type, "ms": round(elapsed_ms, 1)}},
            )
            return vectors
        raise EmbeddingError("unreachable")


_embedder: GeminiEmbedder | None = None


def get_embedder() -> Embedder | None:
    """FastAPI dependency. Returns None (not a fake) when Gemini is not configured."""
    global _embedder
    s = get_settings()
    if not s.gemini_api_key:
        return None
    if _embedder is None:
        _embedder = GeminiEmbedder(
            s.gemini_api_key,
            s.gemini_embedding_model,
            s.embedding_dim,
            s.embedding_batch_size,
            s.llm_timeout_s,
        )
    return _embedder


def job_embedding_text(title: str, company: str, description: str, required: list[str],
                       preferred: list[str]) -> str:
    """The exact text embedded for a job. Its hash decides whether re-embedding is needed,
    so salary/location edits don't trigger (paid) embedding calls."""
    parts = [
        f"Title: {title}",
        f"Company: {company}",
        f"Required skills: {', '.join(required)}" if required else "",
        f"Preferred skills: {', '.join(preferred)}" if preferred else "",
        description,
    ]
    return "\n".join(p for p in parts if p)
