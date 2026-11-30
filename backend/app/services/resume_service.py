"""Resume lifecycle: upload -> extract -> embed, plus retry and delete.

Each stage commits its own result, so a failure later in the pipeline never loses earlier
work (an LLM outage leaves the stored text; an embedding outage leaves the profile), and
each stage can be retried independently.
Logs carry ids, sizes, statuses and timings -- never resume content.
"""

from __future__ import annotations

import logging
import time
from datetime import UTC, datetime

from sqlalchemy.orm import Session

from app.models.resume import Resume
from app.schemas.resume import CandidateProfile
from app.services.document_service import extract_document, strip_injection
from app.services.embedding_service import Embedder, EmbeddingError
from app.services.llm_service import LLMClient, LLMError
from app.services.resume_parser import extract_rule_based, extract_with_llm, profile_embedding_text

log = logging.getLogger(__name__)


def run_extraction(db: Session, resume: Resume, llm: LLMClient | None) -> Resume:
    started = time.perf_counter()
    sanitized, removed = strip_injection(resume.extracted_text)
    meta: dict = {
        "injection_lines_removed": removed,
        "doc_warnings": (resume.extraction_meta or {}).get("doc_warnings", []),
        "extracted_at": datetime.now(UTC).isoformat(),
    }
    try:
        outcome = extract_with_llm(llm, sanitized) if llm is not None else extract_rule_based(sanitized)
    except LLMError as exc:
        # No silent fallback: a configured model that fails is reported, and can be retried.
        resume.extraction_status = "failed"
        resume.extraction_error = str(exc)[:1000]
        resume.structured_profile = None
        meta.update(method="llm", model=getattr(llm, "model_name", None),
                    error_code=exc.code, error_transient=exc.transient)
        resume.extraction_meta = meta
        db.commit()
        log.warning("resume extraction failed", extra={"fields": {"resume_id": str(resume.id), "error": str(exc)[:200]}})
        return resume

    warnings = list(outcome.warnings)
    if removed:
        warnings.insert(0, f"Ignored {removed} line(s) that looked like instructions to an AI system.")
    if not outcome.profile.all_skills():
        warnings.append("No technical skills were found in the resume.")
    meta.update(
        method=outcome.method,
        model=outcome.model,
        usage=outcome.usage.as_dict() if outcome.usage else None,
        warnings=warnings,
        latency_ms=round((time.perf_counter() - started) * 1000, 1),
    )
    resume.structured_profile = outcome.profile.model_dump(mode="json")
    resume.extraction_status = "succeeded"
    resume.extraction_error = None
    resume.extraction_meta = meta
    # The profile changed, so any previous embedding is stale.
    resume.embedding = None
    resume.embedding_model = None
    resume.embedding_status = "pending"
    db.commit()
    log.info("resume extracted", extra={"fields": {"resume_id": str(resume.id), "method": outcome.method,
                                                   "skills": len(outcome.profile.all_skills()), "warnings": len(warnings),
                                                   "latency_ms": meta["latency_ms"]}})
    return resume


def run_embedding(db: Session, resume: Resume, embedder: Embedder | None) -> Resume:
    if resume.extraction_status != "succeeded" or not resume.structured_profile:
        return resume
    if embedder is None:
        resume.embedding_status, resume.embedding_error = "unavailable", "GEMINI_API_KEY not configured"
        db.commit()
        return resume
    text = profile_embedding_text(CandidateProfile.model_validate(resume.structured_profile))
    if not text:
        resume.embedding_status, resume.embedding_error = "failed", "profile has no content to embed"
        db.commit()
        return resume
    started = time.perf_counter()
    try:
        # The resume plays the QUERY role against job DOCUMENTS (asymmetric retrieval).
        vector = embedder.embed_query(text)
    except EmbeddingError as exc:
        resume.embedding_status, resume.embedding_error = "failed", str(exc)[:1000]
        db.commit()
        log.warning("resume embedding failed", extra={"fields": {"resume_id": str(resume.id)}})
        return resume
    resume.embedding = vector
    resume.embedding_model = embedder.model_name
    resume.embedding_status, resume.embedding_error = "succeeded", None
    db.commit()
    log.info("resume embedded", extra={"fields": {"resume_id": str(resume.id), "ms": round((time.perf_counter() - started) * 1000, 1)}})
    return resume


def create_resume(
    db: Session, *, session_id: str, filename: str, data: bytes, max_bytes: int,
    llm: LLMClient | None, embedder: Embedder | None,
) -> Resume:
    doc = extract_document(filename, data, max_bytes)  # raises DocumentError -> nothing stored
    resume = Resume(
        session_id=session_id,
        filename=filename,
        content_type=doc.content_type,
        page_count=doc.page_count,
        extracted_text=doc.text,
        extraction_status="pending",
        embedding_status="pending",
        extraction_meta={"doc_warnings": doc.warnings},
    )
    db.add(resume)
    db.commit()  # the upload survives even if extraction fails below
    log.info("resume stored", extra={"fields": {"resume_id": str(resume.id), "chars": len(doc.text),
                                                "pages": doc.page_count, "type": doc.content_type}})
    run_extraction(db, resume, llm)
    run_embedding(db, resume, embedder)
    return resume


def delete_resume(db: Session, resume: Resume) -> None:
    """Hard delete: text, profile, embedding and match snapshots (FK CASCADE). Conversations
    keep existing with resume_id set NULL (FK SET NULL)."""
    db.delete(resume)
    db.commit()
    log.info("resume deleted", extra={"fields": {"resume_id": str(resume.id)}})
