from datetime import date, datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    CheckConstraint,
    Computed,
    Date,
    DateTime,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY, TSVECTOR
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

# Changing this requires a migration AND re-embedding every job (vectors of different
# dimensionality are not comparable). Kept in sync with settings.embedding_dim at startup.
EMBEDDING_DIM = 768

REMOTE_TYPES = ("remote", "hybrid", "onsite")
EMPLOYMENT_TYPES = ("full_time", "part_time", "contract", "internship")
COMPANY_SIZES = ("startup", "mid", "large")
SENIORITY_LEVELS = ("intern", "junior", "mid", "senior", "staff")


class Job(Base):
    __tablename__ = "jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # (source, external_id) is the natural key used for idempotent ingestion upserts.
    source: Mapped[str] = mapped_column(String(64), nullable=False)
    external_id: Mapped[str] = mapped_column(String(128), nullable=False)
    source_url: Mapped[str | None] = mapped_column(Text)

    title: Mapped[str] = mapped_column(String(200), nullable=False)
    company: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    # Canonicalised lowercase skill names (see services/skills.py). TEXT[] + GIN lets
    # technology filters run in SQL via the && (overlap) operator.
    required_skills: Mapped[list[str]] = mapped_column(
        ARRAY(Text), nullable=False, server_default="{}"
    )
    preferred_skills: Mapped[list[str]] = mapped_column(
        ARRAY(Text), nullable=False, server_default="{}"
    )
    experience_min: Mapped[int | None] = mapped_column(Integer)
    experience_max: Mapped[int | None] = mapped_column(Integer)
    salary_min: Mapped[int | None] = mapped_column(Integer)  # annual, USD
    salary_max: Mapped[int | None] = mapped_column(Integer)
    location: Mapped[str | None] = mapped_column(String(200))
    remote_type: Mapped[str] = mapped_column(String(16), nullable=False)
    employment_type: Mapped[str] = mapped_column(String(16), nullable=False)
    company_size: Mapped[str | None] = mapped_column(String(16))
    industry: Mapped[str | None] = mapped_column(String(100))
    date_posted: Mapped[date | None] = mapped_column(Date)
    is_synthetic: Mapped[bool] = mapped_column(nullable=False, server_default="false")
    seniority: Mapped[str | None] = mapped_column(String(16))
    # Generated full-text vector: lexical retrieval fallback when no query embedding exists.
    # Title weighted above description. STORED so it is computed once at write time.
    search_tsv: Mapped[str | None] = mapped_column(
        TSVECTOR,
        Computed(
            "setweight(to_tsvector('english', coalesce(title, '')), 'A') || "
            "setweight(to_tsvector('english', coalesce(description, '')), 'C')",
            persisted=True,
        ),
        deferred=True,
    )

    # SHA-256 over all canonical fields -> detects "unchanged" records on re-ingest.
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    # SHA-256 over only the text that is embedded -> re-embed only when that text changes.
    embedding_text_hash: Mapped[str | None] = mapped_column(String(64))
    embedding_model: Mapped[str | None] = mapped_column(String(100))
    embedding: Mapped[list[float] | None] = mapped_column(Vector(EMBEDDING_DIM))

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        UniqueConstraint("source", "external_id", name="uq_jobs_source_external_id"),
        CheckConstraint(f"remote_type IN {REMOTE_TYPES}", name="remote_type"),
        CheckConstraint(f"employment_type IN {EMPLOYMENT_TYPES}", name="employment_type"),
        CheckConstraint(
            f"company_size IS NULL OR company_size IN {COMPANY_SIZES}", name="company_size"
        ),
        CheckConstraint(
            "salary_min IS NULL OR salary_max IS NULL OR salary_min <= salary_max",
            name="salary_range",
        ),
        CheckConstraint(
            "experience_min IS NULL OR experience_max IS NULL OR experience_min <= experience_max",
            name="experience_range",
        ),
        CheckConstraint(
            f"seniority IS NULL OR seniority IN {SENIORITY_LEVELS}", name="seniority"
        ),
        Index("ix_jobs_required_skills", "required_skills", postgresql_using="gin"),
        Index("ix_jobs_preferred_skills", "preferred_skills", postgresql_using="gin"),
        Index("ix_jobs_search_tsv", "search_tsv", postgresql_using="gin"),
        Index("ix_jobs_seniority", "seniority"),
        Index("ix_jobs_remote_type", "remote_type"),
        Index("ix_jobs_employment_type", "employment_type"),
        Index("ix_jobs_salary_max", "salary_max"),
        Index("ix_jobs_date_posted", "date_posted"),
        # Approximate-nearest-neighbour index for cosine distance (<=>).
        Index(
            "ix_jobs_embedding_hnsw",
            "embedding",
            postgresql_using="hnsw",
            postgresql_ops={"embedding": "vector_cosine_ops"},
        ),
    )
