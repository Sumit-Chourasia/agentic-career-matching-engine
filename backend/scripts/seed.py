"""Load data/seed_jobs.json through the real ingestion pipeline.

Idempotent: rerunning skips unchanged jobs, and backfills embeddings only for jobs stored
without one (e.g. seeded before GEMINI_API_KEY was configured).

    python -m scripts.seed
"""

import json
import sys
from pathlib import Path

from app.core.logging import configure_logging
from app.db.session import SessionLocal
from app.services.embedding_service import get_embedder
from app.services.ingestion_service import ingest_jobs

DATA = Path(__file__).resolve().parents[1] / "data" / "seed_jobs.json"


def main(batch_size: int = 100) -> int:
    configure_logging("WARNING")
    jobs = json.loads(DATA.read_text(encoding="utf-8"))
    embedder = get_embedder()
    if embedder is None:
        print("GEMINI_API_KEY not set: jobs will be stored with embeddings pending.")
    totals: dict[str, int] = {}
    with SessionLocal() as db:
        for i in range(0, len(jobs), batch_size):
            stats = ingest_jobs(db, jobs[i : i + batch_size], embedder)
            for k, v in stats.model_dump(exclude={"errors", "embedding_error", "duration_ms"}).items():
                totals[k] = totals.get(k, 0) + v
            if stats.errors:
                print("invalid records:", [e.model_dump() for e in stats.errors])
            if stats.embedding_error and embedder is not None:
                print("embedding error:", stats.embedding_error)
                # Don't keep hitting an exhausted quota: store the remaining jobs now and leave
                # their embeddings pending. Re-running embeds only the pending ones.
                print("continuing without embeddings; rerun `python -m scripts.seed` later to backfill.")
                embedder = None
    print("seed totals:", totals)
    return 0 if totals.get("invalid", 0) == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
