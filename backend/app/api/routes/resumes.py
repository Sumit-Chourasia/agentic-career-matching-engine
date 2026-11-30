"""Resume endpoints. Every route is scoped to the caller's X-Session-ID; another session's
resume id returns 404. Business logic lives in services/resume_service.py and match_service.py."""

from datetime import datetime

from fastapi import APIRouter, Body, Depends, File, HTTPException, Request, Response, UploadFile, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_session_id, owned_resume_dep
from app.core.config import get_settings
from app.db.session import get_db
from app.models.job import Job
from app.models.resume import Resume, ResumeMatch
from app.schemas.matching import MatchRequest, MatchResponse, SkillGapReport
from app.schemas.resume import CandidateProfile
from app.services.document_service import DocumentError, safe_filename
from app.services.embedding_service import Embedder, get_embedder
from app.services.llm_service import LLMClient, get_llm
from app.services.match_service import match_resume
from app.services.resume_service import create_resume, delete_resume, run_embedding, run_extraction
from app.services.skill_gap_service import skill_gap

router = APIRouter(prefix="/resumes", tags=["resumes"])


class ResumeOut(BaseModel):
    id: str
    filename: str
    content_type: str | None
    page_count: int | None
    char_count: int
    extraction_status: str
    extraction_error: str | None
    extraction_method: str | None
    embedding_status: str
    embedding_error: str | None
    warnings: list[str]
    usage: dict | None
    has_profile: bool
    created_at: datetime
    updated_at: datetime
    extracted_text: str | None = None


def resume_out(r: Resume, include_text: bool = False) -> ResumeOut:
    meta = r.extraction_meta or {}
    return ResumeOut(
        id=str(r.id), filename=r.filename, content_type=r.content_type, page_count=r.page_count,
        char_count=len(r.extracted_text), extraction_status=r.extraction_status, extraction_error=r.extraction_error,
        extraction_method=meta.get("method"), embedding_status=r.embedding_status, embedding_error=r.embedding_error,
        warnings=[*meta.get("doc_warnings", []), *meta.get("warnings", [])], usage=meta.get("usage"),
        has_profile=r.structured_profile is not None, created_at=r.created_at, updated_at=r.updated_at,
        extracted_text=r.extracted_text if include_text else None,
    )


def _require_profile(r: Resume) -> CandidateProfile:
    if r.extraction_status != "succeeded" or not r.structured_profile:
        raise HTTPException(status.HTTP_409_CONFLICT, f"resume profile not available (extraction {r.extraction_status})")
    return CandidateProfile.model_validate(r.structured_profile)


@router.post("/upload", response_model=ResumeOut, status_code=status.HTTP_201_CREATED)
def upload_resume(
    request: Request,
    file: UploadFile = File(...),
    session_id: str = Depends(get_session_id),
    db: Session = Depends(get_db),
    llm: LLMClient | None = Depends(get_llm),
    embedder: Embedder | None = Depends(get_embedder),
):  # noqa: ANN201
    max_bytes = get_settings().max_upload_bytes
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > max_bytes + 64 * 1024:  # multipart overhead
        return JSONResponse({"detail": {"code": "file_too_large", "message": "Upload exceeds the size limit."}}, status_code=413)
    data = file.file.read(max_bytes + 1)  # never read more than limit + 1 into memory
    try:
        resume = create_resume(db, session_id=session_id, filename=safe_filename(file.filename), data=data,
                               max_bytes=max_bytes, llm=llm, embedder=embedder)
    except DocumentError as exc:
        return JSONResponse({"detail": {"code": exc.code, "message": exc.message}}, status_code=exc.status)
    return resume_out(resume)


@router.get("", response_model=list[ResumeOut])
def list_resumes(session_id: str = Depends(get_session_id), db: Session = Depends(get_db)) -> list[ResumeOut]:
    rows = db.scalars(select(Resume).where(Resume.session_id == session_id).order_by(Resume.created_at.desc()))
    return [resume_out(r) for r in rows]


@router.get("/{resume_id}", response_model=ResumeOut)
def get_resume(include_text: bool = False, resume: Resume = Depends(owned_resume_dep)) -> ResumeOut:
    return resume_out(resume, include_text=include_text)


@router.get("/{resume_id}/profile")
def get_profile(resume: Resume = Depends(owned_resume_dep)) -> dict:
    profile = _require_profile(resume)
    meta = resume.extraction_meta or {}
    return {"resume_id": str(resume.id), "extraction_method": meta.get("method"), "model": meta.get("model"),
            "warnings": [*meta.get("doc_warnings", []), *meta.get("warnings", [])], "profile": profile.model_dump(mode="json")}


@router.post("/{resume_id}/extract", response_model=ResumeOut)
def retry_extraction(
    resume: Resume = Depends(owned_resume_dep), db: Session = Depends(get_db),
    llm: LLMClient | None = Depends(get_llm), embedder: Embedder | None = Depends(get_embedder),
) -> ResumeOut:
    run_extraction(db, resume, llm)
    run_embedding(db, resume, embedder)
    return resume_out(resume)


@router.post("/{resume_id}/embedding", response_model=ResumeOut)
def retry_embedding(
    resume: Resume = Depends(owned_resume_dep), db: Session = Depends(get_db),
    embedder: Embedder | None = Depends(get_embedder),
) -> ResumeOut:
    _require_profile(resume)
    run_embedding(db, resume, embedder)
    return resume_out(resume)


@router.post("/{resume_id}/match", response_model=MatchResponse)
def match(
    body: MatchRequest = Body(default_factory=MatchRequest),
    resume: Resume = Depends(owned_resume_dep),
    db: Session = Depends(get_db),
    embedder: Embedder | None = Depends(get_embedder),
    llm: LLMClient | None = Depends(get_llm),
) -> MatchResponse:
    _require_profile(resume)
    return match_resume(db, resume, body, embedder=embedder, llm=llm)


@router.get("/{resume_id}/matches", response_model=MatchResponse)
def latest_matches(resume: Resume = Depends(owned_resume_dep), db: Session = Depends(get_db)) -> MatchResponse:
    row = db.scalar(select(ResumeMatch).where(ResumeMatch.resume_id == resume.id)
                    .order_by(ResumeMatch.created_at.desc(), ResumeMatch.id.desc()).limit(1))
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no matches computed yet; POST /resumes/{id}/match first")
    return MatchResponse.model_validate(row.result)


@router.get("/{resume_id}/jobs/{job_id}/skill-gap", response_model=SkillGapReport)
def get_skill_gap(job_id: int, resume: Resume = Depends(owned_resume_dep), db: Session = Depends(get_db)) -> SkillGapReport:
    profile = _require_profile(resume)
    job = db.get(Job, job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "job not found")
    return skill_gap(profile, job)


@router.delete("/{resume_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_resume(resume: Resume = Depends(owned_resume_dep), db: Session = Depends(get_db)) -> Response:
    delete_resume(db, resume)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
