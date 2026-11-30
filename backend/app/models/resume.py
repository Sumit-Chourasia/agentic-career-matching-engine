import uuid
from datetime import datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.models.job import EMBEDDING_DIM

EXTRACTION_STATUSES = ("pending", "succeeded", "failed")
EMBEDDING_STATUSES = ("pending", "succeeded", "failed", "unavailable")


class Resume(Base):
    __tablename__ = "resumes"

    # UUID (not serial) so IDs are unguessable and can't be enumerated across sessions.
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # Owner. Every query for resumes filters on this to enforce session isolation.
    session_id: Mapped[str] = mapped_column(String(64), nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    content_type: Mapped[str | None] = mapped_column(String(64))
    page_count: Mapped[int | None] = mapped_column(Integer)
    # The extracted text, kept so extraction can be retried without a re-upload. The original
    # file bytes are never stored.
    extracted_text: Mapped[str] = mapped_column(Text, nullable=False)
    structured_profile: Mapped[dict | None] = mapped_column(JSONB)
    extraction_status: Mapped[str] = mapped_column(String(16), nullable=False, server_default="pending")
    extraction_error: Mapped[str | None] = mapped_column(Text)
    # {method, model, usage{tokens, latency_ms}, warnings[], injection_lines_removed, ...}
    extraction_meta: Mapped[dict | None] = mapped_column(JSONB)
    # Profile embedding (RETRIEVAL_QUERY task) used to search jobs "like this resume".
    # No ANN index: we only ever look a resume up by id, never search over resumes.
    embedding: Mapped[list[float] | None] = mapped_column(Vector(EMBEDDING_DIM), deferred=True)
    embedding_model: Mapped[str | None] = mapped_column(String(100))
    embedding_status: Mapped[str] = mapped_column(String(16), nullable=False, server_default="pending")
    embedding_error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        Index("ix_resumes_session_id", "session_id"),
        CheckConstraint(f"extraction_status IN {EXTRACTION_STATUSES}", name="extraction_status"),
        CheckConstraint(f"embedding_status IN {EMBEDDING_STATUSES}", name="embedding_status"),
    )


class ResumeMatch(Base):
    """Snapshot of the last match run for a resume (so GET /matches needs no LLM call).

    Stores job ids + deterministic scores + explanations as they were shown. Deleted with
    the resume (ON DELETE CASCADE)."""

    __tablename__ = "resume_matches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    resume_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("resumes.id", ondelete="CASCADE"), nullable=False
    )
    request: Mapped[dict] = mapped_column(JSONB, nullable=False, server_default="{}")
    result: Mapped[dict] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    __table_args__ = (Index("ix_resume_matches_resume_created", "resume_id", "created_at"),)
