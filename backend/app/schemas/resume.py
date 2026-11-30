"""Candidate profile contract.

Defined in Phase 2 because ranking consumes it; Phase 3's LLM extraction produces it.
Skills carry an ``evidence`` flag so the system never treats a guess as a fact:
  explicit -> the resume states it (ranking confidence 1.0)
  inferred -> implied by context, e.g. "built Django apps" implies Python (confidence 0.5)
"""

from typing import Literal

from pydantic import BaseModel, Field

from app.services.skills import canonical_skill

Evidence = Literal["explicit", "inferred"]
Seniority = Literal["intern", "junior", "mid", "senior", "staff"]


class SkillItem(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    evidence: Evidence = "explicit"


class Project(BaseModel):
    name: str = Field(max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    technologies: list[str] = Field(default_factory=list)


class Education(BaseModel):
    institution: str | None = None
    degree: str | None = None
    field_of_study: str | None = None
    graduation_year: int | None = Field(default=None, ge=1950, le=2100)


class CandidateProfile(BaseModel):
    years_experience: float | None = Field(default=None, ge=0, le=60)
    primary_stack: list[str] = Field(default_factory=list)
    programming_languages: list[SkillItem] = Field(default_factory=list)
    frameworks: list[SkillItem] = Field(default_factory=list)
    databases: list[SkillItem] = Field(default_factory=list)
    cloud_platforms: list[SkillItem] = Field(default_factory=list)
    tools: list[SkillItem] = Field(default_factory=list)
    projects: list[Project] = Field(default_factory=list)
    education: list[Education] = Field(default_factory=list)
    certifications: list[str] = Field(default_factory=list)
    target_roles: list[str] = Field(default_factory=list)
    preferred_locations: list[str] = Field(default_factory=list)
    remote_preference: Literal["remote", "hybrid", "onsite", "any"] | None = None
    expected_salary: int | None = Field(default=None, ge=0, le=2_000_000)
    seniority_level: Seniority | None = None

    def skill_confidence(self) -> dict[str, float]:
        """Canonical skill -> confidence. Explicit beats inferred when both appear."""
        out: dict[str, float] = {}
        for group in (self.programming_languages, self.frameworks, self.databases, self.cloud_platforms, self.tools):
            for item in group:
                name = canonical_skill(item.name)
                conf = 1.0 if item.evidence == "explicit" else 0.5
                out[name] = max(out.get(name, 0.0), conf)
        return out
