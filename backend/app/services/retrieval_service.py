"""Hybrid retrieval: SQL filters + candidate generation + deterministic ranking.

    1. Hard filters (location, remote, salary, experience, tech, seniority, ...) become a SQL
       WHERE clause, so excluded rows never leave PostgreSQL.
    2. Candidate generation (at most `search_candidate_pool` rows), one of three modes:
         semantic    : ORDER BY embedding <=> :query_vec LIMIT pool   (pgvector HNSW)
         lexical     : full-text match on search_tsv ranked by ts_rank_cd (no embedding available)
         filter_only : no query at all -> newest jobs passing the filters
       In semantic mode, filtered jobs that have no embedding yet are also fetched (via
       keyword/skill match) so a missing vector never makes a job invisible.
    3. ranking_service scores every candidate; we sort, then paginate.

The whole jobs table is never loaded: Python sees at most pool + pool/4 rows.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import Text, cast, func, literal, literal_column, or_, select, text
from sqlalchemy.dialects.postgresql import ARRAY, TSQUERY
from sqlalchemy.orm import Session, defer
from sqlalchemy.sql.elements import ColumnElement

from app.core.config import get_settings
from app.models.job import Job
from app.schemas.job import JobOut
from app.schemas.resume import CandidateProfile
from app.schemas.search import PartialSkillOut, RankedJob, SearchFilters, SearchRequest, SearchResponse, SignalOut, Timings
from app.services.embedding_service import Embedder, EmbeddingError
from app.services.ranking_service import (
    CandidateContext,
    JobFeatures,
    RankingConfig,
    RankingWeights,
    RankResult,
    rank_job,
)
from app.services.skills import detect_skills

log = logging.getLogger(__name__)


def ranking_config(weights: RankingWeights | None = None) -> RankingConfig:
    s = get_settings()
    return RankingConfig(
        weights=weights
        or RankingWeights(
            skills=s.rank_weight_skills,
            semantic=s.rank_weight_semantic,
            experience=s.rank_weight_experience,
            recency=s.rank_weight_recency,
            salary=s.rank_weight_salary,
        ),
        unknown_prior=s.rank_unknown_prior,
        recency_half_life_days=s.recency_half_life_days,
        semantic_floor=s.semantic_sim_floor,
        semantic_ceil=s.semantic_sim_ceil,
    )


def job_out(job: Job, has_embedding: bool) -> JobOut:
    out = JobOut.model_validate(job)
    out.has_embedding = has_embedding
    return out


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _text_array(values: list[str]):  # noqa: ANN202
    return literal(values, ARRAY(Text))


def build_filters(f: SearchFilters, today: date) -> list[ColumnElement[bool]]:
    """Translate validated filters into SQL predicates (all bound parameters -- no string SQL)."""
    clauses: list[ColumnElement[bool]] = []
    if f.remote_only:
        clauses.append(Job.remote_type == "remote")
    elif f.remote_types:
        clauses.append(Job.remote_type.in_(f.remote_types))
    if f.location:
        cond = Job.location.ilike(f"%{_escape_like(f.location)}%", escape="\\")
        clauses.append(or_(cond, Job.remote_type == "remote") if f.location_includes_remote else cond)
    if f.min_salary is not None:
        top = func.coalesce(Job.salary_max, Job.salary_min)
        cond = top >= f.min_salary
        clauses.append(or_(cond, top.is_(None)) if f.include_unknown_salary else cond)
    if f.experience_min is not None:
        clauses.append(or_(Job.experience_max.is_(None), Job.experience_max >= f.experience_min))
    if f.experience_max is not None:
        clauses.append(or_(Job.experience_min.is_(None), Job.experience_min <= f.experience_max))
    if f.employment_types:
        clauses.append(Job.employment_type.in_(f.employment_types))
    if f.technologies:
        if f.technology_match == "any":
            arr = _text_array(f.technologies)
            clauses.append(or_(Job.required_skills.overlap(arr), Job.preferred_skills.overlap(arr)))
        else:
            # "required + preferred together contain every tech" is equivalent to: for each
            # tech, (in required OR in preferred). Written this way every term can use the GIN
            # indexes; array_cat(...) @> X forces a sequential scan with a bad row estimate.
            for tech in f.technologies:
                one = _text_array([tech])
                clauses.append(or_(Job.required_skills.overlap(one), Job.preferred_skills.overlap(one)))
    if f.seniority:
        clauses.append(Job.seniority.in_(f.seniority))
    if f.company_sizes:
        clauses.append(Job.company_size.in_(f.company_sizes))
    if f.posted_within_days:
        clauses.append(Job.date_posted >= today - timedelta(days=f.posted_within_days))
    return clauses


def _or_tsquery(query: str):  # noqa: ANN202
    """websearch_to_tsquery ANDs every term; recall matters more here, so turn ANDs into ORs.
    The ::tsquery cast (not to_tsquery) avoids stemming the already-stemmed lexemes twice."""
    english = literal_column("'english'::regconfig")
    return cast(func.replace(cast(func.websearch_to_tsquery(english, query), Text), " & ", " | "), TSQUERY)


def build_candidate(
    req: SearchRequest, profile: CandidateProfile | None, query_skills: list[str]
) -> CandidateContext:
    skills: dict[str, float] = {}
    basis = "none"
    years = expected = None
    if profile is not None:
        skills, years, expected = profile.skill_confidence(), profile.years_experience, profile.expected_salary
        basis = "profile" if skills else "none"
    if req.candidate is not None:
        if req.candidate.skills:
            skills, basis = {s: 1.0 for s in req.candidate.skills}, "profile"
        years = req.candidate.years_experience if req.candidate.years_experience is not None else years
        expected = req.candidate.expected_salary if req.candidate.expected_salary is not None else expected
    if not skills and query_skills:
        skills, basis = {s: 1.0 for s in query_skills}, "query"
    if expected is None:
        expected = req.filters.min_salary  # a pay floor is the clearest expectation signal we have
    return CandidateContext(skills=skills, skill_basis=basis, years_experience=years, expected_salary=expected)


@dataclass
class _Row:
    job: Job
    has_embedding: bool
    similarity: float | None


def _fetch(db: Session, stmt) -> list[_Row]:  # noqa: ANN001
    return [_Row(r[0], bool(r[1]), None if r[2] is None else float(r[2])) for r in db.execute(stmt)]


def _base(*extra_cols):  # noqa: ANN002, ANN202
    # Never pull the 768-float vector or the tsvector into Python.
    return select(Job, Job.embedding.is_not(None), *extra_cols).options(defer(Job.embedding), defer(Job.search_tsv))


def semantic_stmt(filters: list[ColumnElement[bool]], query_vector: list[float], pool: int):  # noqa: ANN201
    """The vector-retrieval statement. Exposed so benchmarks EXPLAIN exactly what runs."""
    distance = Job.embedding.cosine_distance(query_vector)
    # ORDER BY must be exactly `embedding <=> :vec` for the HNSW index to be usable.
    return _base((1 - distance).label("sim")).where(*filters, Job.embedding.is_not(None)).order_by(distance).limit(pool)


def retrieve_candidates(
    db: Session,
    *,
    filters: list[ColumnElement[bool]],
    query: str | None,
    query_vector: list[float] | None,
    query_skills: list[str],
    pool: int,
) -> tuple[str, list[_Row]]:
    if query_vector is not None:
        # HNSW returns at most ef_search rows per scan; raise it to the pool size, and let
        # pgvector 0.8 keep scanning when filters discard candidates (iterative scan).
        db.execute(
            text("SELECT set_config('hnsw.ef_search', :ef, true), set_config('hnsw.iterative_scan', 'relaxed_order', true)"),
            {"ef": str(min(1000, max(40, pool)))},
        )
        rows = _fetch(db, semantic_stmt(filters, query_vector, pool))
        # Filter-passing jobs without a vector: keep them reachable via keyword/skill match.
        recall: list[ColumnElement[bool]] = []
        if query:
            recall.append(Job.search_tsv.op("@@")(_or_tsquery(query)))
        if query_skills:
            arr = _text_array(query_skills)
            recall += [Job.required_skills.overlap(arr), Job.preferred_skills.overlap(arr)]
        if recall:
            stmt = (
                _base(literal(None).label("sim"))
                .where(*filters, Job.embedding.is_(None), or_(*recall))
                .order_by(Job.id)
                .limit(max(1, pool // 4))
            )
            rows += _fetch(db, stmt)
        return "semantic", rows

    if query:
        tsq = _or_tsquery(query)
        rank = func.ts_rank_cd(Job.search_tsv, tsq)
        match = [Job.search_tsv.op("@@")(tsq)]
        if query_skills:
            arr = _text_array(query_skills)
            match += [Job.required_skills.overlap(arr), Job.preferred_skills.overlap(arr)]
        stmt = _base(rank.label("sim")).where(*filters, or_(*match)).order_by(rank.desc(), Job.id).limit(pool)
        rows = _fetch(db, stmt)
        top = max((r.similarity or 0.0 for r in rows), default=0.0)
        for r in rows:  # relative 0..1 so the strongest keyword match scores 100
            r.similarity = (r.similarity or 0.0) / top if top > 0 else 0.0
        return "lexical", rows

    stmt = _base(literal(None).label("sim")).where(*filters).order_by(Job.date_posted.desc().nulls_last(), Job.id).limit(pool)
    return "filter_only", _fetch(db, stmt)


def _rank_row(row: _Row, candidate: CandidateContext, method: str, today: date, cfg: RankingConfig) -> RankResult:
    """The single place a retrieved row is scored (search, matching and single-job matching)."""
    j = row.job
    features = JobFeatures(j.id, j.required_skills, j.preferred_skills, j.experience_min, j.experience_max,
                           j.salary_min, j.salary_max, j.date_posted)
    return rank_job(features, candidate, similarity=row.similarity, relevance_method=method,
                    has_embedding=row.has_embedding, today=today, cfg=cfg)


def _ranked_job(row: _Row, res: RankResult) -> RankedJob:
    return RankedJob(
        job=job_out(row.job, row.has_embedding),
        match_score=res.score,
        components={
            n: SignalOut(score=s.score, status=s.status, weight=res.weights_used[n],
                         contribution=res.contributions[n], detail=s.detail)
            for n, s in res.signals.items()
        },
        similarity=None if row.similarity is None else round(row.similarity, 4),
        matched_skills=res.skills.matched,
        matched_required_skills=res.skills.matched_required,
        matched_preferred_skills=res.skills.matched_preferred,
        partial_skills=[PartialSkillOut(**vars(p)) for p in res.skills.partial],
        missing_required_skills=res.skills.missing_required,
        missing_preferred_skills=res.skills.missing_preferred,
        explanation=res.explanation,
    )


def score_job(
    db: Session, job_id: int, *, profile: CandidateProfile | None, query_vector: list[float] | None,
    today: date | None = None,
) -> RankedJob | None:
    """Score ONE job exactly as hybrid_search scores it for a resume with no query or filters.

    Same similarity SQL expression (1 - (embedding <=> :vec)), same candidate context
    (build_candidate on an empty SearchRequest), same rank_job. Relevance method:
      * query_vector given -> "semantic" (a job without an embedding is scored as unknown,
        exactly as in semantic search)
      * no query_vector    -> "none": the semantic signal is unavailable and dropped (what
        search does in filter-only mode). The lexical fallback is NOT used: its score is
        relative to the best match in a result set, which is meaningless for a single job.
    Returns None if the job does not exist."""
    if query_vector is not None:
        stmt = _base((1 - Job.embedding.cosine_distance(query_vector)).label("sim")).where(Job.id == job_id)
        method = "semantic"
    else:
        stmt = _base(literal(None).label("sim")).where(Job.id == job_id)
        method = "none"
    rows = _fetch(db, stmt)
    if not rows:
        return None
    candidate = build_candidate(SearchRequest(), profile, [])
    return _ranked_job(rows[0], _rank_row(rows[0], candidate, method, today or date.today(), ranking_config()))


def _sort_key(sort: str):  # noqa: ANN202
    def relevance(p: tuple[_Row, RankResult]):  # noqa: ANN202
        row, res = p
        posted = row.job.date_posted.toordinal() if row.job.date_posted else 0
        return (-res.score, -(row.similarity if row.similarity is not None else -1.0), -posted, row.job.id)

    def by_date(p):  # noqa: ANN001, ANN202
        row, res = p
        return (row.job.date_posted is None, -(row.job.date_posted.toordinal() if row.job.date_posted else 0), -res.score, row.job.id)

    def by_salary(p):  # noqa: ANN001, ANN202
        row, res = p
        top = row.job.salary_max if row.job.salary_max is not None else row.job.salary_min
        return (top is None, -(top or 0), -res.score, row.job.id)

    return {"relevance": relevance, "date": by_date, "salary": by_salary}[sort]


def hybrid_search(
    db: Session,
    req: SearchRequest,
    embedder: Embedder | None,
    *,
    profile: CandidateProfile | None = None,
    query_vector: list[float] | None = None,
    today: date | None = None,
) -> SearchResponse:
    started = time.perf_counter()
    settings = get_settings()
    today = today or date.today()
    warnings: list[str] = []
    timings = Timings()

    query_skills = list(dict.fromkeys([*req.filters.technologies, *(detect_skills(req.query) if req.query else [])]))
    candidate = build_candidate(req, profile, query_skills)

    # A typed query takes precedence over a resume vector: it is the user's latest intent.
    if req.query:
        if embedder is None:
            warnings.append("Semantic search unavailable (GEMINI_API_KEY not configured); using keyword relevance.")
            query_vector = None
        else:
            t0 = time.perf_counter()
            try:
                query_vector = embedder.embed_query(req.query)
            except EmbeddingError as exc:
                log.warning("query embedding failed", extra={"fields": {"error": str(exc)}})
                warnings.append("Semantic search failed for this request; using keyword relevance.")
                query_vector = None
            timings.embedding_ms = round((time.perf_counter() - t0) * 1000, 1)

    t0 = time.perf_counter()
    mode, rows = retrieve_candidates(
        db,
        filters=build_filters(req.filters, today),
        query=req.query,
        query_vector=query_vector,
        query_skills=query_skills,
        pool=settings.search_candidate_pool,
    )
    timings.db_ms = round((time.perf_counter() - t0) * 1000, 1)

    t0 = time.perf_counter()
    cfg = ranking_config(RankingWeights(**req.weights.model_dump()) if req.weights else None)
    method = {"semantic": "semantic", "lexical": "lexical", "filter_only": "none"}[mode]
    ranked = [(row, _rank_row(row, candidate, method, today, cfg)) for row in rows]
    ranked.sort(key=_sort_key(req.sort))
    timings.ranking_ms = round((time.perf_counter() - t0) * 1000, 1)

    missing_vectors = sum(1 for r in rows if not r.has_embedding)
    if mode == "semantic" and missing_vectors:
        warnings.append(f"{missing_vectors} matching job(s) have no embedding yet; their relevance is scored as unknown.")

    start = (req.page - 1) * req.page_size
    page = ranked[start : start + req.page_size]
    results = [_ranked_job(row, res) for row, res in page]
    timings.total_ms = round((time.perf_counter() - started) * 1000, 1)
    log.info(
        "search",
        extra={"fields": {"mode": mode, "candidates": len(rows), "returned": len(results), **timings.model_dump()}},
    )
    return SearchResponse(
        query=req.query,
        mode=mode,
        skill_basis=candidate.skill_basis,
        query_skills=query_skills,
        total=len(ranked),
        candidate_pool_capped=len(rows) >= settings.search_candidate_pool,
        page=req.page,
        page_size=req.page_size,
        results=results,
        warnings=warnings,
        timings=timings,
    )
