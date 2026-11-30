"""Deterministic, explainable multi-signal ranking.

This module is pure: no DB, no network, no LLM. Retrieval decides WHICH jobs are candidates;
this module decides their ORDER and explains it. The LLM never touches these numbers.

Five signals, each normalised to 0..100:

  skills      40%  overlap between candidate skills and job requirements
  semantic    30%  query <-> job embedding cosine similarity (or lexical rank fallback)
  experience  15%  candidate years vs the job's required range
  recency     10%  exponential decay on posting age
  salary       5%  candidate's expected pay vs the job's posted range

Missing data is handled in two distinct ways -- the key design decision here:

  * "unavailable": the CANDIDATE side is missing (no skills given, no expected salary).
    The signal would be identical for every job, so it carries no ranking information.
    It is dropped and the remaining weights are renormalised.
  * "unknown": the JOB side is missing (no posted salary, no experience range). The
    signal gets a neutral prior (default 50). Scoring it 0 would punish jobs for being
    terse; dropping it would reward them for hiding information.

final = sum(w_i * s_i for usable i) / sum(w_i for usable i)
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date
from typing import Literal

from app.services.skills import best_match

Status = Literal["available", "unknown", "unavailable"]
SIGNALS = ("skills", "semantic", "experience", "recency", "salary")


@dataclass(frozen=True)
class RankingWeights:
    skills: float = 0.40
    semantic: float = 0.30
    experience: float = 0.15
    recency: float = 0.10
    salary: float = 0.05

    def __post_init__(self) -> None:
        values = [getattr(self, s) for s in SIGNALS]
        if any(v < 0 or not math.isfinite(v) for v in values):
            raise ValueError("ranking weights must be finite and >= 0")
        if sum(values) <= 0:
            raise ValueError("at least one ranking weight must be > 0")

    def get(self, name: str) -> float:
        return getattr(self, name)


@dataclass(frozen=True)
class RankingConfig:
    weights: RankingWeights = field(default_factory=RankingWeights)
    unknown_prior: float = 50.0
    recency_half_life_days: float = 21.0
    semantic_floor: float = 0.0
    semantic_ceil: float = 1.0


@dataclass(frozen=True)
class CandidateContext:
    """What ranking knows about the searcher.

    skills maps canonical skill -> confidence (1.0 explicitly stated, 0.5 inferred).
    skill_basis says where the skills came from, which changes what overlap means:
      profile -> "how much of the job's requirements does the candidate cover?"
      query   -> "how many of the technologies I asked for does the job use?"
    """

    skills: dict[str, float] = field(default_factory=dict)
    skill_basis: Literal["profile", "query", "none"] = "none"
    years_experience: float | None = None
    expected_salary: int | None = None


@dataclass(frozen=True)
class JobFeatures:
    id: int
    required_skills: list[str]
    preferred_skills: list[str]
    experience_min: int | None
    experience_max: int | None
    salary_min: int | None
    salary_max: int | None
    date_posted: date | None


@dataclass
class Signal:
    score: float | None  # 0..100, None when unavailable
    status: Status
    detail: str


@dataclass
class PartialSkill:
    skill: str  # the job's skill
    via: str  # the candidate's related skill that earned partial credit
    credit: float  # 0..1, already scaled by the candidate's evidence confidence
    required: bool


@dataclass
class SkillMatch:
    matched: list[str]
    missing_required: list[str] | None  # None in query mode (no profile to compare)
    missing_preferred: list[str] | None
    matched_required: list[str] = field(default_factory=list)
    matched_preferred: list[str] = field(default_factory=list)
    # Related-but-not-equivalent coverage (e.g. job wants SQL, candidate has PostgreSQL).
    # These skills still appear in missing_* -- partial credit is not a match.
    partial: list[PartialSkill] = field(default_factory=list)


@dataclass
class RankResult:
    job_id: int
    score: float
    signals: dict[str, Signal]
    weights_used: dict[str, float]  # normalised weights actually applied (0 if dropped)
    contributions: dict[str, float]  # points each signal added to the final score
    skills: SkillMatch
    explanation: list[str]


def _clamp(x: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, x))


# --------------------------------------------------------------------------- signals
def skill_signal(c: CandidateContext, job: JobFeatures) -> tuple[Signal, SkillMatch]:
    req, pref = job.required_skills, job.preferred_skills
    if not c.skills:
        return Signal(None, "unavailable", "no candidate or query skills to compare"), SkillMatch([], None, None)
    if not req and not pref:
        return Signal(None, "unknown", "job lists no structured skills"), SkillMatch([], None, None)

    if c.skill_basis == "query":
        # Coverage of the REQUESTED technologies: required hit = 1, preferred hit = 0.75.
        hits = [s for s in c.skills if s in req or s in pref]
        credit = sum(1.0 if s in req else 0.75 for s in hits)
        score = 100 * credit / len(c.skills)
        return (
            Signal(round(score, 2), "available", f"job uses {len(hits)}/{len(c.skills)} requested technologies"),
            SkillMatch(sorted(hits), None, None),
        )

    # Profile mode: coverage of the JOB's requirements. Preferred skills count half; inferred
    # candidate skills count at their confidence (0.5); explicitly related skills earn the
    # partial credit defined in services/skills.py (never full credit).
    partial: list[PartialSkill] = []

    def credit_for(skill: str, required: bool) -> float:
        kind, credit, via = best_match(c.skills, skill)
        if kind == "partial":
            partial.append(PartialSkill(skill, via, round(credit, 3), required))
        return credit

    credit = sum(credit_for(s, True) for s in req) + 0.5 * sum(credit_for(s, False) for s in pref)
    denom = len(req) + 0.5 * len(pref)
    score = 100 * credit / denom
    matched_req = [s for s in req if s in c.skills]
    matched_pref = [s for s in pref if s in c.skills]
    missing_req = [s for s in req if s not in c.skills]
    missing_pref = [s for s in pref if s not in c.skills]
    detail = f"covers {len(matched_req)}/{len(req)} required and {len(matched_pref)}/{len(pref)} preferred skills"
    if partial:
        detail += f"; partial credit for {len(partial)} related skill(s)"
    return Signal(round(score, 2), "available", detail), SkillMatch(
        sorted([*matched_req, *matched_pref]), missing_req, missing_pref, matched_req, matched_pref, partial
    )


def semantic_signal(
    similarity: float | None, method: Literal["semantic", "lexical", "none"], has_embedding: bool, cfg: RankingConfig
) -> Signal:
    if method == "none":
        return Signal(None, "unavailable", "no query text or vector")
    if method == "lexical":
        # `similarity` is already a 0..1 relative lexical rank.
        s = 0.0 if similarity is None else similarity
        return Signal(round(_clamp(100 * s), 2), "available", "keyword relevance (semantic search unavailable)")
    if not has_embedding or similarity is None:
        return Signal(None, "unknown", "job has no embedding yet")
    span = cfg.semantic_ceil - cfg.semantic_floor
    score = _clamp(100 * (similarity - cfg.semantic_floor) / span)
    return Signal(round(score, 2), "available", f"cosine similarity {similarity:.3f}")


def experience_signal(years: float | None, emin: int | None, emax: int | None) -> Signal:
    if years is None:
        return Signal(None, "unavailable", "candidate experience not provided")
    if emin is None and emax is None:
        return Signal(None, "unknown", "job does not state required experience")
    rng = f"{emin if emin is not None else '?'}-{emax if emax is not None else '?'} yrs"
    if emin is not None and years < emin:
        gap = emin - years
        return Signal(round(_clamp(100 - 30 * gap), 2), "available", f"{gap:g} yr(s) below the {rng} range")
    if emax is not None and years > emax:
        over = years - emax
        # Over-qualification is penalised gently and never below 40.
        return Signal(round(max(40.0, 100 - 10 * over), 2), "available", f"{over:g} yr(s) above the {rng} range")
    return Signal(100.0, "available", f"{years:g} yrs fits the {rng} range")


def recency_signal(posted: date | None, today: date, half_life_days: float) -> Signal:
    if posted is None:
        return Signal(None, "unknown", "posting date unknown")
    age = max(0, (today - posted).days)
    score = 100 * 0.5 ** (age / half_life_days)
    return Signal(round(score, 2), "available", f"posted {age} day(s) ago")


def salary_signal(expected: int | None, smin: int | None, smax: int | None) -> Signal:
    if expected is None:
        return Signal(None, "unavailable", "no salary expectation given")
    if smin is None and smax is None:
        return Signal(None, "unknown", "job does not post a salary")
    lo = smin if smin is not None else smax
    hi = smax if smax is not None else smin
    if lo >= expected:
        return Signal(100.0, "available", f"whole range ≥ expected ${expected:,}")
    if hi >= expected:
        # Expectation falls inside the range: 70..100 depending on how much of it is above.
        score = 70 + 30 * (hi - expected) / (hi - lo)
        return Signal(round(score, 2), "available", f"expected ${expected:,} is within ${lo:,}-${hi:,}")
    shortfall = (expected - hi) / expected
    score = _clamp(70 * (1 - shortfall / 0.25))
    return Signal(round(score, 2), "available", f"top of range ${hi:,} is {shortfall:.0%} below expected")


# --------------------------------------------------------------------------- combine
_LABELS = {
    "skills": "Skill overlap",
    "semantic": "Relevance",
    "experience": "Experience",
    "recency": "Recency",
    "salary": "Salary",
}


def rank_job(
    job: JobFeatures,
    candidate: CandidateContext,
    *,
    similarity: float | None,
    relevance_method: Literal["semantic", "lexical", "none"],
    has_embedding: bool,
    today: date,
    cfg: RankingConfig,
) -> RankResult:
    skill_sig, skill_match = skill_signal(candidate, job)
    signals = {
        "skills": skill_sig,
        "semantic": semantic_signal(similarity, relevance_method, has_embedding, cfg),
        "experience": experience_signal(candidate.years_experience, job.experience_min, job.experience_max),
        "recency": recency_signal(job.date_posted, today, cfg.recency_half_life_days),
        "salary": salary_signal(candidate.expected_salary, job.salary_min, job.salary_max),
    }
    usable = {n: s for n, s in signals.items() if s.status != "unavailable" and cfg.weights.get(n) > 0}
    total_w = sum(cfg.weights.get(n) for n in usable)

    weights_used = {n: 0.0 for n in SIGNALS}
    contributions = {n: 0.0 for n in SIGNALS}
    score = 0.0
    if total_w > 0:
        for n, s in usable.items():
            w = cfg.weights.get(n) / total_w
            value = s.score if s.status == "available" else cfg.unknown_prior
            weights_used[n] = round(w, 4)
            contributions[n] = round(w * value, 2)
            score += w * value

    explanation = []
    for n in sorted(usable, key=lambda k: -contributions[k]):
        s = signals[n]
        shown = f"{s.score:.0f}" if s.status == "available" else f"unknown→{cfg.unknown_prior:.0f}"
        explanation.append(f"{_LABELS[n]} {shown}/100 × {weights_used[n]:.0%} = {contributions[n]:.1f} pts ({s.detail})")
    dropped = [n for n in SIGNALS if n not in usable]
    if dropped:
        explanation.append("Not scored: " + "; ".join(f"{_LABELS[n]} ({signals[n].detail})" for n in dropped))

    return RankResult(job.id, round(score, 2), signals, weights_used, contributions, skill_match, explanation)
