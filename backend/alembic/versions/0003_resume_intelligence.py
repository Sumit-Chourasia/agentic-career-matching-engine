"""resume intelligence

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-30 06:40:16.167558
"""
from collections.abc import Sequence

import pgvector.sqlalchemy
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = '0003'
down_revision: str | None = '0002'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table('resume_matches',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('resume_id', sa.UUID(), nullable=False),
    sa.Column('request', postgresql.JSONB(astext_type=sa.Text()), server_default='{}', nullable=False),
    sa.Column('result', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['resume_id'], ['resumes.id'], name=op.f('fk_resume_matches_resume_id_resumes'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_resume_matches'))
    )
    op.create_index('ix_resume_matches_resume_created', 'resume_matches', ['resume_id', 'created_at'], unique=False)
    op.add_column('resumes', sa.Column('content_type', sa.String(length=64), nullable=True))
    op.add_column('resumes', sa.Column('page_count', sa.Integer(), nullable=True))
    op.add_column('resumes', sa.Column('extraction_meta', postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.add_column('resumes', sa.Column('embedding_status', sa.String(length=16), server_default='pending', nullable=False))
    op.add_column('resumes', sa.Column('embedding_error', sa.Text(), nullable=True))
    op.add_column('resumes', sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False))
    op.execute("UPDATE resumes SET embedding_status = 'succeeded' WHERE embedding IS NOT NULL")
    op.create_check_constraint(
        "ck_resumes_extraction_status", "resumes", "extraction_status IN ('pending', 'succeeded', 'failed')"
    )
    op.create_check_constraint(
        "ck_resumes_embedding_status", "resumes", "embedding_status IN ('pending', 'succeeded', 'failed', 'unavailable')"
    )


def downgrade() -> None:
    op.drop_constraint("ck_resumes_embedding_status", "resumes", type_="check")
    op.drop_constraint("ck_resumes_extraction_status", "resumes", type_="check")
    op.drop_column('resumes', 'updated_at')
    op.drop_column('resumes', 'embedding_error')
    op.drop_column('resumes', 'embedding_status')
    op.drop_column('resumes', 'extraction_meta')
    op.drop_column('resumes', 'page_count')
    op.drop_column('resumes', 'content_type')
    op.drop_index('ix_resume_matches_resume_created', table_name='resume_matches')
    op.drop_table('resume_matches')
