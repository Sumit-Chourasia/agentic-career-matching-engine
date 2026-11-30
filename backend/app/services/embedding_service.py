"""Text embeddings via the Gemini API (google-genai SDK).

Model: gemini-embedding-001 (configurable). It supports ``task_type`` -- we embed job
postings as RETRIEVAL_DOCUMENT and search queries as RETRIEVAL_QUERY, an asymmetric setup
that measurably helps short-query -> long-document retrieval. We request 768 dimensions
(Matryoshka truncation of the native 3072): 4x smaller storage, fits pgvector's 2000-dim
HNSW index limit, with small quality loss. Truncated vectors are NOT unit-norm, so we
L2-normalise client-side; cosine distance in pgvector then behaves as expected.

Quota handling (see services/gemini_retry.py):
  * a client-side pacer limits texts/minute BEFORE sending (EMBEDDING_MAX_TEXTS_PER_MINUTE)
  * transient errors are retried honouring the server's retry delay, with a cap
  * if a later batch fails, the error carries the vectors already received
    (``EmbeddingError.completed``) so callers can keep them instead of paying again

When no API key is configured ``get_embedder()`` returns None, and callers degrade
explicitly (jobs stored as "embedding pending"; search ranks without the semantic signal)
rather than inventing vectors.
"""

import logging
import math
import time
from typing import Protocol

from google import genai
from google.genai import types

from app.core.config import get_settings
from app.services.gemini_retry import GeminiError, RetryPolicy, TextRatePacer, call_with_retries

log = logging.getLogger(__name__)


class EmbeddingError(GeminiError):
    """Embedding failed. `completed` holds vectors for the leading texts that DID succeed
    (in input order), so a failure in batch k does not discard batches 1..k-1."""

    def __init__(self, message: str, *, completed: list[list[float]] | None = None, **kw):  # noqa: ANN003
        super().__init__(message, **kw)
        self.completed = completed or []


class Embedder(Protocol):
    model_name: str

    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    def embed_query(self, text: str) -> list[float]: ...


def l2_normalize(vec: list[float]) -> list[float]:
    norm = math.sqrt(sum(x * x for x in vec))
    if norm == 0:
        raise EmbeddingError("embedding model returned a zero vector")
    return [x / norm for x in vec]


class GeminiEmbedder:
    def __init__(self, api_key: str, model: str, dim: int, batch_size: int, timeout_s: float,
                 *, policy: RetryPolicy | None = None, pacer: TextRatePacer | None = None):
        self.model_name = model
        self.dim = dim
        self.pacer = pacer or TextRatePacer(0)
        # A batch can never be larger than the per-minute budget.
        limit = self.pacer.max_per_minute
        self.batch_size = min(batch_size, limit) if limit > 0 else batch_size
        self.policy = policy or RetryPolicy(max_attempts=4)
        self._client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=int(timeout_s * 1000)))

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        out: list[list[float]] = []
        for i in range(0, len(texts), self.batch_size):
            try:
                out.extend(self._embed(texts[i : i + self.batch_size], "RETRIEVAL_DOCUMENT"))
            except EmbeddingError as exc:
                exc.completed = list(out)  # earlier batches succeeded: hand them back
                raise
        return out

    def embed_query(self, text: str) -> list[float]:
        return self._embed([text], "RETRIEVAL_QUERY")[0]

    def _embed(self, texts: list[str], task_type: str) -> list[list[float]]:
        config = types.EmbedContentConfig(task_type=task_type, output_dimensionality=self.dim)
        started = time.perf_counter()
        resp = call_with_retries(
            lambda: self._client.models.embed_content(model=self.model_name, contents=texts, config=config),
            policy=self.policy, error_cls=EmbeddingError, op="embedding",
            before_attempt=lambda: self.pacer.acquire(len(texts)),
        )
        embeddings = resp.embeddings or []
        if len(embeddings) != len(texts):
            raise EmbeddingError(f"expected {len(texts)} embeddings, got {len(embeddings)}")
        vectors = []
        for e in embeddings:
            if not e.values or len(e.values) != self.dim:
                raise EmbeddingError(f"unexpected embedding dimension {len(e.values or [])}")
            vectors.append(l2_normalize(list(e.values)))
        log.info("embeddings generated", extra={"fields": {
            "n": len(texts), "task": task_type, "ms": round((time.perf_counter() - started) * 1000, 1)}})
        return vectors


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
            policy=RetryPolicy(max_attempts=s.embedding_max_attempts, max_wait_s=s.gemini_max_retry_wait_s,
                               max_504_retries=s.gemini_max_504_retries),
            pacer=TextRatePacer(s.embedding_max_texts_per_minute),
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
