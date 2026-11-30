"""get_skill_gap tool: adapter over Phase 3's deterministic skill_gap service."""

from __future__ import annotations

from app.agents.tool_registry import ToolContext, ToolSpec
from app.schemas.agent import SkillGapArgs
from app.services.skill_gap_service import skill_gap


def run(ctx: ToolContext, args: SkillGapArgs) -> dict:
    resume, profile = ctx.resolve_resume(args.resume_id, required=True)
    job = ctx.require_job(args.job_id)
    report = skill_gap(profile, job)
    data = report.model_dump(mode="json")
    # Keep the model's context lean: evidence quotes are summarised to the skill + strength.
    for key in ("existing_required", "existing_preferred"):
        data[key] = [{"skill": e["skill"], "strength": e["strength"], "evidence_type": e["evidence_type"]} for e in data[key]]
    data["resume_id"] = str(resume.id)
    return data


def summarize(result: dict) -> str:
    return (f"job #{result['job_id']}: required coverage {result['required_coverage_pct']}%, "
            f"{len(result['missing_required'])} missing required, {len(result['partial_matches'])} partial")


SPEC = ToolSpec(
    name="get_skill_gap",
    description=(
        "Compare the candidate's resume with one job's real requirements. Returns covered, partially covered "
        "and missing required/preferred skills with priorities, prerequisites and an ordered learning sequence."
    ),
    args_model=SkillGapArgs,
    handler=run,
    summarize=summarize,
)
