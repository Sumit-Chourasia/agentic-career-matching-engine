import re
from datetime import date

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.job import COMPANY_SIZES, EMPLOYMENT_TYPES, REMOTE_TYPES, SENIORITY_LEVELS
from app.services.skills import canonical_skills

_TITLE_RULES = [
    ("intern", re.compile(r"\bintern(ship)?\b", re.I)),
    ("staff", re.compile(r"\b(staff|principal|distinguished)\b", re.I)),
    ("senior", re.compile(r"\b(senior|sr\.?|lead)\b", re.I)),
    ("junior", re.compile(r"\b(junior|jr\.?|associate|entry[- ]level|graduate|new grad)\b", re.I)),
]


def derive_seniority(title: str, employment_type: str, experience_min: int | None) -> str:
    """Title keywords win (they are explicit); otherwise infer from minimum experience."""
    if employment_type == "internship":
        return "intern"
    for level, pattern in _TITLE_RULES:
        if pattern.search(title):
            return level
    if experience_min is None:
        return "mid"
    if experience_min <= 1:
        return "junior"
    if experience_min <= 4:
        return "mid"
    if experience_min <= 7:
        return "senior"
    return "staff"


class JobIn(BaseModel):
    """A single listing submitted for ingestion. Validation here is the first line of defence:
    anything that passes is safe to hash, embed and upsert."""

    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    source: str = Field(min_length=1, max_length=64)
    external_id: str = Field(min_length=1, max_length=128)
    source_url: str | None = Field(default=None, max_length=2000)
    title: str = Field(min_length=2, max_length=200)
    company: str = Field(min_length=1, max_length=200)
    description: str = Field(min_length=20, max_length=20_000)
    required_skills: list[str] = Field(default_factory=list, max_length=50)
    preferred_skills: list[str] = Field(default_factory=list, max_length=50)
    experience_min: int | None = Field(default=None, ge=0, le=50)
    experience_max: int | None = Field(default=None, ge=0, le=50)
    salary_min: int | None = Field(default=None, ge=0, le=2_000_000)
    salary_max: int | None = Field(default=None, ge=0, le=2_000_000)
    location: str | None = Field(default=None, max_length=200)
    remote_type: str
    employment_type: str = "full_time"
    company_size: str | None = None
    industry: str | None = Field(default=None, max_length=100)
    date_posted: date | None = None
    is_synthetic: bool = False
    # Optional: derived from title/experience when omitted.
    seniority: str | None = None

    @field_validator("required_skills", "preferred_skills")
    @classmethod
    def _canon(cls, v: list[str]) -> list[str]:
        return canonical_skills(v)

    @field_validator("remote_type", "employment_type", "company_size")
    @classmethod
    def _lower(cls, v: str | None) -> str | None:
        return v.lower().replace("-", "_").replace(" ", "_") if v else v

    @model_validator(mode="after")
    def _check(self) -> "JobIn":
        if self.remote_type in ("on_site", "in_office", "office"):
            self.remote_type = "onsite"
        if self.remote_type not in REMOTE_TYPES:
            raise ValueError(f"remote_type must be one of {REMOTE_TYPES}")
        if self.employment_type not in EMPLOYMENT_TYPES:
            raise ValueError(f"employment_type must be one of {EMPLOYMENT_TYPES}")
        if self.company_size is not None and self.company_size not in COMPANY_SIZES:
            raise ValueError(f"company_size must be one of {COMPANY_SIZES}")
        if None not in (self.salary_min, self.salary_max) and self.salary_min > self.salary_max:
            raise ValueError("salary_min must be <= salary_max")
        if (
            None not in (self.experience_min, self.experience_max)
            and self.experience_min > self.experience_max
        ):
            raise ValueError("experience_min must be <= experience_max")
        if self.seniority is None:
            self.seniority = derive_seniority(self.title, self.employment_type, self.experience_min)
        elif self.seniority.lower() not in SENIORITY_LEVELS:
            raise ValueError(f"seniority must be one of {SENIORITY_LEVELS}")
        else:
            self.seniority = self.seniority.lower()
        # A skill listed as both required and preferred is required.
        self.preferred_skills = [s for s in self.preferred_skills if s not in self.required_skills]
        return self


class IngestRequest(BaseModel):
    # Records are validated one by one in the service (not here) so that one bad record
    # is reported back instead of rejecting the whole batch with a 422.
    jobs: list[dict] = Field(min_length=1)


class IngestError(BaseModel):
    index: int
    external_id: str | None
    error: str


class IngestStats(BaseModel):
    received: int = 0
    inserted: int = 0
    updated: int = 0
    unchanged: int = 0
    invalid: int = 0
    embedded: int = 0
    embedding_pending: int = 0
    embedding_error: str | None = None
    errors: list[IngestError] = Field(default_factory=list)
    duration_ms: float = 0.0


class JobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    source: str
    external_id: str
    source_url: str | None
    title: str
    company: str
    description: str
    required_skills: list[str]
    preferred_skills: list[str]
    experience_min: int | None
    experience_max: int | None
    salary_min: int | None
    salary_max: int | None
    location: str | None
    remote_type: str
    employment_type: str
    company_size: str | None
    industry: str | None
    date_posted: date | None
    is_synthetic: bool
    seniority: str | None
    has_embedding: bool = False


class JobListResponse(BaseModel):
    total: int
    items: list[JobOut]
