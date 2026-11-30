"""Resume endpoints.

Phase 2 ships the matching interface; upload/extraction (which creates resumes) and
LLM-written explanations arrive in Phase 3. Matching here is fully real -- it ranks against
the database -- it just has no way to receive a resume from the API yet.
"""

from fastapi import APIRouter, Body, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import owned_resume_dep
from app.db.session import get_db
from app.models.resume import Resume
from app.schemas.resume import CandidateProfile
from app.schemas.search import SearchFilters, SearchRequest, SearchResponse
from app.services.embedding_service import Embedder, get_embedder
from app.services.retrieval_service import hybrid_search

router = APIRouter(prefix="/resumes", tags=["resumes"])


class MatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=5, ge=1, le=20)
    filters: SearchFilters = Field(default_factory=SearchFilters)


class MatchResponse(SearchResponse):
    resume_id: str


def profile_search_text(p: CandidateProfile) -> str:
    """Query text built from the profile when the resume has no stored embedding."""
    skills = [s.name for group in (p.programming_languages, p.frameworks, p.databases, p.cloud_platforms) for s in group]
    parts = [", ".join(p.target_roles), ", ".join(p.primary_stack), ", ".join(skills)]
    return " ".join(x for x in parts if x)[:500]


@router.post("/{resume_id}/match", response_model=MatchResponse)
def match_resume(
    body: MatchRequest = Body(default_factory=MatchRequest),
    resume: Resume = Depends(owned_resume_dep),
    db: Session = Depends(get_db),
    embedder: Embedder | None = Depends(get_embedder),
) -> MatchResponse:
    if resume.extraction_status != "succeeded" or not resume.structured_profile:
        raise HTTPException(status.HTTP_409_CONFLICT, f"resume profile not available (status: {resume.extraction_status})")
    profile = CandidateProfile.model_validate(resume.structured_profile)
    vector = db.scalar(select(Resume.embedding).where(Resume.id == resume.id))
    req = SearchRequest(
        query=None if vector is not None else (profile_search_text(profile) or None),
        filters=body.filters,
        page_size=body.limit,
    )
    result = hybrid_search(db, req, embedder, profile=profile, query_vector=None if vector is None else list(vector))
    return MatchResponse(**result.model_dump(), resume_id=str(resume.id))
