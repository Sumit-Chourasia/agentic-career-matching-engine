"""Retrieval performance benchmark (no API key needed).

Builds a scratch database `<db>_bench` with N synthetic jobs whose vectors are clustered
(realistic for embeddings: jobs of one role sit near each other), then measures:

  * exact (sequential scan) vs HNSW latency for top-pool vector retrieval
  * HNSW recall@pool vs exact search (approximation cost)
  * unfiltered vs filtered (remote+salary, technology) semantic retrieval
  * lexical full-text retrieval and filter-only retrieval
  * EXPLAIN (ANALYZE, BUFFERS) plans for each, saved to the report

Latencies are measured on whatever machine runs this; they are not universal numbers.

    python -m scripts.bench_retrieval --rows 20000 --runs 30
"""

import argparse
import json
import math
import random
import statistics
import time
from datetime import date, timedelta
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, insert, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models.job import Job
from app.schemas.search import SearchFilters
from app.services.retrieval_service import build_filters, retrieve_candidates, semantic_stmt

ROOT = Path(__file__).resolve().parents[1]
DIM = 768
TODAY = date(2026, 11, 28)


def unit(v: list[float]) -> list[float]:
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


def near(center: list[float], alpha: float, rng: random.Random) -> list[float]:
    noise = unit([rng.gauss(0, 1) for _ in range(DIM)])
    return unit([alpha * c + math.sqrt(1 - alpha * alpha) * z for c, z in zip(center, noise, strict=True)])


def setup_db(rows: int, seed: int) -> tuple[str, list[list[float]]]:
    base = make_url(get_settings().database_url)
    url = base.set(database=f"{base.database}_bench")
    admin = create_engine(base.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as c:
        c.execute(text(f'DROP DATABASE IF EXISTS "{url.database}" WITH (FORCE)'))
        c.execute(text(f'CREATE DATABASE "{url.database}"'))
    admin.dispose()
    cfg = Config(str(ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(ROOT / "alembic"))
    cfg.cmd_opts = type("o", (), {"x": [f"db_url={url.render_as_string(hide_password=False)}"]})()
    command.upgrade(cfg, "head")

    seed_jobs = json.loads((ROOT / "data" / "seed_jobs.json").read_text(encoding="utf-8"))
    rng = random.Random(seed)
    centers = [unit([rng.gauss(0, 1) for _ in range(DIM)]) for _ in range(40)]
    eng = create_engine(url)
    with eng.begin() as c:
        c.execute(text("DROP INDEX ix_jobs_embedding_hnsw"))  # bulk load first, index after
    t0 = time.perf_counter()
    batch = []
    with eng.begin() as c:
        for i in range(rows):
            src = dict(seed_jobs[i % len(seed_jobs)])
            src.pop("is_synthetic", None)
            src.update(
                source="bench",
                external_id=f"b{i}",
                is_synthetic=True,
                content_hash="bench",
                date_posted=TODAY - timedelta(days=rng.randint(0, 90)),
                seniority="mid",
                embedding=near(centers[i % len(centers)], rng.uniform(0.6, 0.9), rng),
            )
            batch.append(src)
            if len(batch) == 1000:
                c.execute(insert(Job), batch)
                batch = []
        if batch:
            c.execute(insert(Job), batch)
    load_s = time.perf_counter() - t0
    t0 = time.perf_counter()
    with eng.begin() as c:
        c.execute(text("SET maintenance_work_mem = '256MB'"))
        c.execute(text("CREATE INDEX ix_jobs_embedding_hnsw ON jobs USING hnsw (embedding vector_cosine_ops)"))
        c.execute(text("ANALYZE jobs"))
    index_s = time.perf_counter() - t0
    eng.dispose()
    print(f"loaded {rows} rows in {load_s:.1f}s; HNSW build {index_s:.1f}s")
    return url.render_as_string(hide_password=False), centers, {"load_s": round(load_s, 1), "hnsw_build_s": round(index_s, 1)}


def explain(db: Session, stmt) -> list[str]:  # noqa: ANN001
    """EXPLAIN (ANALYZE, BUFFERS) the app's own compiled statement with its real bind values.
    Vector literals are elided from the output (768 numbers per line is unreadable)."""
    dialect = db.get_bind().dialect
    compiled = stmt.compile(dialect=dialect)
    params = {}
    for key, value in compiled.params.items():
        proc = compiled.binds[key].type._cached_bind_processor(dialect)
        params[key] = proc(value) if proc else value
    rows = db.connection().exec_driver_sql("EXPLAIN (ANALYZE, BUFFERS) " + str(compiled), params)
    import re

    return [re.sub(r"'\[[-0-9.e,]+\]'", "'[...]'", r[0]) for r in rows]


def pct(values: list[float], p: float) -> float:
    s = sorted(values)
    return round(s[min(len(s) - 1, int(round(p / 100 * (len(s) - 1))))], 2)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rows", type=int, default=20_000)
    ap.add_argument("--runs", type=int, default=30)
    ap.add_argument("--pool", type=int, default=get_settings().search_candidate_pool)
    ap.add_argument("--seed", type=int, default=11)
    args = ap.parse_args()

    url, centers, build = setup_db(args.rows, args.seed)
    eng = create_engine(url)
    rng = random.Random(args.seed + 1)
    queries = [near(centers[rng.randrange(len(centers))], 0.9, rng) for _ in range(args.runs)]

    scenarios = {
        "semantic_unfiltered": SearchFilters(),
        "semantic_remote_salary": SearchFilters(remote_only=True, min_salary=150_000),
        "semantic_tech_all": SearchFilters(technologies=["python", "postgresql"], technology_match="all"),
    }
    report: dict = {"rows": args.rows, "runs": args.runs, "pool": args.pool, "build": build, "scenarios": {}}

    def timed(session_fn) -> tuple[list[float], list]:
        times, outs = [], []
        for q in queries:
            with Session(eng) as db:
                t0 = time.perf_counter()
                outs.append(session_fn(db, q))
                times.append((time.perf_counter() - t0) * 1000)
        return times, outs

    for name, f in scenarios.items():
        filters = build_filters(f, TODAY)

        def hnsw(db, q, filters=filters):  # noqa: ANN001, ANN202
            _, rows = retrieve_candidates(db, filters=filters, query=None, query_vector=q, query_skills=[], pool=args.pool)
            return [r.job.id for r in rows]

        def exact(db, q, filters=filters):  # noqa: ANN001, ANN202
            db.execute(text("SET LOCAL enable_indexscan = off"))  # force exact sequential scan + sort
            _, rows = retrieve_candidates(db, filters=filters, query=None, query_vector=q, query_skills=[], pool=args.pool)
            return [r.job.id for r in rows]

        hnsw(Session(eng), queries[0])  # warm cache
        t_h, ids_h = timed(hnsw)
        t_e, ids_e = timed(exact)
        recall = statistics.mean(len(set(a) & set(b)) / max(1, len(b)) for a, b in zip(ids_h, ids_e, strict=True))
        top10 = statistics.mean(len(set(a[:10]) & set(b[:10])) / max(1, min(10, len(b))) for a, b in zip(ids_h, ids_e, strict=True))

        with Session(eng) as db:
            db.execute(text("SELECT set_config('hnsw.ef_search', :ef, true), set_config('hnsw.iterative_scan', 'relaxed_order', true)"), {"ef": str(args.pool)})
            plan = explain(db, semantic_stmt(filters, queries[0], args.pool))

        report["scenarios"][name] = {
            "hnsw_ms": {"p50": pct(t_h, 50), "p95": pct(t_h, 95)},
            "exact_ms": {"p50": pct(t_e, 50), "p95": pct(t_e, 95)},
            "rows_returned_p50": statistics.median(len(x) for x in ids_h),
            "hnsw_recall_at_pool_vs_exact": round(recall, 4),
            "hnsw_recall_at_10_vs_exact": round(top10, 4),
            "uses_hnsw_index": any("ix_jobs_embedding_hnsw" in line for line in plan),
            "plan": plan,
        }

    # lexical and filter-only for comparison
    def lexical(db, q):  # noqa: ANN001, ANN202, ARG001
        _, rows = retrieve_candidates(db, filters=[], query="kubernetes terraform platform", query_vector=None, query_skills=["kubernetes", "terraform"], pool=args.pool)
        return len(rows)

    def filter_only(db, q):  # noqa: ANN001, ANN202, ARG001
        _, rows = retrieve_candidates(db, filters=build_filters(SearchFilters(remote_only=True, min_salary=150_000), TODAY), query=None, query_vector=None, query_skills=[], pool=args.pool)
        return len(rows)

    for name, fn in (("lexical", lexical), ("filter_only_remote_salary", filter_only)):
        t, _ = timed(fn)
        report["scenarios"][name] = {"ms": {"p50": pct(t, 50), "p95": pct(t, 95)}}

    out = ROOT / "reports" / "bench_retrieval.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\n{'scenario':28} {'hnsw p50/p95 ms':>18} {'exact p50/p95 ms':>18} {'recall@pool':>11} {'recall@10':>9} {'rows':>5} index")
    for name, s in report["scenarios"].items():
        if "hnsw_ms" in s:
            print(f"{name:28} {s['hnsw_ms']['p50']:>8} / {s['hnsw_ms']['p95']:<7} {s['exact_ms']['p50']:>8} / {s['exact_ms']['p95']:<7} "
                  f"{s['hnsw_recall_at_pool_vs_exact']:>11} {s['hnsw_recall_at_10_vs_exact']:>9} {s['rows_returned_p50']:>5} {s['uses_hnsw_index']}")
        else:
            print(f"{name:28} {s['ms']['p50']:>8} / {s['ms']['p95']:<7}")
    print(f"\nreport -> {out}")
    eng.dispose()


if __name__ == "__main__":
    main()
