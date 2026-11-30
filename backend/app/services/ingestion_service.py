"""Idempotent batch ingestion of job listings.

Pipeline for a batch:
  1. Validate every record individually (one bad record is reported, not fatal).
  2. Compute a deterministic content hash over the *canonicalised* record.
  3. Look up existing rows by natural key (source, external_id) in ONE query.
  4. Classify each record: new | updated (hash differs) | unchanged.
  5. Decide which records need embeddings: new, embedded text changed, embedding missing
     (backfill), or produced by a different embedding model.
  6. Call the embedding API *before* opening the write transaction -- we never hold a DB
     transaction open across a slow network call.
  7. Write all inserts/updates in a single transaction. Any DB error rolls back the whole
     batch and is re-raised (never swallowed), so existing data is never half-updated.

If embeddings are unavailable (no key) or fail, rows are still written with
``embedding = NULL`` ("pending") and a later re-ingest backfills them. A changed text never
keeps its old vector: a stale embedding is worse than none because it silently mis-ranks.
"""

import hashlib
import json
import logging
import time
from dataclasses import dataclass
from datetime import UTC, datetime

from pydantic import ValidationError
from sqlalchemy import select, tuple_, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.models.job import Job
from app.schemas.job import IngestError, IngestStats, JobIn
from app.services.embedding_service import Embedder, EmbeddingError, job_embedding_text

log = logging.getLogger(__name__)


def content_hash(job: JobIn) -> str:
    payload = json.dumps(job.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode()).hexdigest()


def _text_hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


@dataclass
class _Planned:
    job: JobIn
    content_hash: str
    embed_text: str
    embed_hash: str
    existing_id: int | None
    action: str  # insert | update | unchanged
    needs_embedding: bool
    vector: list[float] | None = None


def _validate(raw_jobs: list[dict], stats: IngestStats) -> list[JobIn]:
    valid: list[JobIn] = []
    seen_keys: set[tuple[str, str]] = set()
    for i, raw in enumerate(raw_jobs):
        ext = raw.get("external_id") if isinstance(raw, dict) else None
        try:
            job = JobIn.model_validate(raw)
        except ValidationError as exc:
            msg = "; ".join(
                f"{'.'.join(map(str, e['loc'])) or 'record'}: {e['msg']}" for e in exc.errors()
            )
            stats.errors.append(IngestError(index=i, external_id=ext, error=msg))
            continue
        key = (job.source, job.external_id)
        if key in seen_keys:
            stats.errors.append(
                IngestError(index=i, external_id=ext, error="duplicate (source, external_id) in batch")
            )
            continue
        seen_keys.add(key)
        valid.append(job)
    stats.invalid = len(stats.errors)
    return valid


def ingest_jobs(db: Session, raw_jobs: list[dict], embedder: Embedder | None) -> IngestStats:
    started = time.perf_counter()
    stats = IngestStats(received=len(raw_jobs))
    jobs = _validate(raw_jobs, stats)
    if not jobs:
        stats.duration_ms = round((time.perf_counter() - started) * 1000, 1)
        return stats

    keys = [(j.source, j.external_id) for j in jobs]
    existing = {
        (r.source, r.external_id): r
        for r in db.execute(
            select(
                Job.id,
                Job.source,
                Job.external_id,
                Job.content_hash,
                Job.embedding_text_hash,
                Job.embedding_model,
                Job.embedding.is_not(None).label("has_embedding"),
            ).where(tuple_(Job.source, Job.external_id).in_(keys))
        )
    }
    model_name = embedder.model_name if embedder else None

    plans: list[_Planned] = []
    for j in jobs:
        text = job_embedding_text(j.title, j.company, j.description, j.required_skills, j.preferred_skills)
        e_hash = _text_hash(text)
        c_hash = content_hash(j)
        row = existing.get((j.source, j.external_id))
        if row is None:
            action, needs = "insert", True
        else:
            action = "unchanged" if row.content_hash == c_hash else "update"
            needs = (
                row.embedding_text_hash != e_hash
                or not row.has_embedding
                or (model_name is not None and row.embedding_model != model_name)
            )
        plans.append(_Planned(j, c_hash, text, e_hash, row.id if row else None, action, needs))

    # --- embeddings (outside any write transaction) ---
    to_embed = [p for p in plans if p.needs_embedding]
    if to_embed and embedder is not None:
        try:
            vectors = embedder.embed_documents([p.embed_text for p in to_embed])
            for p, v in zip(to_embed, vectors, strict=True):
                p.vector = v
            stats.embedded = len(to_embed)
        except EmbeddingError as exc:
            # Keep the batches that succeeded before the failure (they were paid for); only
            # the failed / unprocessed jobs stay pending for a later re-ingest.
            for p, v in zip(to_embed, exc.completed, strict=False):
                p.vector = v
            stats.embedded = len(exc.completed)
            stats.embedding_error = str(exc)
            log.error("embedding failed during ingest", extra={"fields": {
                "n": len(to_embed), "kept": len(exc.completed), "code": exc.code, "transient": exc.transient}})
    stats.embedding_pending = sum(1 for p in to_embed if p.vector is None)

    # --- single write transaction ---
    now = datetime.now(UTC)
    inserts, updates = [], []
    for p in plans:
        base = p.job.model_dump()
        if p.action == "insert":
            inserts.append(
                {
                    **base,
                    "content_hash": p.content_hash,
                    "embedding": p.vector,
                    "embedding_text_hash": p.embed_hash if p.vector else None,
                    "embedding_model": model_name if p.vector else None,
                }
            )
        elif p.action == "update" or p.vector is not None or p.needs_embedding:
            row: dict = {"id": p.existing_id, "updated_at": now}
            if p.action == "update":
                row.update(base, content_hash=p.content_hash)
            if p.vector is not None:
                row.update(embedding=p.vector, embedding_text_hash=p.embed_hash, embedding_model=model_name)
            else:
                old_hash = existing[(p.job.source, p.job.external_id)].embedding_text_hash
                if old_hash is not None and old_hash != p.embed_hash:
                    # Text changed but we could not re-embed: drop the stale vector.
                    row.update(embedding=None, embedding_text_hash=None, embedding_model=None)
            if len(row) > 2:
                updates.append(row)

    try:
        if inserts:
            stmt = pg_insert(Job).values(inserts)
            # Guards against a concurrent ingest inserting the same key between our SELECT
            # and INSERT: the later writer wins instead of the request failing.
            stmt = stmt.on_conflict_do_update(
                constraint="uq_jobs_source_external_id",
                set_={c: stmt.excluded[c] for c in inserts[0] if c not in ("source", "external_id")}
                | {"updated_at": now},
            )
            db.execute(stmt)
        if updates:
            db.execute(update(Job), updates)  # bulk UPDATE by primary key
        db.commit()
    except Exception:
        db.rollback()
        log.exception("ingest transaction rolled back", extra={"fields": {"records": len(plans)}})
        raise

    stats.inserted = sum(p.action == "insert" for p in plans)
    stats.updated = sum(p.action == "update" for p in plans)
    stats.unchanged = sum(p.action == "unchanged" for p in plans)
    stats.duration_ms = round((time.perf_counter() - started) * 1000, 1)
    log.info("ingest complete", extra={"fields": stats.model_dump(exclude={"errors"})})
    return stats
