"""draft_outreach tool: adapter over services/outreach_service.py. Returns a draft; never sends."""

from __future__ import annotations

from app.agents.tool_registry import ToolContext, ToolError, ToolSpec
from app.schemas.agent import DraftOutreachArgs
from app.services.llm_service import LLMError
from app.services.outreach_service import draft_outreach


def run(ctx: ToolContext, args: DraftOutreachArgs) -> dict:
    resume, profile = ctx.resolve_resume(args.resume_id, required=True)
    job = ctx.require_job(args.job_id)
    try:
        return draft_outreach(
            llm=ctx.llm, profile=profile, resume_text=resume.extracted_text, job=job, tone=args.tone,
            message_type=args.message_type, recipient_name=args.recipient_name, recipient_role=args.recipient_role,
        )
    except LLMError as exc:
        kind = "model_unavailable" if exc.transient else "model_error"
        raise ToolError(f"The drafting model failed: {str(exc)[:150]}", kind) from exc


def summarize(result: dict) -> str:
    return f"{result['message_type']} draft for #{result['job_id']} ({result['char_count']} chars, {result['source']})"


SPEC = ToolSpec(
    name="draft_outreach",
    description=(
        "Draft (never send) a LinkedIn message or email to a recruiter/hiring manager for one job, using only "
        "facts from the candidate's resume and the job posting. Returns the editable draft and the facts it used."
    ),
    args_model=DraftOutreachArgs,
    handler=run,
    summarize=summarize,
)
