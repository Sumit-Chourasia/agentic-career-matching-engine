"""search support: seniority, full-text vector, preferred-skills index, resume embedding

Revision ID: 0002
Revises: 0001
Create Date: 2026-11-30
"""
from collections.abc import Sequence

import pgvector.sqlalchemy
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TSV_EXPR = (
    "setweight(to_tsvector('english', coalesce(title, '')), 'A') || "
    "setweight(to_tsvector('english', coalesce(description, '')), 'C')"
)


def upgrade() -> None:
    op.add_column("jobs", sa.Column("seniority", sa.String(length=16), nullable=True))
    op.create_check_constraint(
        "ck_jobs_seniority",
        "jobs",
        "seniority IS NULL OR seniority IN ('intern', 'junior', 'mid', 'senior', 'staff')",
    )
    # Backfill existing rows. Mirrors app.schemas.job.derive_seniority as of this revision;
    # new/updated rows get the value from the Python function at ingest time.
    # (\m and \M are PostgreSQL's start/end-of-word anchors.)
    op.execute(
        r"""
        UPDATE jobs SET seniority = CASE
            WHEN employment_type = 'internship' THEN 'intern'
            WHEN title ~* '\mintern(ship)?\M' THEN 'intern'
            WHEN title ~* '\m(staff|principal|distinguished)\M' THEN 'staff'
            WHEN title ~* '\m(senior|sr|lead)\M' THEN 'senior'
            WHEN title ~* '\m(junior|jr|associate|entry[- ]level|graduate|new grad)\M' THEN 'junior'
            WHEN experience_min IS NULL THEN 'mid'
            WHEN experience_min <= 1 THEN 'junior'
            WHEN experience_min <= 4 THEN 'mid'
            WHEN experience_min <= 7 THEN 'senior'
            ELSE 'staff'
        END
        """
    )
    op.add_column(
        "jobs",
        sa.Column("search_tsv", postgresql.TSVECTOR(), sa.Computed(TSV_EXPR, persisted=True), nullable=True),
    )
    op.create_index("ix_jobs_preferred_skills", "jobs", ["preferred_skills"], postgresql_using="gin")
    op.create_index("ix_jobs_search_tsv", "jobs", ["search_tsv"], postgresql_using="gin")
    op.create_index("ix_jobs_seniority", "jobs", ["seniority"])
    op.add_column("resumes", sa.Column("embedding", pgvector.sqlalchemy.vector.VECTOR(dim=768), nullable=True))
    op.add_column("resumes", sa.Column("embedding_model", sa.String(length=100), nullable=True))


def downgrade() -> None:
    op.drop_column("resumes", "embedding_model")
    op.drop_column("resumes", "embedding")
    op.drop_index("ix_jobs_seniority", table_name="jobs")
    op.drop_index("ix_jobs_search_tsv", table_name="jobs", postgresql_using="gin")
    op.drop_index("ix_jobs_preferred_skills", table_name="jobs", postgresql_using="gin")
    op.drop_column("jobs", "search_tsv")
    op.drop_constraint("ck_jobs_seniority", "jobs", type_="check")
    op.drop_column("jobs", "seniority")
