"""Career-agent contracts: tool arguments (validated before any tool runs) and the API.

Tool argument models are deliberately flat and bounded: the model's JSON arguments are
untrusted input, exactly like an HTTP request body. `extra="forbid"` rejects invented
parameters instead of silently ignoring them, so the model gets a precise error back.
"""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.services.skills import canonical_skills

EmploymentType = Literal["full_time", "part_time", "contract", "internship"]
Seniority = Literal["intern", "junior", "mid", "senior", "staff"]
CompanySize = Literal["startup", "mid", "large"]


class _Args(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class SearchJobsArgs(_Args):
    """Search the job database with hybrid retrieval and the five-signal ranking."""

    query: str | None = Field(default=None, max_length=300, description="Free-text description of the jobs wanted, e.g. 'python backend internship'.")
    resume_id: uuid.UUID | None = Field(default=None, description="Rank against this resume's profile. Defaults to the conversation's resume.")
    location: str | None = Field(default=None, min_length=2, max_length=100, description="City or region; remote jobs always pass.")
    remote_only: bool = Field(default=False, description="Only fully remote jobs.")
    min_salary: int | None = Field(default=None, ge=0, le=2_000_000, description="Minimum annual salary in USD. Jobs without a posted salary are excluded.")
    experience_years: float | None = Field(default=None, ge=0, le=60, description="Candidate's years of experience; jobs requiring more than this + 1 year are excluded.")
    employment_type: list[EmploymentType] | None = Field(default=None, description="e.g. ['internship'].")
    technologies: list[str] | None = Field(default=None, max_length=10, description="Jobs must use at least one of these technologies.")
    seniority: list[Seniority] | None = None
    company_size: list[CompanySize] | None = Field(default=None, description="'startup' for startups.")
    limit: int = Field(default=5, ge=1, le=10, description="Number of jobs to return (max 10).")

    @field_validator("technologies")
    @classmethod
    def _canon(cls, v: list[str] | None) -> list[str] | None:
        return canonical_skills(v) if v else v


class SkillGapArgs(_Args):
    """Compare a resume with one job's real requirements: covered, partial and missing skills,
    priorities and a learning sequence."""

    job_id: int = Field(ge=1, description="A job id shown earlier in this conversation (from search_jobs) or given by the user.")
    resume_id: uuid.UUID | None = Field(default=None, description="Defaults to the conversation's resume.")


class DraftOutreachArgs(_Args):
    """Draft (never send) a recruiter/hiring-manager message grounded in the resume and the job."""

    job_id: int = Field(ge=1, description="A job id shown earlier in this conversation or given by the user.")
    resume_id: uuid.UUID | None = Field(default=None, description="Defaults to the conversation's resume.")
    recipient_name: str | None = Field(default=None, max_length=100, description="Only if the user provided it.")
    recipient_role: str | None = Field(default=None, max_length=100, description="e.g. 'Engineering Manager'. Only if known.")
    tone: Literal["professional", "friendly", "concise"] = "professional"
    message_type: Literal["linkedin", "email"] = "linkedin"


# ------------------------------------------------------------------ API
class CreateConversationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    resume_id: uuid.UUID | None = None
    title: str | None = Field(default=None, max_length=200)


class SendMessageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str = Field(min_length=1, max_length=4000)
    # Optionally (re)bind a resume to the conversation for this and later turns.
    resume_id: uuid.UUID | None = None

    @field_validator("message")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("message must not be blank")
        return v.strip()


class ChatRequest(SendMessageRequest):
    """POST /agent/chat convenience: creates the conversation when conversation_id is absent."""

    conversation_id: uuid.UUID | None = None


class ToolActivity(BaseModel):
    """Observable record of one executed (or rejected) tool call."""

    call_id: str | None
    name: str
    args: dict
    ok: bool
    error: str | None = None
    error_kind: str | None = None  # e.g. invalid_arguments, not_found, model_unavailable
    summary: str
    latency_ms: float
    iteration: int


class JobReference(BaseModel):
    job_id: int
    title: str
    company: str
    position: int | None = None  # rank in the search that surfaced it
    match_score: float | None = None


class AgentReply(BaseModel):
    conversation_id: str
    message_id: int
    assistant_message: str
    tool_calls: list[ToolActivity]
    referenced_jobs: list[JobReference]
    tool_results: list[dict]  # structured results returned to the model, for UI rendering
    iterations: int
    stopped_reason: Literal["final_answer", "iteration_limit", "model_error"]
    # Set when stopped_reason == "model_error": {"code": 503, "transient": true} -- lets a client
    # offer "retry" for quota/availability problems without parsing message text.
    model_error: dict | None = None
    model: str
    usage: dict
    latency_ms: float


class ConversationOut(BaseModel):
    id: str
    title: str | None
    resume_id: str | None
    message_count: int
    created_at: datetime
    updated_at: datetime


class MessageOut(BaseModel):
    id: int
    seq: int
    turn: int
    role: Literal["user", "assistant", "tool"]
    content: str | None
    tool_calls: list[dict] | None
    created_at: datetime


class ConversationDetail(ConversationOut):
    messages: list[MessageOut]
