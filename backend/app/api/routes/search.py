from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_owned_resume, optional_session_id
from app.api.errors import error_responses
from app.db.session import get_db
from app.models.resume import Resume
from app.schemas.resume import CandidateProfile
from app.schemas.search import SearchRequest, SearchResponse
from app.services.embedding_service import Embedder, get_embedder
from app.services.retrieval_service import hybrid_search

router = APIRouter(prefix="/jobs", tags=["search"])


@router.post("/search", response_model=SearchResponse, responses=error_responses(401, 404))
def search_jobs(
    body: SearchRequest,
    db: Session = Depends(get_db),
    embedder: Embedder | None = Depends(get_embedder),
    session_id: str | None = Depends(optional_session_id),
) -> SearchResponse:
    """Hybrid job search. See services/retrieval_service.py for the pipeline.

    With `resume_id` (requires X-Session-ID), the resume's profile supplies candidate skills,
    experience and salary for ranking, and its embedding is used as the query vector when
    no `query` text is given.
    """
    profile = query_vector = None
    if body.resume_id is not None:
        if session_id is None:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "X-Session-ID required to search with a resume")
        resume = get_owned_resume(db, body.resume_id, session_id)
        if resume.structured_profile:
            profile = CandidateProfile.model_validate(resume.structured_profile)
        query_vector = db.scalar(select(Resume.embedding).where(Resume.id == resume.id))
        query_vector = None if query_vector is None else list(query_vector)
    return hybrid_search(db, body, embedder, profile=profile, query_vector=query_vector)
