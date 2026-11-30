import uuid
from datetime import datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import DateTime, Index, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.models.job import EMBEDDING_DIM


class Resume(Base):
    __tablename__ = "resumes"

    # UUID (not serial) so IDs are unguessable and can't be enumerated across sessions.
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # Owner. Every query for resumes filters on this to enforce session isolation.
    session_id: Mapped[str] = mapped_column(String(64), nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    extracted_text: Mapped[str] = mapped_column(Text, nullable=False)
    structured_profile: Mapped[dict | None] = mapped_column(JSONB)
    extraction_status: Mapped[str] = mapped_column(
        String(16), nullable=False, server_default="pending"
    )  # pending | succeeded | failed
    extraction_error: Mapped[str | None] = mapped_column(Text)
    # Profile embedding (RETRIEVAL_QUERY task) used to search jobs "like this resume".
    # No ANN index: we only ever look a resume up by id, never search over resumes.
    embedding: Mapped[list[float] | None] = mapped_column(Vector(EMBEDDING_DIM), deferred=True)
    embedding_model: Mapped[str | None] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    __table_args__ = (Index("ix_resumes_session_id", "session_id"),)
