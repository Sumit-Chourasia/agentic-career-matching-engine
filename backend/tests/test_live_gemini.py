"""LIVE Gemini checks, independent of each other (pytest -m live -rs -s).

  test_live_embedding_smoke      4 embedding texts           dims, unit norm, relevance sanity
  test_live_semantic_relevance   job index + 8 query texts   Precision@5 vs ground truth
  test_live_resume_extraction    3 extraction calls*         schema + grounding invariants
  test_live_match_explanations   job index + 1 + 1 call      real explanations, scores untouched
  (* shared once per session with test_live_agent.py via the live_extractions fixture)

The job index comes from the real-embedding cache when possible (see tests/live_support.py);
each report states how many vectors came from the cache vs Gemini. Transient external failures
(429/503/504/timeouts) SKIP with "NOT VERIFIED: ..."; anything else FAILS. Reports go to
backend/reports/*.json.
"""

import json
import math
import statistics
import time
import uuid
from pathlib import Path

import pytest

from app.core.config import get_settings
from app.models.job import Job
from app.models.resume import Resume
from app.schemas.search import SearchRequest
from app.services.embedding_service import get_embedder
from app.services.llm_service import get_llm
from app.services.match_service import llm_explanations
from app.services.resume_parser import profile_embedding_text, skill_mentioned
from app.services.retrieval_service import hybrid_search
from tests.live_fixtures import live_extractions, live_job_index  # noqa: F401  (fixtures)
from tests.live_support import skip_if_transient

ROOT = Path(__file__).resolve().parents[1]
pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(not get_settings().gemini_api_key, reason="GEMINI_API_KEY not configured"),
]
SEMANTIC_ONLY = {"skills": 0, "semantic": 1, "experience": 0, "recency": 0, "salary": 0}


def write_report(name: str, data: dict) -> Path:
    out = ROOT / "reports" / name
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(data, indent=2, default=str), encoding="utf-8")
    return out


def cos(a, b) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


def test_live_embedding_smoke():
    emb = get_embedder()
    docs = ["Title: Machine Learning Engineer\nTrain PyTorch models and monitor drift in production.",
            "Title: Frontend Engineer\nBuild accessible React and TypeScript interfaces.",
            "Title: DevOps Engineer\nRun Kubernetes clusters with Terraform and Helm."]
    t0 = time.perf_counter()
    with skip_if_transient("embedding"):
        vecs = emb.embed_documents(docs)
        q = emb.embed_query("deploying deep learning models with pytorch")
    ms = (time.perf_counter() - t0) * 1000
    dims = get_settings().embedding_dim
    assert len(vecs) == 3 and all(len(v) == dims for v in [*vecs, q])
    assert all(abs(math.sqrt(sum(x * x for x in v)) - 1) < 1e-6 for v in [*vecs, q])
    sims = [cos(q, v) for v in vecs]
    write_report("live_embedding_smoke.json", {"model": emb.model_name, "dims": dims, "similarities": sims, "ms": round(ms)})
    assert sims[0] == max(sims), f"ML query should be closest to the ML job: {sims}"


def test_live_semantic_relevance(db, live_job_index):
    truth = json.loads((ROOT / "data" / "eval" / "semantic_queries.json").read_text(encoding="utf-8"))
    k, embedder = truth["k"], live_job_index["query_embedder"]
    per_query, all_sims = [], []
    for case in truth["queries"]:
        t0 = time.perf_counter()
        with skip_if_transient("query embedding"):
            qv = embedder.embed_query(case["query"])
        embed_ms = (time.perf_counter() - t0) * 1000
        resp = hybrid_search(db, SearchRequest(weights=SEMANTIC_ONLY, page_size=k), None, query_vector=qv)
        assert resp.mode == "semantic"
        titles = [r.job.title for r in resp.results]
        hits = [any(role in t for role in case["relevant_roles"]) for t in titles]
        sims = [r.similarity for r in resp.results]
        all_sims += sims
        per_query.append({"query": case["query"], "precision_at_k": sum(hits) / k, "top_titles": titles,
                          "similarities": sims, "embedding_ms": round(embed_ms, 1), "db_ms": resp.timings.db_ms})
    mean_p = statistics.mean(q["precision_at_k"] for q in per_query)
    report = {
        "model": embedder.model_name, "dimensions": get_settings().embedding_dim, "k": k,
        "mean_precision_at_k": round(mean_p, 3),
        "job_embedding_source": live_job_index["source"],
        "query_embeddings": "fresh from Gemini (never cached)",
        "query_embedding_ms_p50": statistics.median(q["embedding_ms"] for q in per_query),
        "retrieval_db_ms_p50": statistics.median(q["db_ms"] for q in per_query),
        "top_k_similarity": {"min": min(all_sims), "median": statistics.median(all_sims), "max": max(all_sims)},
        "queries": per_query,
    }
    out = write_report("live_semantic.json", report)
    print(json.dumps({x: y for x, y in report.items() if x != "queries"}, indent=2))
    assert mean_p >= 0.6, f"semantic precision regressed: {mean_p:.2f} (see {out})"


def test_live_resume_extraction(live_extractions):
    report = {"model": get_llm().model_name, "resumes": []}
    for name, item in live_extractions.items():
        out, text = item["outcome"], item["text"]
        p, norm = out.profile, " ".join(item["text"].lower().split())
        explicit = [s for s in p.all_skills() if s.evidence_type == "explicitly_stated"]
        assert out.method == "llm" and explicit, name
        assert all(skill_mentioned(norm, s.normalized_name, s.name) for s in explicit), name
        assert all(s.evidence is None or " ".join(s.evidence.lower().split()) in norm for s in p.all_skills()), name
        assert "@" not in json.dumps(p.model_dump()), "contact details leaked into the profile"
        if name == "new_grad.txt":
            assert p.previous_roles == [] and p.years_experience is None  # internship is not experience
        if name == "backend_engineer.txt":
            assert p.years_experience is not None and p.years_experience_basis is not None
        report["resumes"].append({"file": name, "usage": out.usage.as_dict(), "grounding_warnings": out.warnings,
                                  "skills_explicit": len(explicit), "skills_inferred": len(p.all_skills()) - len(explicit),
                                  "years_experience": p.years_experience, "years_basis": p.years_experience_basis,
                                  "roles": len(p.previous_roles), "internships": len(p.internships),
                                  "chars": len(text)})
    write_report("live_extraction.json", report)


def test_live_match_explanations(db, live_job_index, live_extractions):
    llm, embedder = get_llm(), live_job_index["query_embedder"]
    item = live_extractions["backend_engineer.txt"]
    profile = item["outcome"].profile
    resume = Resume(session_id="live-session-" + uuid.uuid4().hex[:12], filename="backend_engineer.txt",
                    extracted_text=item["text"], structured_profile=profile.model_dump(mode="json"),
                    extraction_status="succeeded", embedding_status="pending")
    db.add(resume)
    db.commit()
    with skip_if_transient("resume embedding"):
        vector = embedder.embed_query(profile_embedding_text(profile))  # resumes are never cached
    search = hybrid_search(db, SearchRequest(page_size=5), None, profile=profile, query_vector=vector)
    assert search.mode == "semantic" and len(search.results) == 5
    before = [(r.job.id, r.match_score) for r in search.results]
    jobs = {j.id: j for j in db.query(Job).filter(Job.id.in_([r.job.id for r in search.results]))}
    with skip_if_transient("match explanations"):
        explanations, usage = llm_explanations(llm, profile, search.results, jobs)
    assert set(explanations) <= set(jobs) and explanations, "model returned no usable explanations"
    assert before == [(r.job.id, r.match_score) for r in search.results]  # LLM never touches scores
    write_report("live_explanations.json", {
        "model": llm.model_name, "usage": usage.as_dict(), "job_embedding_source": live_job_index["source"],
        "results": [{"job_id": r.job.id, "title": r.job.title, "score": r.match_score,
                     "explanation": explanations[r.job.id].model_dump() if r.job.id in explanations else None}
                    for r in search.results]})
