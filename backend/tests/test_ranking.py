"""Pure unit tests for the ranking formula: exact values, no database."""

from datetime import date

import pytest

from app.services.ranking_service import (
    CandidateContext,
    JobFeatures,
    RankingConfig,
    RankingWeights,
    experience_signal,
    rank_job,
    recency_signal,
    salary_signal,
    semantic_signal,
    skill_signal,
)

TODAY = date(2026, 11, 28)
CFG = RankingConfig()


def job(**kw) -> JobFeatures:
    base = dict(id=1, required_skills=["python", "fastapi", "postgresql", "docker"], preferred_skills=["aws", "redis"],
                experience_min=2, experience_max=5, salary_min=120_000, salary_max=150_000, date_posted=TODAY)
    base.update(kw)
    return JobFeatures(**base)


def profile(skills: dict[str, float], years=None, salary=None) -> CandidateContext:
    return CandidateContext(skills=skills, skill_basis="profile", years_experience=years, expected_salary=salary)


# ------------------------------------------------------------------ skills
def test_skill_overlap_profile_mode_exact():
    # credit = 3 required + 0.5 * 1 preferred = 3.5; denom = 4 + 0.5 * 2 = 5 -> 70
    sig, m = skill_signal(profile({"python": 1, "fastapi": 1, "postgresql": 1, "aws": 1}), job())
    assert sig.score == 70.0 and sig.status == "available"
    assert m.missing_required == ["docker"] and m.missing_preferred == ["redis"]
    assert m.matched == ["aws", "fastapi", "postgresql", "python"]


def test_inferred_skill_gets_half_credit():
    explicit, _ = skill_signal(profile({"python": 1.0}), job())
    inferred, _ = skill_signal(profile({"python": 0.5}), job())
    assert explicit.score == 20.0 and inferred.score == 10.0


def test_skill_query_mode_measures_requested_coverage():
    c = CandidateContext(skills={"python": 1, "aws": 1, "rust": 1}, skill_basis="query")
    sig, m = skill_signal(c, job())
    # python required (1) + aws preferred (0.75) + rust absent (0) over 3 requested
    assert sig.score == pytest.approx(58.33, abs=0.01)
    assert m.missing_required is None  # no profile -> "missing" would be meaningless


def test_skill_signal_missing_data():
    assert skill_signal(CandidateContext(), job())[0].status == "unavailable"
    assert skill_signal(profile({"python": 1}), job(required_skills=[], preferred_skills=[]))[0].status == "unknown"


# ------------------------------------------------------------------ experience
@pytest.mark.parametrize(
    ("years", "emin", "emax", "expected", "status"),
    [
        (3, 2, 5, 100.0, "available"),
        (2, 2, 5, 100.0, "available"),  # boundary inclusive
        (1, 2, 5, 70.0, "available"),  # 1 yr short: -30
        (0, 5, 9, 0.0, "available"),  # far below: clamped at 0
        (7, 2, 5, 80.0, "available"),  # 2 yrs over: -10 each
        (20, 2, 5, 40.0, "available"),  # over-qualified floor
        (6, 5, None, 100.0, "available"),  # only minimum stated
        (3, None, None, None, "unknown"),
        (None, 2, 5, None, "unavailable"),
    ],
)
def test_experience_signal(years, emin, emax, expected, status):
    s = experience_signal(years, emin, emax)
    assert (s.score, s.status) == (expected, status)


# ------------------------------------------------------------------ recency
def test_recency_half_life_and_edges():
    assert recency_signal(TODAY, TODAY, 21).score == 100.0
    assert recency_signal(date(2026, 11, 7), TODAY, 21).score == 50.0
    assert recency_signal(date(2026, 10, 17), TODAY, 21).score == 25.0
    assert recency_signal(date(2026, 12, 5), TODAY, 21).score == 100.0  # future date clamps to age 0
    assert recency_signal(None, TODAY, 21).status == "unknown"


# ------------------------------------------------------------------ salary
@pytest.mark.parametrize(
    ("expected", "smin", "smax", "score", "status"),
    [
        (100_000, 120_000, 150_000, 100.0, "available"),  # whole range above
        (135_000, 120_000, 150_000, 85.0, "available"),  # midpoint -> 70 + 30*0.5
        (150_000, 120_000, 150_000, 70.0, "available"),  # at the top
        (160_000, 120_000, 150_000, 52.5, "available"),  # 6.25% short -> 70*(1-0.25)
        (300_000, 120_000, 150_000, 0.0, "available"),  # 50% short
        (140_000, None, 150_000, 100.0, "available"),  # one-sided range
        (140_000, None, None, None, "unknown"),
        (None, 120_000, 150_000, None, "unavailable"),
    ],
)
def test_salary_signal(expected, smin, smax, score, status):
    s = salary_signal(expected, smin, smax)
    assert (s.score, s.status) == (score, status)


# ------------------------------------------------------------------ semantic
def test_semantic_calibration_and_missing():
    assert semantic_signal(0.62, "semantic", True, CFG).score == 62.0
    calibrated = RankingConfig(semantic_floor=0.4, semantic_ceil=0.8)
    assert semantic_signal(0.6, "semantic", True, calibrated).score == 50.0
    assert semantic_signal(0.95, "semantic", True, calibrated).score == 100.0
    assert semantic_signal(None, "semantic", False, CFG).status == "unknown"
    assert semantic_signal(None, "none", False, CFG).status == "unavailable"
    assert semantic_signal(0.5, "lexical", False, CFG).score == 50.0


# ------------------------------------------------------------------ combination
def test_combined_score_exact_with_all_signals():
    c = profile({"python": 1, "fastapi": 1, "postgresql": 1, "aws": 1}, years=3, salary=135_000)
    r = rank_job(job(), c, similarity=0.8, relevance_method="semantic", has_embedding=True, today=TODAY, cfg=CFG)
    # 0.40*70 + 0.30*80 + 0.15*100 + 0.10*100 + 0.05*85 = 28 + 24 + 15 + 10 + 4.25
    assert r.score == 81.25
    assert sum(r.contributions.values()) == pytest.approx(r.score, abs=0.05)
    assert r.weights_used == {"skills": 0.4, "semantic": 0.3, "experience": 0.15, "recency": 0.1, "salary": 0.05}


def test_unavailable_signals_are_dropped_and_weights_renormalised():
    c = profile({"python": 1, "fastapi": 1, "postgresql": 1, "aws": 1})  # no years, no salary
    r = rank_job(job(), c, similarity=None, relevance_method="none", has_embedding=False, today=TODAY, cfg=CFG)
    # Usable: skills (0.40) and recency (0.10) -> 0.8*70 + 0.2*100 = 76
    assert r.score == 76.0
    assert r.weights_used["semantic"] == 0.0 and r.weights_used["experience"] == 0.0
    assert any(line.startswith("Not scored") for line in r.explanation)


def test_unknown_job_data_uses_neutral_prior_not_zero():
    c = profile({"python": 1}, years=3, salary=140_000)
    kw = dict(similarity=0.7, relevance_method="semantic", has_embedding=True, today=TODAY, cfg=CFG)
    no_salary = rank_job(job(salary_min=None, salary_max=None), c, **kw)
    meets = rank_job(job(salary_min=150_000, salary_max=170_000), c, **kw)
    far_below = rank_job(job(salary_min=60_000, salary_max=80_000), c, **kw)
    assert no_salary.signals["salary"].status == "unknown"
    assert no_salary.contributions["salary"] == 0.05 * 50  # prior, not 0
    assert far_below.score < no_salary.score < meets.score


def test_weights_validation_and_custom_weights():
    with pytest.raises(ValueError):
        RankingWeights(skills=-0.1)
    with pytest.raises(ValueError):
        RankingWeights(0, 0, 0, 0, 0)
    only_recency = RankingConfig(weights=RankingWeights(0, 0, 0, 1, 0))
    r = rank_job(job(date_posted=date(2026, 11, 7)), profile({"python": 1}), similarity=0.9,
                 relevance_method="semantic", has_embedding=True, today=TODAY, cfg=only_recency)
    assert r.score == 50.0


def test_ranking_is_deterministic():
    c = profile({"python": 1, "docker": 0.5}, years=4, salary=130_000)
    runs = {rank_job(job(), c, similarity=0.73, relevance_method="semantic", has_embedding=True, today=TODAY, cfg=CFG).score
            for _ in range(20)}
    assert len(runs) == 1
