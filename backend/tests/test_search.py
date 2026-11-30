"""Integration tests: hybrid retrieval against real PostgreSQL + pgvector."""

import math
import random
import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy import text

from app.core.config import get_settings
from app.models.job import Job
from app.models.resume import Resume
from app.schemas.search import SearchRequest
from app.services.ingestion_service import ingest_jobs
from app.services.retrieval_service import hybrid_search
from tests.conftest import DIM, FailingEmbedder, HashingEmbedder
from tests.test_ingestion import make_job

TODAY = date(2026, 11, 28)
SESSION = "test-session-aaaaaaaaaaaa"


def basis(i: int, j: int | None = None, w: float = 0.0) -> list[float]:
    """Unit vector along axis i, optionally tilted toward axis j by weight w."""
    v = [0.0] * DIM
    v[i] = 1.0
    if j is not None:
        v[j] = w
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


class FixedQueryEmbedder(HashingEmbedder):
    """Returns a chosen query vector -- lets tests assert exact cosine ordering."""

    def __init__(self, vector: list[float]):
        super().__init__()
        self.vector = vector

    def embed_query(self, text_: str) -> list[float]:
        return self.vector


def add_job(db, ext: str, embedding: list[float] | None = None, **kw) -> Job:
    fields = make_job(ext, **kw)
    from app.schemas.job import JobIn
    from app.services.ingestion_service import content_hash

    j = JobIn.model_validate(fields)
    row = Job(**j.model_dump(), content_hash=content_hash(j), embedding=embedding)
    db.add(row)
    db.commit()
    return row


def search(db, embedder=None, **body):
    return hybrid_search(db, SearchRequest(**body), embedder, today=TODAY)


def ids(resp) -> list[str]:
    return [r.job.external_id for r in resp.results]


# ------------------------------------------------------------------ vector search
def test_vector_similarity_ordering_is_exact(db):
    # cos(query=e0, job) = 1/sqrt(1+w^2) -> smaller tilt = more similar
    add_job(db, "far", basis(0, 1, 3.0))
    add_job(db, "close", basis(0, 1, 0.1))
    add_job(db, "mid", basis(0, 1, 1.0))
    add_job(db, "orthogonal", basis(5))
    r = search(db, FixedQueryEmbedder(basis(0)), query="anything", weights={"skills": 0, "semantic": 1, "experience": 0, "recency": 0, "salary": 0})
    assert r.mode == "semantic"
    assert ids(r) == ["close", "mid", "far", "orthogonal"]
    sims = [res.similarity for res in r.results]
    assert sims[0] == pytest.approx(1 / math.sqrt(1.01), abs=1e-4)
    assert sims[-1] == pytest.approx(0.0, abs=1e-6)
    assert r.results[0].components["semantic"].score == pytest.approx(99.5, abs=0.1)


def near(q: list[float], alpha: float, rng: random.Random) -> list[float]:
    """Unit vector with cosine ~alpha to q, random elsewhere (realistic high-dim geometry).

    Note: hand-built low-rank vectors (e.g. each in its own 2-D plane) form a degenerate HNSW
    graph in which some nodes are unreachable -- found while writing this test. HNSW is
    approximate; tests of recall must use realistic vectors."""
    noise = [rng.gauss(0, 1) for _ in range(DIM)]
    n = math.sqrt(sum(x * x for x in noise))
    v = [alpha * a + math.sqrt(1 - alpha**2) * b / n for a, b in zip(q, noise, strict=True)]
    m = math.sqrt(sum(x * x for x in v))
    return [x / m for x in v]


def test_hnsw_ef_search_is_raised_to_the_candidate_pool(db):
    """Regression guard: an HNSW scan returns at most hnsw.ef_search rows (default 40)."""
    rng = random.Random(7)
    q = basis(0)
    n = 120
    for i in range(n):
        add_job(db, f"j{i:03d}", near(q, 0.95 - 0.8 * i / n, rng))
    db.execute(text("SET LOCAL enable_seqscan = off"))  # force the HNSW path on a small table
    plan = "\n".join(r[0] for r in db.execute(
        text("EXPLAIN SELECT id FROM jobs ORDER BY embedding <=> CAST(:v AS vector) LIMIT 100"), {"v": str(q)}))
    assert "ix_jobs_embedding_hnsw" in plan
    default_cap = db.execute(text(
        "SELECT count(*) FROM (SELECT id FROM jobs ORDER BY embedding <=> CAST(:v AS vector) LIMIT 100) s"), {"v": str(q)}).scalar()
    assert default_cap == 40  # the pitfall: LIMIT 100 silently returns 40

    pool = get_settings().search_candidate_pool
    assert pool > 40 and n > pool
    r = search(db, FixedQueryEmbedder(q), query="q", page_size=50)
    assert r.total >= int(0.95 * pool)  # far above 40; approximate index may miss a few
    assert r.candidate_pool_capped is True
    assert ids(r)[:5] == ["j000", "j001", "j002", "j003", "j004"]


def test_filters_are_applied_before_ranking(db):
    add_job(db, "best-but-onsite", basis(0), remote_type="onsite")
    add_job(db, "ok-remote", basis(0, 1, 1.0), remote_type="remote")
    r = search(db, FixedQueryEmbedder(basis(0)), query="q", filters={"remote_only": True})
    assert ids(r) == ["ok-remote"]


def test_jobs_without_embeddings_remain_reachable(db):
    add_job(db, "embedded", basis(0), description="Kubernetes platform engineering role on AWS.")
    add_job(db, "pending", None, description="Kubernetes operators and platform engineering in Go.")
    r = search(db, FixedQueryEmbedder(basis(0)), query="kubernetes platform")
    assert set(ids(r)) == {"embedded", "pending"}
    pending = next(x for x in r.results if x.job.external_id == "pending")
    assert pending.components["semantic"].status == "unknown"
    assert pending.job.has_embedding is False
    assert any("no embedding" in w for w in r.warnings)


def test_no_embedder_falls_back_to_lexical(db, embedder):
    ingest_jobs(db, [
        make_job("k8s", title="DevOps Engineer", description="Run Kubernetes clusters with Terraform and Helm on AWS.", required_skills=["kubernetes", "terraform"]),
        make_job("react", title="Frontend Engineer", description="Build React interfaces with TypeScript and accessible components.", required_skills=["react", "typescript"]),
    ], embedder)
    r = search(db, None, query="kubernetes terraform")
    assert r.mode == "lexical"
    assert ids(r) == ["k8s"]
    assert r.results[0].components["semantic"].score == 100.0
    assert "GEMINI_API_KEY" in r.warnings[0]


def test_embedding_failure_falls_back_to_lexical(db, embedder):
    ingest_jobs(db, [make_job("a", description="Kubernetes and Terraform platform role.")], embedder)
    r = search(db, FailingEmbedder(), query="kubernetes")
    assert r.mode == "lexical" and ids(r) == ["a"]
    assert any("failed" in w for w in r.warnings)


def test_semantic_mode_with_hashing_embedder_end_to_end(db, embedder):
    ingest_jobs(db, [
        make_job("ml", title="Machine Learning Engineer", description="Train PyTorch models, deploy them, and monitor drift in production.", required_skills=["python", "pytorch"]),
        make_job("fe", title="Frontend Engineer", description="Build React and TypeScript interfaces with great accessibility.", required_skills=["react", "typescript"]),
    ], embedder)
    r = search(db, embedder, query="pytorch machine learning models in production")
    assert r.mode == "semantic" and ids(r)[0] == "ml"
    assert r.results[0].similarity > r.results[1].similarity


# ------------------------------------------------------------------ SQL filters
@pytest.fixture
def catalogue(db, embedder):
    jobs = [
        make_job("remote-py", remote_type="remote", location="Remote (US)", salary_min=150_000, salary_max=180_000,
                 required_skills=["python", "fastapi"], preferred_skills=["aws"], experience_min=3, experience_max=6,
                 company_size="startup", date_posted="2026-11-25"),
        make_job("seattle-java", remote_type="hybrid", location="Seattle, WA", salary_min=130_000, salary_max=160_000,
                 required_skills=["java", "spring boot"], preferred_skills=["kubernetes"], experience_min=5, experience_max=9,
                 company_size="large", title="Senior Java Developer", date_posted="2026-10-01"),
        make_job("nyc-nosalary", remote_type="onsite", location="New York, NY", salary_min=None, salary_max=None,
                 required_skills=["react", "typescript"], preferred_skills=["jest"], experience_min=None, experience_max=None, company_size="mid",
                 title="Frontend Engineer", date_posted="2026-11-27"),
        make_job("intern", remote_type="hybrid", location="Austin, TX", salary_min=60_000, salary_max=60_000,
                 required_skills=["python", "sql"], preferred_skills=["docker"], experience_min=0, experience_max=0, employment_type="internship",
                 title="Backend Engineer Intern", company_size="startup", date_posted=None),
    ]
    ingest_jobs(db, jobs, embedder)


@pytest.mark.parametrize(
    ("filters", "expected"),
    [
        ({"remote_only": True}, {"remote-py"}),
        ({"remote_types": ["hybrid", "onsite"]}, {"seattle-java", "nyc-nosalary", "intern"}),
        ({"location": "seattle"}, {"seattle-java", "remote-py"}),  # remote jobs pass location by default
        ({"location": "seattle", "location_includes_remote": False}, {"seattle-java"}),
        ({"location": "%x", "location_includes_remote": False}, set()),  # LIKE wildcards escaped
        ({"min_salary": 155_000}, {"remote-py", "seattle-java"}),
        ({"min_salary": 170_000}, {"remote-py"}),
        ({"min_salary": 170_000, "include_unknown_salary": True}, {"remote-py", "nyc-nosalary"}),
        ({"experience_min": 7}, {"seattle-java", "nyc-nosalary"}),  # unknown experience is kept
        ({"experience_max": 1}, {"intern", "nyc-nosalary"}),
        ({"employment_types": ["internship"]}, {"intern"}),
        ({"technologies": ["Python"]}, {"remote-py", "intern"}),
        ({"technologies": ["k8s"]}, {"seattle-java"}),  # alias + preferred skill match
        ({"technologies": ["python", "aws"], "technology_match": "all"}, {"remote-py"}),
        ({"technologies": ["python", "java"], "technology_match": "all"}, set()),
        ({"seniority": ["senior"]}, {"seattle-java"}),
        ({"seniority": ["intern", "junior"]}, {"intern"}),
        ({"company_sizes": ["startup"]}, {"remote-py", "intern"}),
        ({"posted_within_days": 7}, {"remote-py", "nyc-nosalary"}),  # unknown date excluded
        ({"remote_only": True, "min_salary": 200_000}, set()),
    ],
)
def test_sql_filters(db, catalogue, filters, expected):
    r = search(db, None, filters=filters, page_size=50)
    assert set(ids(r)) == expected
    assert r.total == len(expected)


def test_empty_results_shape(db, catalogue):
    r = search(db, None, query="haskell compilers", filters={"technologies": ["haskell"]})
    assert r.total == 0 and r.results == [] and r.mode == "lexical"


# ------------------------------------------------------------------ ranking through search
def test_profile_candidate_ranks_by_skill_overlap(db, catalogue):
    r = search(db, None, candidate={"skills": ["python", "fastapi", "aws"], "years_experience": 4})
    assert r.skill_basis == "profile"
    assert ids(r)[0] == "remote-py"
    top = r.results[0]
    assert top.matched_skills == ["aws", "fastapi", "python"]
    assert top.missing_required_skills == [] and top.components["experience"].score == 100.0


def test_query_skills_drive_overlap_without_profile(db, catalogue):
    r = search(db, None, query="java spring boot")
    assert r.skill_basis == "query" and r.query_skills == ["java", "spring boot"]
    assert ids(r)[0] == "seattle-java"
    assert r.results[0].missing_required_skills is None


def test_min_salary_becomes_salary_expectation(db, catalogue):
    r = search(db, None, filters={"min_salary": 155_000})
    for res in r.results:
        assert res.components["salary"].status == "available"


def test_sorting_options(db, catalogue):
    by_date = search(db, None, sort="date", page_size=50)
    assert ids(by_date) == ["nyc-nosalary", "remote-py", "seattle-java", "intern"]  # null date last
    by_salary = search(db, None, sort="salary", page_size=50)
    assert ids(by_salary) == ["remote-py", "seattle-java", "intern", "nyc-nosalary"]  # null salary last


def test_pagination_is_disjoint_and_complete(db, embedder):
    ingest_jobs(db, [make_job(f"p{i:02d}", date_posted=(TODAY - timedelta(days=i)).isoformat()) for i in range(23)], embedder)
    pages = [search(db, None, page=p, page_size=10) for p in (1, 2, 3, 4)]
    assert [len(p.results) for p in pages] == [10, 10, 3, 0]
    seen = [x for p in pages for x in ids(p)]
    assert len(seen) == len(set(seen)) == 23
    assert all(p.total == 23 for p in pages)


def test_search_is_deterministic(db, catalogue):
    a = search(db, None, query="python backend", candidate={"skills": ["python"]})
    b = search(db, None, query="python backend", candidate={"skills": ["python"]})
    assert [(x.job.id, x.match_score) for x in a.results] == [(x.job.id, x.match_score) for x in b.results]


# ------------------------------------------------------------------ API
def test_search_endpoint(client, db, catalogue):
    r = client.post("/jobs/search", json={"query": "python", "filters": {"remote_only": True}})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["mode"] == "semantic"  # client fixture injects the hashing embedder
    assert [x["job"]["external_id"] for x in body["results"]] == ["remote-py"]
    comp = body["results"][0]["components"]
    assert set(comp) == {"skills", "semantic", "experience", "recency", "salary"}
    assert body["results"][0]["explanation"]


@pytest.mark.parametrize(
    "payload",
    [
        {"filters": {"experience_min": 5, "experience_max": 2}},
        {"filters": {"min_salary": -1}},
        {"filters": {"remote_only": True, "remote_types": ["onsite"]}},
        {"filters": {"seniority": ["wizard"]}},
        {"filters": {"unknown_field": 1}},
        {"page_size": 51},
        {"page": 0},
        {"sort": "random"},
        {"weights": {"skills": 0, "semantic": 0, "experience": 0, "recency": 0, "salary": 0}},
        {"query": "x" * 501},
        {"resume_id": "not-a-uuid"},
    ],
)
def test_invalid_search_inputs_rejected(client, payload):
    assert client.post("/jobs/search", json=payload).status_code == 422


def _resume(db, session_id=SESSION, profile=True, embedding=None) -> Resume:
    r = Resume(
        session_id=session_id,
        filename="cv.txt",
        extracted_text="(test)",
        structured_profile={
            "years_experience": 4,
            "programming_languages": [{"name": "Python", "evidence": "Python", "evidence_type": "explicitly_stated"}],
            "frameworks": [{"name": "FastAPI", "evidence": "FastAPI", "evidence_type": "explicitly_stated"}],
            "cloud_platforms": [{"name": "AWS", "evidence_type": "inferred"}],
            "target_roles": ["Backend Engineer"],
            "expected_salary": 150_000,
        } if profile else None,
        extraction_status="succeeded" if profile else "failed",
        embedding=embedding,
    )
    db.add(r)
    db.commit()
    return r


def test_match_endpoint_uses_profile(client, db, catalogue):
    resume = _resume(db)
    r = client.post(f"/resumes/{resume.id}/match", json={"limit": 2}, headers={"X-Session-ID": SESSION})
    assert r.status_code == 200, r.text
    body = r.json()
    # The injected embedder lets match generate (and persist) the resume embedding on demand.
    assert body["query_basis"] == "resume_embedding" and len(body["results"]) == 2
    db.expire_all()
    assert db.get(Resume, resume.id).embedding_status == "succeeded"
    top = body["results"][0]
    assert top["job"]["external_id"] == "remote-py"
    assert top["matched_required_skills"] == ["python", "fastapi"]
    assert top["components"]["skills"]["score"] == 90.0  # (1 + 1 + 0.5 * 0.5 inferred aws) / 2.5
    assert top["components"]["experience"]["status"] == "available"
    assert top["components"]["salary"]["status"] == "available"


def test_match_uses_stored_resume_embedding(client, db):
    add_job(db, "near", basis(0, 1, 0.2))
    add_job(db, "far", basis(3))
    resume = _resume(db, embedding=basis(0))
    body = client.post(f"/resumes/{resume.id}/match", headers={"X-Session-ID": SESSION}).json()
    assert body["mode"] == "semantic" and body["query_basis"] == "resume_embedding"
    assert body["results"][0]["job"]["external_id"] == "near"


def test_resume_isolation_and_states(client, db, catalogue):
    resume = _resume(db)
    other = "other-session-bbbbbbbbbbbb"
    assert client.post(f"/resumes/{resume.id}/match").status_code == 401
    assert client.post(f"/resumes/{resume.id}/match", headers={"X-Session-ID": other}).status_code == 404
    assert client.post(f"/resumes/{uuid.uuid4()}/match", headers={"X-Session-ID": SESSION}).status_code == 404
    assert client.post(f"/resumes/{resume.id}/match", headers={"X-Session-ID": "short"}).status_code == 401
    failed = _resume(db, profile=False)
    assert client.post(f"/resumes/{failed.id}/match", headers={"X-Session-ID": SESSION}).status_code == 409
    # /jobs/search with resume_id is isolated the same way
    assert client.post("/jobs/search", json={"resume_id": str(resume.id)}).status_code == 401
    assert client.post("/jobs/search", json={"resume_id": str(resume.id)}, headers={"X-Session-ID": other}).status_code == 404
    ok = client.post("/jobs/search", json={"resume_id": str(resume.id)}, headers={"X-Session-ID": SESSION})
    assert ok.status_code == 200 and ok.json()["skill_basis"] == "profile"
