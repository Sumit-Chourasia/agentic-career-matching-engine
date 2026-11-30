import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.job import JobOut
from app.services.skills import canonical_skills

RemoteType = Literal["remote", "hybrid", "onsite"]
EmploymentType = Literal["full_time", "part_time", "contract", "internship"]
Seniority = Literal["intern", "junior", "mid", "senior", "staff"]
CompanySize = Literal["startup", "mid", "large"]


class SearchFilters(BaseModel):
    """Hard constraints, applied in SQL before any ranking."""

    model_config = ConfigDict(extra="forbid")

    location: str | None = Field(default=None, min_length=2, max_length=100)
    # Remote jobs can be done from anywhere, so by default they satisfy a location filter.
    location_includes_remote: bool = True
    remote_only: bool = False
    remote_types: list[RemoteType] | None = None
    min_salary: int | None = Field(default=None, ge=0, le=2_000_000)
    # Strict by default: a job that hides its pay can't be shown to meet a pay floor.
    include_unknown_salary: bool = False
    # Requested experience window; jobs whose stated range overlaps it pass. Jobs that
    # state no experience requirement are kept (unknown is not a mismatch).
    experience_min: int | None = Field(default=None, ge=0, le=50)
    experience_max: int | None = Field(default=None, ge=0, le=50)
    employment_types: list[EmploymentType] | None = None
    technologies: list[str] = Field(default_factory=list, max_length=20)
    technology_match: Literal["any", "all"] = "any"
    seniority: list[Seniority] | None = None
    company_sizes: list[CompanySize] | None = None
    posted_within_days: int | None = Field(default=None, ge=1, le=365)

    @field_validator("technologies")
    @classmethod
    def _canon(cls, v: list[str]) -> list[str]:
        return canonical_skills(v)

    @model_validator(mode="after")
    def _check(self) -> "SearchFilters":
        if None not in (self.experience_min, self.experience_max) and self.experience_min > self.experience_max:
            raise ValueError("experience_min must be <= experience_max")
        if self.remote_only and self.remote_types and set(self.remote_types) != {"remote"}:
            raise ValueError("remote_only conflicts with remote_types")
        return self


class CandidateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    skills: list[str] = Field(default_factory=list, max_length=100)
    years_experience: float | None = Field(default=None, ge=0, le=60)
    expected_salary: int | None = Field(default=None, ge=0, le=2_000_000)

    @field_validator("skills")
    @classmethod
    def _canon(cls, v: list[str]) -> list[str]:
        return canonical_skills(v)


class WeightsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    skills: float = Field(ge=0, le=10)
    semantic: float = Field(ge=0, le=10)
    experience: float = Field(ge=0, le=10)
    recency: float = Field(ge=0, le=10)
    salary: float = Field(ge=0, le=10)

    @model_validator(mode="after")
    def _nonzero(self) -> "WeightsIn":
        if self.skills + self.semantic + self.experience + self.recency + self.salary <= 0:
            raise ValueError("at least one weight must be > 0")
        return self


class SearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str | None = Field(default=None, max_length=500)
    filters: SearchFilters = Field(default_factory=SearchFilters)
    candidate: CandidateIn | None = None
    resume_id: uuid.UUID | None = None
    weights: WeightsIn | None = None
    sort: Literal["relevance", "date", "salary"] = "relevance"
    page: int = Field(default=1, ge=1, le=1000)
    page_size: int = Field(default=10, ge=1, le=50)

    @field_validator("query")
    @classmethod
    def _blank_is_none(cls, v: str | None) -> str | None:
        v = v.strip() if v else v
        return v or None


class SignalOut(BaseModel):
    score: float | None
    status: Literal["available", "unknown", "unavailable"]
    weight: float
    contribution: float
    detail: str


class PartialSkillOut(BaseModel):
    skill: str
    via: str
    credit: float
    required: bool


class RankedJob(BaseModel):
    job: JobOut
    match_score: float
    components: dict[str, SignalOut]
    similarity: float | None  # raw cosine similarity (or relative lexical rank)
    matched_skills: list[str]
    matched_required_skills: list[str] = []
    matched_preferred_skills: list[str] = []
    partial_skills: list[PartialSkillOut] = []
    missing_required_skills: list[str] | None
    missing_preferred_skills: list[str] | None
    explanation: list[str]


class Timings(BaseModel):
    embedding_ms: float = 0.0
    db_ms: float = 0.0
    ranking_ms: float = 0.0
    total_ms: float = 0.0


class SearchResponse(BaseModel):
    query: str | None
    mode: Literal["semantic", "lexical", "filter_only"]
    skill_basis: Literal["profile", "query", "none"]
    query_skills: list[str]
    total: int  # candidates that passed filters and were ranked (capped by the pool size)
    candidate_pool_capped: bool
    page: int
    page_size: int
    results: list[RankedJob]
    warnings: list[str]
    timings: Timings
