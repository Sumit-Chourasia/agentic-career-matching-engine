"""Offline retrieval evaluation on the 220 seeded jobs. Never calls Gemini.

What it measures: the real search code (hybrid_search) against the real database, in LEXICAL
(keyword) mode -- the mode the app uses when it has no query embedding. Semantic search needs a
query embedding from Gemini, so it is NOT measured here; see `pytest -m live`.

Ground truth: data/eval/semantic_queries.json (written before this script). A job is relevant when
its title contains one of the query's role names.

Metrics at k=5, averaged over queries: Precision (share of the 5 that is relevant), Recall (share of
ALL relevant jobs found; many queries have 20+, so 5 results cannot reach 1.0 -- the best possible
value is reported next to it) and NDCG (rewards relevant jobs near the top; 1.0 is perfect).

The database connection is read-only and "today" is fixed, so quality numbers are repeatable.
Latency depends on the machine.

    python -m scripts.eval_retrieval
"""

from __future__ import annotations

import argparse
import json
import math
import platform
import statistics
import sys
import time
from datetime import UTC, date, datetime
from pathlib import Path

from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models.job import Job
from app.schemas.search import SearchRequest, WeightsIn
from app.services.retrieval_service import hybrid_search

ROOT = Path(__file__).resolve().parents[1]
TODAY = date(2026, 11, 28)  # fixed: the recency signal depends on it
SOURCE = "synthetic_demo"
# Only the keyword relevance signal, to separate retrieval from the rest of the ranking.
RELEVANCE_ONLY = WeightsIn(skills=0, semantic=1, experience=0, recency=0, salary=0)


# ------------------------------------------------------------------ metrics (pure, unit-tested)
def precision_at_k(ranked: list[int], relevant: set[int], k: int) -> float:
    return sum(r in relevant for r in ranked[:k]) / k


def recall_at_k(ranked: list[int], relevant: set[int], k: int) -> float:
    return sum(r in relevant for r in ranked[:k]) / len(relevant) if relevant else 0.0


def ndcg_at_k(ranked: list[int], relevant: set[int], k: int) -> float:
    dcg = sum(1 / math.log2(i + 2) for i, r in enumerate(ranked[:k]) if r in relevant)
    ideal = sum(1 / math.log2(i + 2) for i in range(min(k, len(relevant))))
    return dcg / ideal if ideal else 0.0


def percentile(values: list[float], p: float) -> float:
    """Nearest-rank percentile."""
    ordered = sorted(values)
    return ordered[max(0, math.ceil(p / 100 * len(ordered)) - 1)]


# ------------------------------------------------------------------ evaluation
def check_dataset(db: Session) -> dict[int, str]:
    """Job id -> title. Refuses to run on anything but the unchanged seed data."""
    seed = {j["external_id"]: j["title"] for j in json.loads((ROOT / "data" / "seed_jobs.json").read_text(encoding="utf-8"))}
    rows = db.execute(select(Job.id, Job.source, Job.external_id, Job.title)).all()
    if {r.external_id: r.title for r in rows if r.source == SOURCE} != seed or len(rows) != len(seed):
        sys.exit(f"The jobs table must hold exactly the {len(seed)} seeded jobs (found {len(rows)}). Run: python -m scripts.seed")
    return {r.id: r.title for r in rows}


def evaluate(db: Session, titles: dict[int, str], cases: list[dict], k: int, weights: WeightsIn | None, runs: int,
             *, baseline: bool = False) -> dict:
    queries, latencies = [], []
    for case in cases:
        # The baseline ignores the query: it shows the newest jobs, whatever was asked.
        request = (SearchRequest(sort="date", page_size=k) if baseline
                   else SearchRequest(query=case["query"], weights=weights, page_size=k))
        hybrid_search(db, request, None, today=TODAY)  # warm-up, not timed
        for _ in range(runs):
            started = time.perf_counter()
            response = hybrid_search(db, request, None, today=TODAY)
            latencies.append((time.perf_counter() - started) * 1000)
        expected = "filter_only" if baseline else "lexical"
        if response.mode != expected:
            sys.exit(f"expected {expected} mode, got {response.mode}")
        ranked = [r.job.id for r in response.results]
        relevant = {i for i, title in titles.items() if any(role in title for role in case["relevant_roles"])}
        queries.append({
            "query": case["query"],
            "relevant_jobs": len(relevant),
            "precision": precision_at_k(ranked, relevant, k),
            "recall": recall_at_k(ranked, relevant, k),
            "best_possible_recall": min(k, len(relevant)) / len(relevant),
            "ndcg": ndcg_at_k(ranked, relevant, k),
            "chance_precision": len(relevant) / len(titles),
            "top_titles": [titles[i] for i in ranked],
        })

    def mean(name: str) -> float:
        return round(statistics.mean(q[name] for q in queries), 3)

    return {
        "precision_at_5": mean("precision"),
        "recall_at_5": mean("recall"),
        "best_possible_recall_at_5": mean("best_possible_recall"),
        "ndcg_at_5": mean("ndcg"),
        "chance_precision_at_5": mean("chance_precision"),
        "latency_ms": {
            "p50": round(percentile(latencies, 50), 2),
            "p95": round(percentile(latencies, 95), 2),
            "samples": len(latencies),
        },
        "queries": queries,
    }


def markdown(report: dict) -> str:
    lines = [
        "# Retrieval benchmark (offline, no AI calls)",
        "",
        f"Run on {report['generated_at']} over {report['dataset']['jobs']} seeded synthetic jobs and "
        f"{report['dataset']['queries']} queries. Machine: {report['machine']}.",
        "",
        "**Mode: keyword (lexical) search.** Semantic (Gemini) search was not measured.",
        "",
        "| Ranking | Precision@5 | Recall@5 (best possible) | NDCG@5 | p50 | p95 |",
        "|---|---|---|---|---|---|",
    ]
    for name, r in report["results"].items():
        lines.append(
            f"| {name} | {r['precision_at_5']:.3f} | {r['recall_at_5']:.3f} ({r['best_possible_recall_at_5']:.3f}) | "
            f"{r['ndcg_at_5']:.3f} | {r['latency_ms']['p50']:.1f} ms | {r['latency_ms']['p95']:.1f} ms |"
        )
    chance = next(iter(report["results"].values()))["chance_precision_at_5"]
    lines += ["", f"Picking jobs at random would give Precision@5 of about {chance:.3f}.", ""]
    for name, r in report["results"].items():
        lines += [f"## {name}, per query", "", "| Query | Relevant jobs | P@5 | NDCG@5 |", "|---|---|---|---|"]
        lines += [f"| {q['query']} | {q['relevant_jobs']} | {q['precision']:.2f} | {q['ndcg']:.2f} |" for q in r["queries"]]
        lines.append("")
    lines += ["## Limits", "", *[f"* {x}" for x in report["limitations"]], ""]
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--runs", type=int, default=50, help="timed runs per query")
    parser.add_argument("--out", type=Path, default=ROOT / "reports" / "retrieval_benchmark.json")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be at least 1")

    truth = json.loads((ROOT / "data" / "eval" / "semantic_queries.json").read_text(encoding="utf-8"))
    k, cases = truth["k"], truth["queries"]
    engine = create_engine(get_settings().database_url)
    with Session(engine) as db:
        db.execute(text("SET TRANSACTION READ ONLY"))
        titles = check_dataset(db)
        results = {
            "App default (all five signals)": evaluate(db, titles, cases, k, None, args.runs),
            "Keyword relevance only": evaluate(db, titles, cases, k, RELEVANCE_ONLY, args.runs),
            "Baseline: newest jobs, query ignored": evaluate(db, titles, cases, k, None, args.runs, baseline=True),
        }
        version = db.scalar(text("SHOW server_version"))
    engine.dispose()

    report = {
        "generated_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "mode": "lexical",
        "gemini_calls": 0,
        "semantic_search": "NOT MEASURED (needs Gemini query embeddings)",
        "fixed_today": TODAY.isoformat(),
        "k": k,
        "dataset": {"jobs": len(titles), "queries": len(cases), "synthetic": True},
        "machine": f"{platform.system()} {platform.machine()}, Python {platform.python_version()}, PostgreSQL {version}",
        "results": results,
        "limitations": [
            "Only 8 queries, all over synthetic, templated jobs: do not generalise to real listings.",
            "Relevance is decided by job title, a rough stand-in for human judgement.",
            "The test is easy: the queries reuse many words of the templated job texts, so keyword search finds "
            "them. A perfect score here does not show how well the app handles different wording.",
            "Recall@5 is limited by k=5, because most queries have far more than 5 relevant jobs.",
            "Latency covers the search function and database for one caller, not HTTP or concurrent load.",
        ],
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n")
    args.out.with_suffix(".md").write_text(markdown(report), encoding="utf-8", newline="\n")
    print(json.dumps({n: {x: y for x, y in r.items() if x != "queries"} for n, r in results.items()}, indent=2))
    print(f"wrote {args.out} and {args.out.with_suffix('.md').name}")


if __name__ == "__main__":
    main()
