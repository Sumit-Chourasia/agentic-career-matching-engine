import copy
import json
from pathlib import Path

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.job import Job
from app.schemas.job import JobIn
from app.services.ingestion_service import ingest_jobs
from tests.conftest import FailingEmbedder, HashingEmbedder

SEED = Path(__file__).resolve().parents[1] / "data" / "seed_jobs.json"


def make_job(ext: str = "j-1", **overrides) -> dict:
    job = {
        "source": "unit",
        "external_id": ext,
        "title": "Backend Engineer",
        "company": "Example Co",
        "description": "Build Python APIs with FastAPI and PostgreSQL for our scheduling product.",
        "required_skills": ["Python", "FastAPI", "Postgres"],
        "preferred_skills": ["Docker", "python"],
        "experience_min": 2,
        "experience_max": 5,
        "salary_min": 120000,
        "salary_max": 150000,
        "location": "Remote (US)",
        "remote_type": "Remote",
        "employment_type": "full-time",
        "company_size": "startup",
        "date_posted": "2026-11-20",
    }
    job.update(overrides)
    return job


def count(db: Session) -> int:
    return db.scalar(select(func.count()).select_from(Job))


def test_insert_canonicalises_and_embeds(db, embedder):
    stats = ingest_jobs(db, [make_job("a"), make_job("b")], embedder)
    assert (stats.inserted, stats.updated, stats.unchanged, stats.embedded) == (2, 0, 0, 2)
    job = db.scalar(select(Job).where(Job.external_id == "a"))
    assert job.required_skills == ["python", "fastapi", "postgresql"]
    # 'python' duplicated into preferred is removed (required wins); aliases normalised.
    assert job.preferred_skills == ["docker"]
    assert job.remote_type == "remote" and job.employment_type == "full_time"
    assert job.embedding is not None and len(job.embedding) == 768
    assert job.embedding_model == embedder.model_name


def test_reingest_unchanged_skips_embedding(db, embedder):
    ingest_jobs(db, [make_job()], embedder)
    calls = embedder.texts_embedded
    stats = ingest_jobs(db, [make_job()], embedder)
    assert (stats.inserted, stats.updated, stats.unchanged, stats.embedded) == (0, 0, 1, 0)
    assert embedder.texts_embedded == calls


def test_hash_is_insensitive_to_skill_spelling(db, embedder):
    ingest_jobs(db, [make_job()], embedder)
    stats = ingest_jobs(db, [make_job(required_skills=["python", "fastapi", "PostgreSQL"])], embedder)
    assert stats.unchanged == 1


def test_metadata_change_updates_without_reembedding(db, embedder):
    ingest_jobs(db, [make_job()], embedder)
    before = list(db.scalar(select(Job.embedding)))
    stats = ingest_jobs(db, [make_job(salary_max=170000)], embedder)
    assert (stats.updated, stats.embedded) == (1, 0)
    db.expire_all()
    job = db.scalar(select(Job))
    assert job.salary_max == 170000
    assert list(job.embedding) == before


def test_text_change_triggers_reembedding(db, embedder):
    ingest_jobs(db, [make_job()], embedder)
    stats = ingest_jobs(db, [make_job(description="Completely different role building Kubernetes operators in Go.")], embedder)
    assert (stats.updated, stats.embedded) == (1, 1)


def test_invalid_records_reported_valid_ones_ingested(db, embedder):
    batch = [
        make_job("ok"),
        make_job("bad-salary", salary_min=200000, salary_max=100000),
        make_job("bad-remote", remote_type="sometimes"),
        {k: v for k, v in make_job("no-title").items() if k != "title"},
        make_job("ok"),  # duplicate key in same batch
        "not even an object",
    ]
    stats = ingest_jobs(db, batch, embedder)
    assert stats.inserted == 1
    assert stats.invalid == 5
    assert {e.index for e in stats.errors} == {1, 2, 3, 4, 5}
    assert any("salary_min" in e.error for e in stats.errors)
    assert count(db) == 1


def test_no_embedder_marks_pending_then_backfills(db):
    stats = ingest_jobs(db, [make_job("a"), make_job("b")], None)
    assert (stats.inserted, stats.embedded, stats.embedding_pending) == (2, 0, 2)
    assert db.scalar(select(func.count()).where(Job.embedding.is_(None))) == 2

    emb = HashingEmbedder()
    stats = ingest_jobs(db, [make_job("a"), make_job("b")], emb)
    assert (stats.unchanged, stats.embedded, stats.embedding_pending) == (2, 2, 0)
    db.expire_all()
    assert db.scalar(select(func.count()).where(Job.embedding.is_(None))) == 0


def test_embedding_failure_drops_stale_vector_but_keeps_data(db, embedder):
    ingest_jobs(db, [make_job()], embedder)
    stats = ingest_jobs(db, [make_job(description="A new description about data pipelines in Spark and Airflow.")], FailingEmbedder())
    assert stats.updated == 1 and stats.embedding_pending == 1
    assert "outage" in stats.embedding_error
    db.expire_all()
    job = db.scalar(select(Job))
    assert "Spark" in job.description
    assert job.embedding is None  # stale vector must not survive a text change


def test_db_error_rolls_back_whole_batch(db, embedder, monkeypatch):
    ingest_jobs(db, [make_job("existing")], embedder)
    real_execute = db.execute
    calls = {"n": 0}

    def flaky_execute(stmt, *args, **kwargs):
        # Fail on the UPDATE that follows the INSERT inside the write transaction.
        if getattr(stmt, "is_update", False):
            raise RuntimeError("simulated DB failure")
        calls["n"] += 1
        return real_execute(stmt, *args, **kwargs)

    monkeypatch.setattr(db, "execute", flaky_execute)
    with pytest.raises(RuntimeError, match="simulated"):
        ingest_jobs(db, [make_job("new-1"), make_job("existing", salary_max=999000)], embedder)
    monkeypatch.undo()
    db.expire_all()
    assert count(db) == 1  # the INSERT of new-1 was rolled back too
    assert db.scalar(select(Job.salary_max)) == 150000


def test_seed_dataset_is_valid_and_labelled_synthetic():
    data = json.loads(SEED.read_text(encoding="utf-8"))
    assert len(data) >= 200
    parsed = [JobIn.model_validate(j) for j in data]
    assert all(j.is_synthetic and j.source == "synthetic_demo" for j in parsed)
    assert len({j.external_id for j in parsed}) == len(parsed)
    assert {j.remote_type for j in parsed} == {"remote", "hybrid", "onsite"}
    assert "internship" in {j.employment_type for j in parsed}
    assert all(len(j.required_skills) >= 3 for j in parsed)
    assert len({j.description for j in parsed}) == len(parsed)


def test_seed_full_dataset_through_pipeline(db, embedder):
    data = json.loads(SEED.read_text(encoding="utf-8"))
    stats = ingest_jobs(db, data, embedder)
    assert stats.invalid == 0 and stats.inserted == len(data) and stats.embedded == len(data)
    again = ingest_jobs(db, copy.deepcopy(data), embedder)
    assert again.unchanged == len(data) and again.embedded == 0
