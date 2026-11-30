"""Conversation persistence: CRUD, ownership, history replay, working-memory state, turn lease.

Storage model (existing `messages` table, one row per step, ordered by `seq`, grouped by `turn`):
    user      content=text,   model_parts=[Content(role=user, text)]
    assistant content=text?,  model_parts=[Content(role=model, ...)] exactly as Gemini returned it
              tool_calls=[{id,name,args}] when the model requested tools
    tool      tool_calls=[executed call records], model_parts=[Content(role=user, function_responses)]
Replaying history = concatenating model_parts in seq order, so the model sees exactly what it
saw before -- including Gemini 3 thought signatures.

Context-window strategy (documented, deterministic):
    * the last `agent_history_turns` user turns are replayed in full; older turns are dropped as
      WHOLE turns (a function call is never separated from its response)
    * the system instruction always carries a CONVERSATION STATE block built from the database:
      bound resume, and the latest search's ordered results -- so "the second one" still resolves
      after its turn has been truncated away
    * tool results are compact by construction (search returns <= 10 jobs, no descriptions)
"""

from __future__ import annotations

import hashlib
import uuid

from fastapi import HTTPException, status
from google.genai import types
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.models.conversation import Conversation, Message, SearchSession
from app.models.job import Job
from app.models.resume import Resume
from app.schemas.agent import ConversationDetail, ConversationOut, MessageOut
from app.schemas.resume import CandidateProfile


def session_tag(session_id: str) -> str:
    """Non-reversible short tag for logs (never log the raw capability token)."""
    return hashlib.sha256(session_id.encode()).hexdigest()[:10]


def owned_resume(db: Session, session_id: str, resume_id: uuid.UUID) -> Resume:
    resume = db.scalar(select(Resume).where(Resume.id == resume_id, Resume.session_id == session_id))
    if resume is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "resume not found")
    return resume


def create_conversation(db: Session, session_id: str, resume_id: uuid.UUID | None, title: str | None) -> Conversation:
    if resume_id is not None:
        owned_resume(db, session_id, resume_id)
    conv = Conversation(session_id=session_id, resume_id=resume_id, title=title)
    db.add(conv)
    db.commit()
    return conv


def get_owned_conversation(db: Session, session_id: str, conversation_id: uuid.UUID) -> Conversation:
    conv = db.scalar(select(Conversation).where(Conversation.id == conversation_id, Conversation.session_id == session_id))
    if conv is None:  # other sessions' conversations are indistinguishable from missing ones
        raise HTTPException(status.HTTP_404_NOT_FOUND, "conversation not found")
    return conv


def _out(c: Conversation, count: int) -> ConversationOut:
    return ConversationOut(id=str(c.id), title=c.title, resume_id=str(c.resume_id) if c.resume_id else None,
                           message_count=count, created_at=c.created_at, updated_at=c.updated_at)


def list_conversations(db: Session, session_id: str) -> list[ConversationOut]:
    counts = (select(Message.conversation_id, func.count().label("n"))
              .where(Message.role != "tool").group_by(Message.conversation_id).subquery())
    rows = db.execute(
        select(Conversation, func.coalesce(counts.c.n, 0))
        .outerjoin(counts, counts.c.conversation_id == Conversation.id)
        .where(Conversation.session_id == session_id)
        .order_by(Conversation.updated_at.desc())
    )
    return [_out(c, n) for c, n in rows]


def public_messages(db: Session, conv: Conversation, limit: int = 200, before_seq: int | None = None) -> list[MessageOut]:
    q = select(Message).where(Message.conversation_id == conv.id)
    if before_seq is not None:
        q = q.where(Message.seq < before_seq)
    rows = list(db.scalars(q.order_by(Message.seq.desc()).limit(limit)))[::-1]
    return [MessageOut(id=m.id, seq=m.seq, turn=m.turn, role=m.role, content=m.content, tool_calls=m.tool_calls,
                       created_at=m.created_at) for m in rows]


def conversation_detail(db: Session, conv: Conversation) -> ConversationDetail:
    msgs = public_messages(db, conv)
    visible = sum(1 for m in msgs if m.role != "tool")
    return ConversationDetail(**_out(conv, visible).model_dump(), messages=msgs)


def delete_conversation(db: Session, conv: Conversation) -> None:
    db.delete(conv)  # messages + search_sessions cascade
    db.commit()


# ------------------------------------------------------------------ agent support
def next_position(db: Session, conv: Conversation) -> tuple[int, int]:
    """(next seq, next turn)."""
    seq, turn = db.execute(
        select(func.coalesce(func.max(Message.seq), 0), func.coalesce(func.max(Message.turn), 0))
        .where(Message.conversation_id == conv.id)
    ).one()
    return seq + 1, turn + 1


def history_contents(db: Session, conv: Conversation, before_turn: int, max_turns: int) -> tuple[list[types.Content], int]:
    """Replay of the most recent `max_turns` whole turns before `before_turn`. Returns the
    contents and the number of earlier turns that were left out."""
    first_turn = max(1, before_turn - max_turns)
    rows = db.scalars(
        select(Message).where(Message.conversation_id == conv.id, Message.turn >= first_turn, Message.turn < before_turn)
        .order_by(Message.seq)
    )
    contents = [types.Content.model_validate(part) for m in rows for part in (m.model_parts or [])]
    return contents, first_turn - 1


def conversation_state(db: Session, conv: Conversation, dropped_turns: int) -> dict:
    state: dict = {"resume": None, "last_search": None, "earlier_turns_not_shown": dropped_turns}
    if conv.resume_id:
        r = db.get(Resume, conv.resume_id)
        if r is not None:
            info: dict = {"resume_id": str(r.id), "extraction_status": r.extraction_status}
            if r.structured_profile:
                p = CandidateProfile.model_validate(r.structured_profile)
                info.update(years_experience=p.years_experience, seniority=p.seniority_level,
                            explicit_skills=[s.normalized_name for s in p.all_skills() if s.evidence_type == "explicitly_stated"][:25])
            state["resume"] = info
    last = db.scalar(select(SearchSession).where(SearchSession.conversation_id == conv.id)
                     .order_by(SearchSession.created_at.desc(), SearchSession.id.desc()).limit(1))
    if last is not None:
        jobs = {j.id: j for j in db.scalars(select(Job).where(Job.id.in_(last.retrieved_job_ids or [])))}
        state["last_search"] = {
            "query": last.query, "filters": last.filters,
            "results": [{"position": i, "job_id": jid, "title": jobs[jid].title, "company": jobs[jid].company}
                        for i, jid in enumerate(last.retrieved_job_ids, start=1) if jid in jobs],
        }
        state["searches_in_conversation"] = db.scalar(
            select(func.count()).select_from(SearchSession).where(SearchSession.conversation_id == conv.id))
    return state


def acquire_turn_lease(db: Session, conv: Conversation, seconds: int) -> bool:
    """Atomic compare-and-set; a crashed request's lease simply expires."""
    got = db.execute(text(
        "UPDATE conversations SET locked_until = now() + make_interval(secs => :s) "
        "WHERE id = :id AND (locked_until IS NULL OR locked_until < now()) RETURNING id"),
        {"s": seconds, "id": conv.id}).first()
    db.commit()
    return got is not None


def release_turn_lease(db: Session, conv: Conversation) -> None:
    db.execute(text("UPDATE conversations SET locked_until = NULL, updated_at = now() WHERE id = :id"), {"id": conv.id})
    db.commit()
