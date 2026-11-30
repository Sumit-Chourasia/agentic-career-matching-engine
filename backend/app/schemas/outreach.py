"""Outreach draft contract (G1). Shared by the REST endpoint and the agent tool."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Tone = Literal["professional", "friendly", "concise"]
MessageType = Literal["linkedin", "email"]


class OutreachRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    tone: Tone = "professional"
    message_type: MessageType = "linkedin"
    recipient_name: str | None = Field(default=None, max_length=100)
    recipient_role: str | None = Field(default=None, max_length=100)


class GroundedOn(BaseModel):
    matched_skills: list[str] = Field(description="Job skills the resume demonstrates (the facts the draft may use)")
    missing_required: list[str] = Field(description="Required job skills the resume lacks (never claimed)")


class OutreachDraftOut(BaseModel):
    """An editable draft. Nothing is sent and nothing is stored."""

    job_id: int
    job_title: str
    company: str
    message_type: MessageType
    tone: Tone
    subject: str | None = Field(description="Email subject; null for LinkedIn messages")
    body: str
    char_count: int
    grounded_on: GroundedOn
    missing_information: list[str] = Field(description="Placeholders the user must fill in, e.g. their name")
    removed_claims: list[str] = Field(description="Sentences removed because the resume/job did not support them")
    revision_used: bool
    source: Literal["llm", "template"] = Field(description="template = no AI model configured; built from the same facts")
    status: Literal["draft_not_sent"]
    usage: dict | None = Field(default=None, description="Token usage when the AI model was used")
