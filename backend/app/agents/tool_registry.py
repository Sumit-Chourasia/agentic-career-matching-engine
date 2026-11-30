"""Tool registry: the closed set of functions the model may request.

Each ToolSpec couples a name, a description, a Pydantic argument model and a handler. The
Gemini FunctionDeclaration is GENERATED from the argument model, so the schema the model sees
and the schema the executor enforces cannot drift apart. There is no reflection or dynamic
import: a name not in the registry is rejected, never resolved to arbitrary Python.

ToolContext carries the request's database session and caller identity. Authorisation lives
here (resolve_resume / require_job), in backend code -- never in the prompt.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from google.genai import types
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.conversation import Conversation, Message, SearchSession
from app.models.job import Job
from app.models.resume import Resume
from app.schemas.resume import CandidateProfile
from app.services.embedding_service import Embedder
from app.services.llm_service import LLMClient


class ToolError(Exception):
    """A tool-level failure whose message is safe to show the model and the user."""

    def __init__(self, message: str, kind: str = "invalid_request"):
        super().__init__(message)
        self.message = message
        self.kind = kind


_JOB_MENTION = re.compile(r"(?:\bjob\s*(?:id)?\s*#?\s*|#)(\d{1,9})\b", re.I)


@dataclass
class ToolContext:
    db: Session
    session_id: str
    conversation: Conversation
    embedder: Embedder | None
    llm: LLMClient | None
    turn: int
    allowed_job_ids: set[int] = field(default_factory=set)

    @classmethod
    def build(cls, db: Session, session_id: str, conversation: Conversation, embedder: Embedder | None,
              llm: LLMClient | None, turn: int) -> ToolContext:
        """Job ids the model may act on: those this conversation's searches returned, plus ids
        the user typed ("job 42", "#42"). Anything else is treated as invented."""
        allowed: set[int] = set()
        for ids in db.scalars(select(SearchSession.retrieved_job_ids).where(SearchSession.conversation_id == conversation.id)):
            allowed.update(int(i) for i in ids)
        for text in db.scalars(select(Message.content).where(Message.conversation_id == conversation.id, Message.role == "user")):
            allowed.update(int(m) for m in _JOB_MENTION.findall(text or ""))
        return cls(db, session_id, conversation, embedder, llm, turn, allowed)

    def note_user_message(self, text: str) -> None:
        self.allowed_job_ids.update(int(m) for m in _JOB_MENTION.findall(text))

    def resolve_resume(self, resume_id: uuid.UUID | None, *, required: bool) -> tuple[Resume | None, CandidateProfile | None]:
        rid = resume_id or self.conversation.resume_id
        if rid is None:
            if required:
                raise ToolError("No resume is attached to this conversation. Ask the user to upload or select a resume.", "missing_resume")
            return None, None
        # Ownership enforced here: another session's resume is indistinguishable from a missing one.
        resume = self.db.scalar(select(Resume).where(Resume.id == rid, Resume.session_id == self.session_id))
        if resume is None:
            raise ToolError("Resume not found for this session.", "not_found")
        if resume.extraction_status != "succeeded" or not resume.structured_profile:
            raise ToolError(f"The resume has no extracted profile yet (status: {resume.extraction_status}).", "resume_not_ready")
        return resume, CandidateProfile.model_validate(resume.structured_profile)

    def require_job(self, job_id: int) -> Job:
        if job_id not in self.allowed_job_ids:
            raise ToolError(
                f"Job {job_id} has not been shown in this conversation. Use an id from search_jobs results "
                "or one the user provided; do not guess ids.", "unknown_job_reference")
        job = self.db.get(Job, job_id)
        if job is None:
            raise ToolError(f"Job {job_id} does not exist.", "not_found")
        return job


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    args_model: type[BaseModel]
    handler: Callable[[ToolContext, BaseModel], dict[str, Any]]
    summarize: Callable[[dict[str, Any]], str]

    def declaration(self) -> types.FunctionDeclaration:
        return types.FunctionDeclaration(
            name=self.name, description=self.description, parameters_json_schema=gemini_schema(self.args_model)
        )


def gemini_schema(model: type[BaseModel]) -> dict[str, Any]:
    """Pydantic JSON Schema -> the plain subset function declarations need: drop titles and
    collapse Optional[X] (anyOf [X, null]) to X. Optional fields stay out of `required`."""

    def clean(node: Any) -> Any:
        if isinstance(node, dict):
            if "anyOf" in node:
                non_null = [n for n in node["anyOf"] if n.get("type") != "null"]
                if len(non_null) == 1:
                    merged = {**non_null[0], **{k: v for k, v in node.items() if k not in ("anyOf", "default", "title")}}
                    return clean(merged)
            return {k: clean(v) for k, v in node.items() if k != "title" and not (k == "default" and v is None)}
        if isinstance(node, list):
            return [clean(n) for n in node]
        return node

    schema = clean(model.model_json_schema())
    schema.pop("additionalProperties", None)
    return schema


class ToolRegistry:
    def __init__(self, specs: list[ToolSpec]):
        self._specs = {s.name: s for s in specs}

    def get(self, name: str) -> ToolSpec | None:
        return self._specs.get(name)

    @property
    def names(self) -> list[str]:
        return list(self._specs)

    def gemini_tools(self) -> list[types.Tool]:
        return [types.Tool(function_declarations=[s.declaration() for s in self._specs.values()])]


def default_registry() -> ToolRegistry:
    from app.tools.draft_outreach import SPEC as DRAFT_OUTREACH
    from app.tools.get_skill_gap import SPEC as GET_SKILL_GAP
    from app.tools.search_jobs import SPEC as SEARCH_JOBS

    return ToolRegistry([SEARCH_JOBS, GET_SKILL_GAP, DRAFT_OUTREACH])
