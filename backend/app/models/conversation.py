import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class Conversation(Base):
    __tablename__ = "conversations"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    session_id: Mapped[str] = mapped_column(String(64), nullable=False)
    # Resume bound to this conversation; SET NULL so deleting a resume keeps the chat log.
    resume_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("resumes.id", ondelete="SET NULL")
    )
    title: Mapped[str | None] = mapped_column(String(200))
    # Short lease taken while a reply is being generated: one in-flight turn per conversation.
    # A lease (not a held DB lock) so no transaction stays open across slow LLM calls.
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )

    messages: Mapped[list["Message"]] = relationship(
        back_populates="conversation", cascade="all, delete-orphan", order_by="Message.seq"
    )

    __table_args__ = (Index("ix_conversations_session_id", "session_id"),)


class Message(Base):
    __tablename__ = "messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False
    )
    # Monotonic order within a conversation; created_at alone can tie within one request.
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    # User-turn number: every row produced while answering one user message shares it, so
    # history can be truncated by whole turns (never splitting a call from its result).
    turn: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    content: Mapped[str | None] = mapped_column(Text)
    # Tool calls requested by the model / tool results ({name, args, result, ok, ms}).
    tool_calls: Mapped[list | None] = mapped_column(JSONB)
    # Exact Gemini Content parts as returned by the model, replayed verbatim on the next
    # turn so Gemini 3 thought signatures survive (dropping them -> HTTP 400).
    model_parts: Mapped[list | None] = mapped_column(JSONB)
    # {model, usage{...}, latency_ms, iteration, finish_reason} -- observability, never content.
    meta: Mapped[dict | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    conversation: Mapped[Conversation] = relationship(back_populates="messages")

    __table_args__ = (
        CheckConstraint("role IN ('user', 'assistant', 'tool')", name="role"),
        Index("ix_messages_conversation_seq", "conversation_id", "seq", unique=True),
    )


class SearchSession(Base):
    """One row per executed search: the agent's memory of what it showed the user."""

    __tablename__ = "search_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE")
    )
    query: Mapped[str] = mapped_column(Text, nullable=False)
    filters: Mapped[dict] = mapped_column(JSONB, nullable=False, server_default="{}")
    # Ordered list -- position i is what the user calls "the (i+1)th job".
    retrieved_job_ids: Mapped[list] = mapped_column(JSONB, nullable=False, server_default="[]")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    __table_args__ = (Index("ix_search_sessions_conversation_created", "conversation_id", "created_at"),)
