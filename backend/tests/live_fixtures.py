"""Fixtures for live Gemini tests (imported by the live test modules only).

* live_job_index (function scope): every live test starts from the per-test-clean database
  (conftest truncates after each test) and re-ingests the 220 synthetic jobs. Vectors come
  from the real-embedding cache, or from Gemini on a miss -- so re-ingesting is cheap without
  ever sharing database state between tests.
  A transient prefetch failure is remembered for the session (JOB_INDEX_GATE): later tests
  that need the index skip at once with the original reason instead of re-spending quota.
* live_jobs_without_embeddings (function scope): the same 220 real job rows with embeddings
  left pending (NULL) and no embedding API calls -- for the agent test, which verifies function
  calling, not semantic quality.
* live_extractions (session scope): real Gemini extraction of the three synthetic sample
  resumes, done once per session and held in memory only (never written to the cache).
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from sqlalchemy import func, select

from app.core.config import get_settings
from app.models.job import Job
from app.schemas.job import JobIn
from app.services.document_service import strip_injection
from app.services.embedding_service import get_embedder, job_embedding_text
from app.services.ingestion_service import ingest_jobs
from app.services.llm_service import get_llm
from app.services.resume_parser import extract_with_llm
from tests.live_support import (
    DEFAULT_CACHE,
    JOB_INDEX_GATE,
    CachingEmbedder,
    EmbeddingCache,
    refresh_requested,
    skip_if_transient,
)

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = ROOT / "data" / "sample_resumes"


@pytest.fixture
def live_job_index(db):
    seed = _seed()
    assert db.scalar(select(func.count()).select_from(Job)) == 0, "live test started with stale job rows"
    if JOB_INDEX_GATE.failure is not None:  # an earlier test already hit a transient failure
        pytest.skip(JOB_INDEX_GATE.failure)
    inner = get_embedder()
    caching = CachingEmbedder(inner, EmbeddingCache.load(DEFAULT_CACHE, get_settings().embedding_dim),
                              refresh=refresh_requested())
    texts = []
    for raw in seed:
        j = JobIn.model_validate(raw)  # same canonicalisation as ingestion -> identical text
        texts.append(job_embedding_text(j.title, j.company, j.description, j.required_skills, j.preferred_skills))
    # Fills the cache. Transient failure -> skip and remember for the session; permanent -> fail.
    JOB_INDEX_GATE.run(lambda: caching.embed_documents(texts))
    stats = ingest_jobs(db, seed, caching)  # every text is now a cache hit: no API calls
    assert stats.embedding_error is None and stats.embedding_pending == 0 and stats.embedded == len(seed), stats
    return {"embedder": caching, "query_embedder": inner, "source": caching.source_report(), "jobs": len(seed)}


def _seed() -> list[dict]:
    return json.loads((ROOT / "data" / "seed_jobs.json").read_text(encoding="utf-8"))


@pytest.fixture
def live_jobs_without_embeddings(db):
    """Real synthetic job rows, embeddings pending (NULL). No embedding API calls at all."""
    seed = _seed()
    assert db.scalar(select(func.count()).select_from(Job)) == 0, "live test started with stale job rows"
    stats = ingest_jobs(db, seed, None)
    assert stats.inserted == len(seed) and stats.embedded == 0 and stats.embedding_pending == len(seed), stats
    assert db.scalar(select(func.count()).select_from(Job).where(Job.embedding.is_not(None))) == 0
    return {"jobs": len(seed), "embeddings": "none (pending/NULL)"}


@pytest.fixture(scope="session")
def live_extractions():
    llm = get_llm()
    assert llm is not None
    out = {}
    for path in sorted(SAMPLES.glob("*.txt")):
        text = path.read_text(encoding="utf-8")
        sanitized, _ = strip_injection(text)
        with skip_if_transient("resume extraction"):
            out[path.name] = {"text": sanitized, "outcome": extract_with_llm(llm, sanitized)}
    return out
