"""Deterministic skill-gap analysis: candidate profile vs one job's actual requirements.

No LLM: every item is computed from the stored profile and the job's structured skills, so
the output is reproducible and testable, and the agent tool (Phase 4) can call it freely.

Priority rules
    required, no related skill        -> high    "learn"
    required, related skill (partial) -> medium  "strengthen" (build on what you have)
    preferred, missing or partial     -> low
Learning order: priority first; a missing skill's prerequisites (services/skills.PREREQUISITES)
that the candidate also lacks are scheduled immediately before it. Skills the resume already
demonstrates are never recommended.
"""

from __future__ import annotations

from app.models.job import Job
from app.schemas.matching import ExistingSkill, GapItem, LearningStep, SkillGapReport
from app.schemas.resume import EVIDENCE_WEIGHT, CandidateProfile, Skill
from app.services.skills import PREREQUISITES, best_match

_PRIORITY_RANK = {"high": 0, "medium": 1, "low": 2}


def _strength(s: Skill) -> str:
    if s.evidence_type == "inferred":
        return "inferred"
    return "professional" if {"professional", "internship"} & set(s.contexts) else "non_professional"


def _existing(s: Skill, required: bool) -> ExistingSkill:
    return ExistingSkill(skill=s.normalized_name, required=required, evidence_type=s.evidence_type,
                         evidence=s.evidence, contexts=list(s.contexts), strength=_strength(s))


def skill_gap(profile: CandidateProfile, job: Job) -> SkillGapReport:
    index = profile.skill_index()
    confidence = {k: EVIDENCE_WEIGHT[v.evidence_type] for k, v in index.items()}
    existing_req, existing_pref, missing_req, missing_pref, partial = [], [], [], [], []
    notes: list[str] = []

    for required, skills in ((True, job.required_skills), (False, job.preferred_skills)):
        for skill in skills:
            if skill in index:
                (existing_req if required else existing_pref).append(_existing(index[skill], required))
                continue
            kind, credit, via = best_match(confidence, skill)
            label = "required" if required else "preferred"
            if kind == "partial":
                item = GapItem(
                    skill=skill, required=required, status="partial", related_skill=via, partial_credit=round(credit, 2),
                    priority="medium" if required else "low",
                    reason=f"{label.capitalize()} skill. Your {via} experience is related but not equivalent "
                           f"({credit:.0%} credit); learn what is specific to {skill}.",
                )
                partial.append(item)
            else:
                item = GapItem(
                    skill=skill, required=required, status="missing", priority="high" if required else "low",
                    reason=f"{label.capitalize()} skill with no related experience on your resume."
                    if required else "Listed as nice-to-have; not on your resume.",
                )
            (missing_req if required else missing_pref).append(item)

    for e in existing_req:
        if e.strength == "inferred":
            notes.append(f"'{e.skill}' is only implied by your resume; state it explicitly if you have used it.")
        elif e.strength == "non_professional":
            notes.append(f"'{e.skill}' appears only in projects/coursework/skills list; be ready to show depth in interviews.")

    # ---- learning sequence
    have = set(index)
    steps: list[LearningStep] = []
    scheduled: set[str] = set()

    def schedule(skill: str, kind: str, priority: str, reason: str, unlocks: list[str], depth: int = 0) -> None:
        if skill in scheduled or skill in have:
            return
        if depth < 3:
            for pre in PREREQUISITES.get(skill, ()):
                # A strongly related skill (e.g. MySQL for SQL, credit >= 0.6) already
                # demonstrates the foundation -- don't tell the candidate to learn it.
                if pre not in have and pre not in scheduled and best_match(confidence, pre)[1] < 0.6:
                    schedule(pre, "prerequisite", priority, f"Foundation for {skill}.", [skill], depth + 1)
        scheduled.add(skill)
        steps.append(LearningStep(order=len(steps) + 1, skill=skill, kind=kind, priority=priority, unlocks=unlocks, reason=reason))

    gaps = sorted(missing_req + missing_pref, key=lambda g: (_PRIORITY_RANK[g.priority], not g.required, g.skill))
    for g in gaps:
        schedule(g.skill, "strengthen" if g.status == "partial" else "learn", g.priority, g.reason, [])

    def pct(have_n: int, total: int) -> float | None:
        return round(100 * have_n / total, 1) if total else None

    return SkillGapReport(
        job_id=job.id,
        job_title=job.title,
        company=job.company,
        required_coverage_pct=pct(len(existing_req), len(job.required_skills)),
        preferred_coverage_pct=pct(len(existing_pref), len(job.preferred_skills)),
        existing_required=existing_req,
        existing_preferred=existing_pref,
        missing_required=missing_req,
        missing_preferred=missing_pref,
        partial_matches=partial,
        learning_sequence=steps,
        notes=notes,
    )
