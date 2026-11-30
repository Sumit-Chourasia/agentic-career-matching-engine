"""Candidate profile contract.

Produced by resume extraction (LLM or rule-based), validated here, then post-processed by
deterministic grounding checks (services/resume_parser.py) before it is stored.

Principles encoded in the schema:
  * Unknown is null / empty, never a guess.
  * Every skill carries evidence: a verbatim snippet, how it was established
    (explicitly_stated vs inferred), and where it was used (professional, internship,
    academic project, ...). "Appears in a class project" is not "used professionally".
  * normalized_name is always recomputed from our canonical vocabulary; the model's value is
    never trusted.
"""

from typing import ClassVar, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.services.skills import canonical_skill, canonical_skills

EvidenceType = Literal["explicitly_stated", "inferred"]
SkillContext = Literal["professional", "internship", "academic", "personal_project", "skills_section", "certification", "other"]
Seniority = Literal["intern", "junior", "mid", "senior", "staff"]

# Ranking confidence by evidence type. Fixed (not the model's self-reported confidence) so the
# deterministic ranking does not depend on uncalibrated LLM numbers.
EVIDENCE_WEIGHT = {"explicitly_stated": 1.0, "inferred": 0.5}

_Str80 = Field(min_length=1, max_length=80)


class _Base(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)


class Skill(_Base):
    name: str = _Str80
    normalized_name: str = ""
    evidence: str | None = Field(default=None, max_length=400, description="Verbatim snippet from the resume")
    confidence: float = Field(default=0.5, ge=0, le=1)
    evidence_type: EvidenceType = "inferred"
    contexts: list[SkillContext] = Field(default_factory=list)

    @model_validator(mode="after")
    def _normalise(self) -> "Skill":
        self.normalized_name = canonical_skill(self.name)
        if not self.evidence:
            # A claim with no supporting text cannot be "explicitly stated".
            self.evidence_type = "inferred"
            self.confidence = min(self.confidence, 0.5)
        return self


class Project(_Base):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    technologies: list[str] = Field(default_factory=list)
    context: Literal["professional", "academic", "personal", "hackathon", "open_source", "unknown"] = "unknown"

    @field_validator("technologies")
    @classmethod
    def _canon(cls, v: list[str]) -> list[str]:
        return canonical_skills(v)


class Education(_Base):
    institution: str | None = Field(default=None, max_length=200)
    degree: str | None = Field(default=None, max_length=200)
    field_of_study: str | None = Field(default=None, max_length=200)
    start_year: int | None = Field(default=None, ge=1950, le=2100)
    graduation_year: int | None = Field(default=None, ge=1950, le=2100)
    status: Literal["completed", "in_progress", "unknown"] = "unknown"


class Certification(_Base):
    name: str = Field(min_length=1, max_length=200)
    issuer: str | None = Field(default=None, max_length=200)
    year: int | None = Field(default=None, ge=1950, le=2100)


class Position(_Base):
    """A job or internship. Dates are 'YYYY-MM' (or 'YYYY'); end_date null + is_current for ongoing."""

    title: str = Field(min_length=1, max_length=200)
    organization: str | None = Field(default=None, max_length=200)
    start_date: str | None = Field(default=None, pattern=r"^\d{4}(-\d{2})?$")
    end_date: str | None = Field(default=None, pattern=r"^\d{4}(-\d{2})?$")
    is_current: bool = False
    employment_type: Literal["full_time", "part_time", "contract", "internship", "freelance", "unknown"] = "unknown"
    description: str | None = Field(default=None, max_length=2000)
    technologies: list[str] = Field(default_factory=list)

    @field_validator("technologies")
    @classmethod
    def _canon(cls, v: list[str]) -> list[str]:
        return canonical_skills(v)


class CandidateProfile(_Base):
    years_experience: float | None = Field(default=None, ge=0, le=60)
    # How years_experience was established: "computed_from_roles" | "explicitly_stated" | null.
    years_experience_basis: Literal["computed_from_roles", "explicitly_stated"] | None = None
    years_experience_evidence: str | None = Field(default=None, max_length=400)
    seniority_level: Seniority | None = None
    primary_stack: list[str] = Field(default_factory=list, max_length=15)
    programming_languages: list[Skill] = Field(default_factory=list)
    frameworks: list[Skill] = Field(default_factory=list)
    databases: list[Skill] = Field(default_factory=list)
    cloud_platforms: list[Skill] = Field(default_factory=list)
    developer_tools: list[Skill] = Field(default_factory=list)
    technical_skills: list[Skill] = Field(default_factory=list)
    soft_skills: list[str] = Field(default_factory=list, max_length=20)
    projects: list[Project] = Field(default_factory=list)
    education: list[Education] = Field(default_factory=list)
    certifications: list[Certification] = Field(default_factory=list)
    internships: list[Position] = Field(default_factory=list)
    previous_roles: list[Position] = Field(default_factory=list)
    target_roles: list[str] = Field(default_factory=list, max_length=10)
    preferred_locations: list[str] = Field(default_factory=list, max_length=10)
    remote_preference: Literal["remote", "hybrid", "onsite", "any"] | None = None
    expected_salary: int | None = Field(default=None, ge=0, le=2_000_000, description="Annual USD, only if stated")
    career_summary: str | None = Field(default=None, max_length=800)

    @field_validator("primary_stack")
    @classmethod
    def _canon_stack(cls, v: list[str]) -> list[str]:
        return canonical_skills(v)

    SKILL_GROUPS: ClassVar[tuple[str, ...]] = ("programming_languages", "frameworks", "databases", "cloud_platforms", "developer_tools", "technical_skills")

    def all_skills(self) -> list[Skill]:
        return [s for g in self.SKILL_GROUPS for s in getattr(self, g)]

    def skill_index(self) -> dict[str, Skill]:
        """normalized_name -> strongest Skill record (explicit beats inferred, then confidence)."""
        out: dict[str, Skill] = {}
        for s in self.all_skills():
            cur = out.get(s.normalized_name)
            key = (EVIDENCE_WEIGHT[s.evidence_type], s.confidence)
            if cur is None or key > (EVIDENCE_WEIGHT[cur.evidence_type], cur.confidence):
                out[s.normalized_name] = s
        return out

    def skill_confidence(self) -> dict[str, float]:
        """Canonical skill -> ranking confidence (1.0 explicitly stated, 0.5 inferred)."""
        return {name: EVIDENCE_WEIGHT[s.evidence_type] for name, s in self.skill_index().items()}


class ProfileResponse(BaseModel):
    resume_id: str
    extraction_method: Literal["llm", "rule_based"] | None
    model: str | None
    warnings: list[str]
    profile: CandidateProfile
