"""Skill equivalence vs relatedness, and how partial credit flows into ranking."""

from datetime import date

import pytest

from app.services.ranking_service import CandidateContext, JobFeatures, skill_signal
from app.services.skills import best_match, canonical_skill, detect_skills, related_credit


@pytest.mark.parametrize(
    ("a", "b"),
    [("Postgres", "PostgreSQL"), ("postgres db", "postgresql"), ("K8s", "Kubernetes"), ("React.js", "react"),
     ("ReactJS", "React"), ("golang", "Go"), ("Node JS", "node.js"), ("react-native", "React Native")],
)
def test_equivalent_names_canonicalise_identically(a, b):
    assert canonical_skill(a) == canonical_skill(b)


@pytest.mark.parametrize(("a", "b"), [("Java", "JavaScript"), ("React", "React Native"), ("SQL", "PostgreSQL"), ("C", "C++")])
def test_distinct_skills_stay_distinct(a, b):
    assert canonical_skill(a) != canonical_skill(b)


def test_java_and_javascript_earn_no_credit_either_way():
    assert related_credit("java", "javascript") == 0.0
    assert related_credit("javascript", "java") == 0.0
    assert best_match({"java": 1.0}, "javascript") == ("none", 0.0, None)


def test_react_and_react_native_are_related_not_interchangeable():
    kind, credit, via = best_match({"react": 1.0}, "react native")
    assert (kind, via) == ("partial", "react") and 0 < credit < 1
    assert best_match({"react native": 1.0}, "react")[0] == "partial"


def test_sql_relations_are_directional():
    have_pg_need_sql = best_match({"postgresql": 1.0}, "sql")[1]
    have_sql_need_pg = best_match({"sql": 1.0}, "postgresql")[1]
    assert have_pg_need_sql == 0.75 and have_sql_need_pg == 0.5
    assert have_pg_need_sql > have_sql_need_pg  # a specific engine demonstrates SQL; not vice versa


def test_exact_beats_related_and_confidence_scales_partial():
    assert best_match({"sql": 1.0, "postgresql": 1.0}, "postgresql") == ("exact", 1.0, None)
    assert best_match({"mysql": 0.5}, "postgresql") == ("partial", 0.25, "mysql")  # inferred mysql


def test_detect_skills_keeps_react_native_whole():
    assert detect_skills("Capstone: React Native app with a Node.js API") == ["react native", "node.js"]


def _job(required, preferred=()):
    return JobFeatures(1, list(required), list(preferred), None, None, None, None, date(2026, 11, 1))


def test_partial_credit_in_ranking_is_less_than_exact_and_stays_missing():
    exact = CandidateContext(skills={"postgresql": 1.0, "python": 1.0}, skill_basis="profile")
    related = CandidateContext(skills={"mysql": 1.0, "python": 1.0}, skill_basis="profile")
    none = CandidateContext(skills={"python": 1.0}, skill_basis="profile")
    job = _job(["python", "postgresql"])
    s_exact, _ = skill_signal(exact, job)
    s_rel, m_rel = skill_signal(related, job)
    s_none, _ = skill_signal(none, job)
    assert s_exact.score == 100.0 and s_none.score == 50.0
    assert s_rel.score == 75.0  # (1 + 0.5) / 2
    assert m_rel.missing_required == ["postgresql"]  # partial is NOT a match
    assert [(p.skill, p.via, p.credit, p.required) for p in m_rel.partial] == [("postgresql", "mysql", 0.5, True)]
    assert m_rel.matched_required == ["python"]


def test_java_resume_gets_nothing_for_javascript_job():
    sig, m = skill_signal(CandidateContext(skills={"java": 1.0}, skill_basis="profile"), _job(["javascript", "react"]))
    assert sig.score == 0.0 and m.partial == []
