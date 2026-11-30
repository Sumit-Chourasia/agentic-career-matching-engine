from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, defer

from app.api.deps import require_admin
from app.api.errors import error_responses
from app.core.config import get_settings
from app.db.session import get_db
from app.models.job import Job
from app.schemas.job import IngestRequest, IngestStats, JobListResponse, JobOut
from app.services.embedding_service import Embedder, get_embedder
from app.services.ingestion_service import ingest_jobs
from app.services.retrieval_service import job_out

router = APIRouter(prefix="/jobs", tags=["jobs"])


@router.post("/ingest", response_model=IngestStats, dependencies=[Depends(require_admin)])
def ingest(
    body: IngestRequest,
    db: Session = Depends(get_db),
    embedder: Embedder | None = Depends(get_embedder),
) -> IngestStats:
    limit = get_settings().ingest_max_batch
    if len(body.jobs) > limit:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, f"max {limit} jobs per batch")
    return ingest_jobs(db, body.jobs, embedder)


@router.get("", response_model=JobListResponse)
def list_jobs(
    db: Session = Depends(get_db),
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
) -> JobListResponse:
    total = db.scalar(select(func.count()).select_from(Job))
    rows = db.execute(
        select(Job, Job.embedding.is_not(None))
        .options(defer(Job.embedding), defer(Job.search_tsv))
        .order_by(Job.date_posted.desc().nulls_last(), Job.id)
        .limit(limit)
        .offset(offset)
    )
    return JobListResponse(total=total, items=[job_out(j, has) for j, has in rows])


@router.get("/{job_id}", response_model=JobOut, responses=error_responses(404))
def get_job(job_id: int, db: Session = Depends(get_db)) -> JobOut:
    row = db.execute(
        select(Job, Job.embedding.is_not(None)).options(defer(Job.embedding), defer(Job.search_tsv)).where(Job.id == job_id)
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "job not found")
    return job_out(row[0], row[1])
