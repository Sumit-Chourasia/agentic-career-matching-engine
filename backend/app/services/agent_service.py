"""One user message -> one agent turn: lease, persistence, the agent loop, the API reply.

Transaction design: every step (user message, each model step, each tool batch) is committed
as it happens, so a crash mid-turn leaves a consistent, replayable history. Tool handlers run in
SAVEPOINTs inside the executor. No DB transaction is held open across an LLM call.
"""

from __future__ import annotations

import logging
import time
import uuid

from fastapi import HTTPException, status
from google.genai import types
from sqlalchemy.orm import Session

from app.agents.career_agent import AgentModelError, AgentRun, CareerAgent
from app.agents.prompts import AGENT_SYSTEM_PROMPT, state_block
from app.agents.tool_executor import ExecutedCall, ToolExecutor
from app.agents.tool_registry import ToolContext, ToolRegistry, default_registry
from app.core.config import get_settings
from app.models.conversation import Conversation, Message
from app.models.job import Job
from app.schemas.agent import AgentReply, JobReference, ToolActivity
from app.services.conversation_service import (
    acquire_turn_lease,
    conversation_state,
    history_contents,
    next_position,
    owned_resume,
    release_turn_lease,
    session_tag,
)
from app.services.embedding_service import Embedder
from app.services.llm_service import ChatResult, LLMClient

log = logging.getLogger(__name__)
MODEL_ERROR_TEXT = "The AI service is temporarily unavailable, so I couldn't finish this request. Please try again in a moment."


class _DbRecorder:
    def __init__(self, db: Session, conv: Conversation, turn: int, seq: int, model: str):
        self.db, self.conv, self.turn, self.seq, self.model = db, conv, turn, seq, model
        self.last_assistant: Message | None = None

    def _add(self, **kw) -> Message:  # noqa: ANN003
        m = Message(conversation_id=self.conv.id, seq=self.seq, turn=self.turn, **kw)
        self.seq += 1
        self.db.add(m)
        self.db.commit()
        return m

    def user(self, text: str, content: types.Content) -> Message:
        return self._add(role="user", content=text, model_parts=[content.model_dump(mode="json", exclude_none=True)])

    def model_step(self, step: ChatResult, iteration: int) -> None:
        calls = [{"id": c.id, "name": c.name, "args": dict(c.args or {})} for c in step.function_calls] or None
        self.last_assistant = self._add(
            role="assistant", content=step.text or None, tool_calls=calls,
            model_parts=[step.content.model_dump(mode="json", exclude_none=True)],
            meta={"model": self.model, "iteration": iteration, "usage": step.usage.as_dict(), "finish_reason": step.finish_reason},
        )

    def tool_step(self, response: types.Content, executed: list[ExecutedCall], iteration: int) -> None:
        self._add(role="tool", tool_calls=[e.record() for e in executed],
                  model_parts=[response.model_dump(mode="json", exclude_none=True)], meta={"iteration": iteration})

    def notice(self, text: str) -> Message:
        """Plain model-role text row: keeps the stored history alternating user/model even when
        a turn failed, so it can always be replayed."""
        content = types.Content(role="model", parts=[types.Part(text=text)])
        self.last_assistant = self._add(role="assistant", content=text,
                                        model_parts=[content.model_dump(mode="json", exclude_none=True)],
                                        meta={"model": self.model, "synthetic_notice": True})
        return self.last_assistant


def _referenced_jobs(db: Session, calls: list[ExecutedCall]) -> list[JobReference]:
    refs: dict[int, JobReference] = {}
    for c in calls:
        if not c.ok:
            continue
        if c.name == "search_jobs":
            for r in c.result["results"]:
                refs.setdefault(r["job_id"], JobReference(job_id=r["job_id"], title=r["title"], company=r["company"],
                                                          position=r["position"], match_score=r["match_score"]))
        elif "job_id" in c.args and c.args["job_id"] not in refs:
            job = db.get(Job, c.args["job_id"])
            if job:
                refs[job.id] = JobReference(job_id=job.id, title=job.title, company=job.company)
    return list(refs.values())


def check_turn_preconditions(
    db: Session, *, session_id: str, text: str, resume_id: uuid.UUID | None,
    current_resume_id: uuid.UUID | None, llm: LLMClient | None,
) -> None:
    """Request checks that need no conversation row: size, resume ownership (404 for other
    sessions), then model availability (503). Callers that create a conversation run this
    first, so a request that cannot succeed never leaves an empty conversation behind."""
    if len(text) > get_settings().agent_max_message_chars:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "message too long")
    if resume_id is not None and resume_id != current_resume_id:
        owned_resume(db, session_id, resume_id)
    if llm is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE,
                            {"code": "llm_unavailable", "message": "The career agent needs GEMINI_API_KEY to be configured."})


def handle_message(
    db: Session, *, session_id: str, conv: Conversation, text: str, resume_id: uuid.UUID | None,
    llm: LLMClient | None, embedder: Embedder | None, registry: ToolRegistry | None = None,
) -> AgentReply:
    settings = get_settings()
    # Validate the request (size, resume ownership) before checking service availability.
    check_turn_preconditions(db, session_id=session_id, text=text, resume_id=resume_id,
                             current_resume_id=conv.resume_id, llm=llm)
    if resume_id is not None and resume_id != conv.resume_id:
        conv.resume_id = resume_id
        db.commit()
    if not acquire_turn_lease(db, conv, settings.agent_turn_lock_seconds):
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "turn_in_progress", "message": "A reply is already being generated."})

    started = time.perf_counter()
    registry = registry or default_registry()
    model_error: dict | None = None
    try:
        seq, turn = next_position(db, conv)
        if conv.title is None:
            conv.title = text[:80]
        recorder = _DbRecorder(db, conv, turn, seq, llm.model_name)
        user_content = types.Content(role="user", parts=[types.Part(text=text)])
        recorder.user(text, user_content)

        history, dropped = history_contents(db, conv, before_turn=turn, max_turns=settings.agent_history_turns)
        system = AGENT_SYSTEM_PROMPT + state_block(conversation_state(db, conv, dropped))
        ctx = ToolContext.build(db, session_id, conv, embedder, llm, turn)
        executor = ToolExecutor(registry, ctx)
        agent = CareerAgent(llm, registry, max_iterations=settings.agent_max_iterations,
                            max_calls_per_step=settings.agent_max_calls_per_step)
        try:
            run = agent.run(system=system, contents=[*history, user_content], executor=executor, recorder=recorder)
        except AgentModelError as exc:
            log.warning("agent model error", extra={"fields": {"conversation_id": str(conv.id), "error": str(exc)[:200]}})
            run = exc.partial
            run.stopped_reason, run.text = "model_error", MODEL_ERROR_TEXT
            model_error = {"code": exc.code, "transient": exc.transient}
            recorder.notice(MODEL_ERROR_TEXT)
        else:
            # Empty answer / limit fallback: show the fallback text on the step already stored
            # (display content only -- model_parts stay exactly as the model returned them).
            if recorder.last_assistant is not None and (recorder.last_assistant.content or "") != run.text:
                recorder.last_assistant.content = run.text
                db.commit()
    finally:
        db.rollback()  # discard anything uncommitted before releasing the lease
        release_turn_lease(db, conv)

    latency = (time.perf_counter() - started) * 1000
    log.info("agent turn", extra={"fields": {
        "conversation_id": str(conv.id), "session": session_tag(session_id), "model": llm.model_name,
        "turn": turn, "iterations": run.iterations, "tool_calls": len(run.calls), "stopped": run.stopped_reason,
        "latency_ms": round(latency, 1), **{f"tokens_{k}": v for k, v in run.usage.as_dict().items() if k.endswith("tokens")},
    }})
    reply = _reply(db, conv, recorder.last_assistant, run, latency, llm.model_name)
    reply.model_error = model_error
    return reply


def _reply(db: Session, conv: Conversation, msg: Message, run: AgentRun, latency: float, model: str) -> AgentReply:
    return AgentReply(
        conversation_id=str(conv.id),
        message_id=msg.id,
        assistant_message=run.text,
        tool_calls=[ToolActivity(call_id=c.call_id, name=c.name, args=c.args, ok=c.ok, error=c.error,
                                 error_kind=c.error_kind, summary=c.summary,
                                 latency_ms=round(c.latency_ms, 1), iteration=c.iteration) for c in run.calls],
        referenced_jobs=_referenced_jobs(db, run.calls),
        tool_results=[{"call_id": c.call_id, "name": c.name, "result": c.result} for c in run.calls if c.ok],
        iterations=run.iterations,
        stopped_reason=run.stopped_reason,
        model=model,
        usage=run.usage.as_dict(),
        latency_ms=round(latency, 1),
    )
