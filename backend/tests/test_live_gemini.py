"""LIVE semantic-relevance test against the real Gemini embedding API.

Excluded from normal runs (marker `live`). Run explicitly once GEMINI_API_KEY is set:

    pytest -m live -s

It embeds the 220 seed jobs (5 batched API calls), runs the ground-truth queries with
semantic-only weights, and writes reports/live_semantic.json with Precision@5 per query,
similarity distribution (to calibrate SEMANTIC_SIM_FLOOR/CEIL) and latency. The asserted
threshold is a regression floor, not a claimed accuracy -- read the report for real numbers.
"""

import json
import statistics
import time
from pathlib import Path

import pytest

from app.core.config import get_settings
from app.schemas.search import SearchRequest
from app.services.embedding_service import get_embedder
from app.services.ingestion_service import ingest_jobs
from app.services.retrieval_service import hybrid_search

ROOT = Path(__file__).resolve().parents[1]
pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(not get_settings().gemini_api_key, reason="GEMINI_API_KEY not configured"),
]

SEMANTIC_ONLY = {"skills": 0, "semantic": 1, "experience": 0, "recency": 0, "salary": 0}


def test_live_semantic_relevance(db):
    embedder = get_embedder()
    assert embedder is not None
    seed = json.loads((ROOT / "data" / "seed_jobs.json").read_text(encoding="utf-8"))
    truth = json.loads((ROOT / "data" / "eval" / "semantic_queries.json").read_text(encoding="utf-8"))
    k = truth["k"]

    t0 = time.perf_counter()
    stats = ingest_jobs(db, seed, embedder)
    ingest_s = time.perf_counter() - t0
    assert stats.embedding_error is None, stats.embedding_error
    assert stats.embedded == len(seed)

    per_query, all_sims = [], []
    for case in truth["queries"]:
        resp = hybrid_search(db, SearchRequest(query=case["query"], weights=SEMANTIC_ONLY, page_size=k), embedder)
        assert resp.mode == "semantic"
        titles = [r.job.title for r in resp.results]
        hits = [any(role in t for role in case["relevant_roles"]) for t in titles]
        sims = [r.similarity for r in resp.results]
        all_sims += sims
        per_query.append({
            "query": case["query"],
            "precision_at_k": sum(hits) / k,
            "top_titles": titles,
            "similarities": sims,
            "embedding_ms": resp.timings.embedding_ms,
            "db_ms": resp.timings.db_ms,
            "total_ms": resp.timings.total_ms,
        })

    mean_p = statistics.mean(q["precision_at_k"] for q in per_query)
    report = {
        "model": embedder.model_name,
        "dimensions": get_settings().embedding_dim,
        "k": k,
        "mean_precision_at_k": round(mean_p, 3),
        "seed_ingest_seconds": round(ingest_s, 2),
        "query_embedding_ms_p50": statistics.median(q["embedding_ms"] for q in per_query),
        "retrieval_db_ms_p50": statistics.median(q["db_ms"] for q in per_query),
        "top_k_similarity": {"min": min(all_sims), "median": statistics.median(all_sims), "max": max(all_sims)},
        "queries": per_query,
    }
    out = ROOT / "reports" / "live_semantic.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({k_: v for k_, v in report.items() if k_ != "queries"}, indent=2))
    for q in per_query:
        print(f"P@{k}={q['precision_at_k']:.2f}  {q['query'][:70]}")

    assert mean_p >= 0.6, f"semantic precision regressed: {mean_p:.2f} (see {out})"
