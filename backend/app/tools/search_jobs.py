"""search_jobs tool: a thin adapter over Phase 2's hybrid_search (no ranking logic here).

Records every executed search in search_sessions (ordered job ids). That table is the
agent's working memory: it powers "the second one" resolution and the job-id allow-list.
Job descriptions are deliberately NOT returned to the model (they are long, untrusted text);
the model gets ids, titles, scores and skill matches -- the facts it needs to answer.
"""

from __future__ import annotations

from sqlalchemy import select

from app.agents.tool_registry import ToolContext, ToolSpec
from app.models.conversation import SearchSession
from app.models.resume import Resume
from app.schemas.agent import SearchJobsArgs
from app.schemas.search import SearchFilters, SearchRequest
from app.services.retrieval_service import hybrid_search


def run(ctx: ToolContext, args: SearchJobsArgs) -> dict:
    resume, profile = ctx.resolve_resume(args.resume_id, required=False)
    vector = None
    if resume is not None and not args.query:
        stored = ctx.db.scalar(select(Resume.embedding).where(Resume.id == resume.id))
        vector = None if stored is None else list(stored)

    filters = SearchFilters(
        location=args.location,
        remote_only=args.remote_only,
        min_salary=args.min_salary,
        experience_max=None if args.experience_years is None else int(args.experience_years) + 1,
        employment_types=args.employment_type,
        technologies=args.technologies or [],
        seniority=args.seniority,
        company_sizes=args.company_size,
    )
    req = SearchRequest(
        query=args.query,
        filters=filters,
        candidate={"years_experience": args.experience_years} if args.experience_years is not None and profile is None else None,
        page_size=args.limit,
    )
    if req.query is None and vector is None and profile is None and not filters.model_dump(exclude_defaults=True):
        return {"results": [], "total": 0, "message": "Nothing to search for: give a query, filters or a resume."}

    resp = hybrid_search(ctx.db, req, ctx.embedder, profile=profile, query_vector=vector)
    results = []
    for pos, r in enumerate(resp.results, start=1):
        j = r.job
        results.append({
            "position": pos,
            "job_id": j.id,
            "title": j.title,
            "company": j.company,
            "location": j.location,
            "remote_type": j.remote_type,
            "employment_type": j.employment_type,
            "seniority": j.seniority,
            "salary": None if j.salary_max is None else {"min": j.salary_min, "max": j.salary_max},
            "match_score": r.match_score,
            "scores": {k: (v.score if v.status == "available" else v.status) for k, v in r.components.items()},
            "matched_required": r.matched_required_skills or r.matched_skills,
            "missing_required": r.missing_required_skills,
            "partial": [f"{p.skill} (via {p.via})" for p in r.partial_skills],
            "why": r.explanation[:3],
            "synthetic_demo_listing": j.is_synthetic,
        })
    ctx.db.add(SearchSession(
        conversation_id=ctx.conversation.id,
        query=args.query or "",
        filters=args.model_dump(mode="json", exclude_none=True, exclude={"query", "limit"}),
        retrieved_job_ids=[r["job_id"] for r in results],
    ))
    ctx.db.flush()
    ctx.allowed_job_ids.update(r["job_id"] for r in results)
    out = {
        "results": results,
        "total": resp.total,
        "mode": resp.mode,
        "ranked_against_resume": profile is not None,
        "warnings": resp.warnings,
    }
    if not results:
        out["message"] = "No jobs matched these criteria. Suggest relaxing a filter; do not invent listings."
    return out


def summarize(result: dict) -> str:
    n = len(result.get("results", []))
    if n == 0:
        return "no matching jobs"
    top = result["results"][0]
    return f"{n} job(s); top: #{top['job_id']} {top['title']} @ {top['company']} ({top['match_score']})"


SPEC = ToolSpec(
    name="search_jobs",
    description=(
        "Search the job database (hybrid semantic + keyword retrieval, deterministic five-signal ranking). "
        "Returns ranked jobs with ids, scores, matched and missing skills. Use for any request to find, "
        "filter or compare jobs. Results are synthetic demo listings."
    ),
    args_model=SearchJobsArgs,
    handler=run,
    summarize=summarize,
)
