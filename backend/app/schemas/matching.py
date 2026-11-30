from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.job import JobOut
from app.schemas.search import PartialSkillOut, SearchFilters, SignalOut, Timings

Priority = Literal["high", "medium", "low"]


# ------------------------------------------------------------------ skill gap
class ExistingSkill(BaseModel):
    skill: str
    required: bool
    evidence_type: Literal["explicitly_stated", "inferred"]
    evidence: str | None
    contexts: list[str]
    # professional = used in a paid role; non_professional = projects/coursework/skills list only
    strength: Literal["professional", "non_professional", "inferred"]


class GapItem(BaseModel):
    skill: str
    required: bool
    status: Literal["missing", "partial"]
    related_skill: str | None = None  # candidate's skill that partially covers this one
    partial_credit: float | None = None
    priority: Priority
    reason: str


class LearningStep(BaseModel):
    order: int
    skill: str
    kind: Literal["prerequisite", "learn", "strengthen"]
    priority: Priority
    unlocks: list[str] = []
    reason: str


class SkillGapReport(BaseModel):
    job_id: int
    job_title: str
    company: str
    required_coverage_pct: float | None
    preferred_coverage_pct: float | None
    existing_required: list[ExistingSkill]
    existing_preferred: list[ExistingSkill]
    missing_required: list[GapItem]
    missing_preferred: list[GapItem]
    partial_matches: list[GapItem]
    learning_sequence: list[LearningStep]
    notes: list[str]


# ------------------------------------------------------------------ explanations (LLM contract)
class JobExplanation(BaseModel):
    model_config = ConfigDict(extra="ignore")

    job_id: int
    why_relevant: list[str] = Field(default_factory=list, max_length=4)
    concerns: list[str] = Field(default_factory=list, max_length=4)
    preparation_topics: list[str] = Field(default_factory=list, max_length=5)


class MatchExplanations(BaseModel):
    model_config = ConfigDict(extra="ignore")

    items: list[JobExplanation]


# ------------------------------------------------------------------ match API
class EvidenceItem(BaseModel):
    job_skill: str
    resume_skill: str
    match: Literal["exact", "partial"]
    evidence_type: Literal["explicitly_stated", "inferred"]
    quote: str | None
    contexts: list[str]


class MatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=5, ge=1, le=20)
    filters: SearchFilters | None = None
    # Derive defaults from the profile (stated remote preference, seniority window) when the
    # caller passes no filters of their own.
    apply_profile_filters: bool = True
    explain: bool = True


class MatchResult(BaseModel):
    job: JobOut
    match_score: float
    components: dict[str, SignalOut]
    matched_required_skills: list[str]
    matched_preferred_skills: list[str]
    partial_skills: list[PartialSkillOut]
    missing_required_skills: list[str]
    missing_preferred_skills: list[str]
    resume_evidence: list[EvidenceItem]
    why_relevant: list[str]
    concerns: list[str]
    preparation_topics: list[str]
    score_breakdown: list[str]  # deterministic per-signal lines from the ranking engine


class MatchResponse(BaseModel):
    resume_id: str
    generated_at: datetime
    mode: Literal["semantic", "lexical", "filter_only"]
    query_basis: Literal["resume_embedding", "profile_text", "none"]
    explanation_source: Literal["llm", "deterministic"]
    applied_filters: dict
    filter_notes: list[str]
    total_candidates: int
    results: list[MatchResult]
    warnings: list[str]
    usage: dict | None = None
    timings: Timings


class SingleJobMatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # False (default): fully deterministic, no LLM call. True: one LLM call for the narrative
    # (why relevant / concerns / preparation); scores are computed before it and never change.
    explain: bool = False


class SingleJobMatchResponse(BaseModel):
    resume_id: str
    generated_at: datetime
    # resume_embedding: semantic relevance scored from the resume vector (same SQL as search)
    # none: no resume vector available -> semantic signal "unavailable" (dropped, weights renormalised)
    query_basis: Literal["resume_embedding", "none"]
    explanation_source: Literal["llm", "deterministic"]
    result: MatchResult
    warnings: list[str]
    usage: dict | None = None
