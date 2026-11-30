# Career Agent — Agentic Job Search & Career Matching

An AI career platform: upload a resume, get it parsed into a structured profile, search jobs with
hybrid (semantic + SQL) retrieval, see a transparent match score for every job, and talk to a
stateful agent that can search, analyse skill gaps and draft outreach.

> **Status: Phase 2 of 7 complete.** Backend, database, ingestion, hybrid retrieval and ranking
> are implemented and tested. Resume intelligence, the agent, the frontend, evaluation and
> deployment are still to come — sections for them below are marked *planned*.
>
> **All job listings are synthetic demo data** (`source = "synthetic_demo"`, fictional
> companies). They are not real vacancies.

## Contents
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Database schema](#database-schema)
- [Job ingestion](#job-ingestion)
- [Hybrid retrieval](#hybrid-retrieval)
- [Ranking formula](#ranking-formula)
- [Performance](#performance)
- [API](#api)
- [Local setup](#local-setup)
- [Testing](#testing)
- [Known limitations / technical debt](#known-limitations--technical-debt)
- [Project checklist](#project-checklist)

## Architecture

```mermaid
flowchart LR
    UI[React SPA<br/><i>planned</i>] -->|HTTPS JSON| API[FastAPI]
    API --> ING[Ingestion service]
    API --> RET[Retrieval service]
    RET --> RANK[Ranking service<br/>pure, deterministic]
    ING --> EMB[Embedding service]
    RET --> EMB
    EMB -->|google-genai| GEM[(Gemini API<br/>gemini-embedding-001)]
    ING --> PG[(PostgreSQL 17<br/>+ pgvector 0.8)]
    RET --> PG
    API -. planned .-> AGENT[Career agent<br/>Gemini function calling]
```

Design rules that the code follows:

* **Routes are thin.** Business logic lives in `app/services/`; routes validate input and resolve
  ownership.
* **Ranking never touches the LLM.** `ranking_service.py` is pure Python with no DB or network
  calls. LLM-written explanations (Phase 3) will describe these scores, never change them.
* **No fake AI in production.** Without `GEMINI_API_KEY`, embeddings are stored as *pending* and
  search falls back to PostgreSQL full-text search, and the response says so. Test doubles exist only
  in `tests/`.
* **Sync SQLAlchemy + psycopg 3.** FastAPI runs `def` endpoints in a thread pool. Latency is
  dominated by LLM calls, not DB concurrency, so async adds complexity without a measured win.

## Tech stack

| Layer | Choice | Notes |
|---|---|---|
| API | Python 3.12+ (3.14 locally), FastAPI, Pydantic v2 | |
| DB | PostgreSQL 17, pgvector 0.8.7, SQLAlchemy 2, Alembic | `pgvector/pgvector:pg17` image |
| Chat model | `gemini-3.8-flash` (env `GEMINI_CHAT_MODEL`) | Verified current against Google docs, Nov 2026 |
| Embeddings | `gemini-embedding-001` @ 768 dims (env) | See [why](#why-gemini-embedding-001-at-768-dimensions) |
| SDK | `google-genai` 2.8.0 | `client.models.embed_content` |
| Tests | pytest, HTTPX/TestClient, real Postgres | |

### Why `gemini-embedding-001` at 768 dimensions
* It supports `task_type`: jobs are embedded as `RETRIEVAL_DOCUMENT` and queries as `RETRIEVAL_QUERY`.
  The newer `gemini-embedding-2` drops `task_type` in favour of prompt prefixes, and merges a
  multi-part request into one embedding, which complicates batching.
* Matryoshka truncation from 3072 to **768** gives 4× less storage, and fits pgvector's
  **2000-dimension limit for HNSW indexes**. Truncated vectors are not unit-length, so the service
  L2-normalises them.

## Database schema

```mermaid
erDiagram
    jobs {
        int id PK
        text source "unique (source, external_id)"
        text external_id
        text title
        text company
        text description
        text_array required_skills "GIN"
        text_array preferred_skills "GIN"
        int experience_min
        int experience_max
        int salary_min
        int salary_max
        text location
        text remote_type "CHECK remote|hybrid|onsite"
        text employment_type "CHECK"
        text seniority "CHECK intern..staff"
        text company_size
        date date_posted
        bool is_synthetic
        text content_hash "sha256 of canonical record"
        text embedding_text_hash "sha256 of embedded text"
        vector_768 embedding "HNSW cosine"
        tsvector search_tsv "generated, GIN"
    }
    resumes {
        uuid id PK
        text session_id "owner"
        text filename
        text extracted_text
        jsonb structured_profile
        text extraction_status
        vector_768 embedding
    }
    conversations {
        uuid id PK
        text session_id
        uuid resume_id FK "ON DELETE SET NULL"
    }
    messages {
        int id PK
        uuid conversation_id FK "ON DELETE CASCADE"
        int seq "unique per conversation"
        text role "CHECK user|assistant|tool"
        jsonb tool_calls
        jsonb model_parts "verbatim Gemini parts"
    }
    search_sessions {
        int id PK
        uuid conversation_id FK
        text query
        jsonb filters
        jsonb retrieved_job_ids "ordered"
    }
    resumes ||--o{ conversations : "bound to"
    conversations ||--o{ messages : has
    conversations ||--o{ search_sessions : records
```

Migrations: `0001_initial_schema`, `0002_search_support` (seniority with a SQL backfill,
generated `search_tsv`, `preferred_skills` GIN, resume embedding). Both upgrade and downgrade
cleanly, and `alembic check` reports no drift.

Schema decisions worth defending:
* **Skills are `TEXT[]`, not JSONB.** Technology filters run in SQL with `&&` (overlap), backed by GIN.
* **Resume and conversation IDs are UUIDs.** They can't be guessed, so they can't be enumerated
  across sessions.
* **`messages.model_parts` stores Gemini's response parts verbatim.** Gemini 3 returns *thought
  signatures* that must be replayed unchanged on the next turn, or the API returns 400.

## Job ingestion

`POST /jobs/ingest` (admin token required when `ADMIN_TOKEN` is set; disabled in production
without one):

1. Validate every record **individually**. A bad record goes into `errors[]`; the rest proceed.
2. Canonicalise (skill aliases such as `Postgres → postgresql` and `k8s → kubernetes`; enum
   normalisation; derived seniority) and compute a SHA-256 **content hash**.
3. Look up existing rows by `(source, external_id)` in one query and classify each record as
   insert, update or unchanged.
4. Embed only when needed: the record is new, the **embedded text** changed (a second hash, so a
   salary edit costs no API call), the vector is missing (backfill), or the embedding model changed.
5. Call the embedding API **before** opening the write transaction.
6. Write everything in **one transaction** (`INSERT … ON CONFLICT DO UPDATE` plus a bulk UPDATE by
   primary key). Any DB error rolls back the whole batch and is re-raised.

If the text changes and re-embedding fails, the old vector is **cleared**. A stale vector would
silently mis-rank the job, which is worse than having none.

Seed: `python -m scripts.seed` loads 220 synthetic jobs (11 role families) through this same
pipeline. Rerunning it is idempotent.

## Hybrid retrieval

`POST /jobs/search` → `services/retrieval_service.py`

1. **SQL filters first.** Location (`ILIKE`, wildcards escaped; remote jobs pass by default),
   remote-only/remote types, minimum salary (strict by default; `include_unknown_salary` to relax),
   experience-range overlap (jobs with no stated range are kept), employment type, technologies
   (`any`/`all`, matching required ∪ preferred), seniority, company size, posting age. Every value
   is a bound parameter.
2. **Candidate generation**, up to `SEARCH_CANDIDATE_POOL` (default 100) rows:

   | Mode | When | How |
   |---|---|---|
   | `semantic` | a query embedding (or stored resume embedding) is available | `ORDER BY embedding <=> :q LIMIT pool` (HNSW) |
   | `lexical` | query text but no embedding (no key, or the API failed) | `search_tsv @@ tsquery`, ranked by `ts_rank_cd` |
   | `filter_only` | no query | newest jobs passing the filters |

   In semantic mode, jobs that pass the filters but have no embedding yet are also fetched via
   keyword/skill match, so a pending vector never makes a job invisible.
3. **Rank in Python** (≤ pool rows, never the whole table), sort deterministically, then paginate.

The semantic SQL the app actually runs (from `semantic_stmt`):

```sql
SELECT set_config('hnsw.ef_search', '100', true),
       set_config('hnsw.iterative_scan', 'relaxed_order', true);

SELECT jobs.<all columns except embedding & search_tsv>,
       jobs.embedding IS NOT NULL      AS has_embedding,
       1 - (jobs.embedding <=> :q)     AS sim            -- cosine similarity
FROM jobs
WHERE <filters> AND jobs.embedding IS NOT NULL
ORDER BY jobs.embedding <=> :q                           -- must be exactly this for HNSW
LIMIT :pool;
```

Three pgvector details the implementation handles, each verified by a test or the benchmark:
* **`ORDER BY` must be exactly `embedding <=> :q`.** Adding a tie-breaker column disables the
  index, so ties are broken in Python instead.
* **An HNSW scan returns at most `hnsw.ef_search` rows (default 40).** Without raising it,
  `LIMIT 100` silently returns 40. A test asserts this pitfall against the real index.
* **Filtering can starve an approximate search.** `hnsw.iterative_scan` (pgvector 0.8) keeps
  scanning until the limit is met. When filters are selective, the planner instead filters with
  B-tree/GIN indexes and computes exact distances on the subset, which is correct and gives
  recall 1.0.

## Ranking formula

All signals are on a 0–100 scale, and the weights are configurable (`RANK_WEIGHT_*` env vars, or
per request via `weights`):

| Signal | Weight | Definition |
|---|---|---|
| Skill overlap | 40% | **Profile mode:** `(Σ conf(required) + 0.5·Σ conf(preferred)) / (|R| + 0.5·|P|)`, where conf = 1.0 for explicit and 0.5 for inferred skills. **Query mode** (no profile): share of the requested technologies the job uses (required = 1, preferred = 0.75). |
| Semantic similarity | 30% | Cosine similarity, linearly calibrated (`SEMANTIC_SIM_FLOOR/CEIL`, default 0–1). Lexical fallback: `ts_rank_cd` relative to the best match. |
| Experience | 15% | In range = 100. Each year below the minimum −30. Each year above the maximum −10, floored at 40. |
| Recency | 10% | `100 · 0.5^(age_days / 21)` |
| Salary | 5% | Range fully ≥ expectation = 100. Expectation inside the range: 70–100. Below the range: 70 → 0 as the shortfall reaches 25%. |

**Missing data is never treated as zero.** There are two distinct cases:
* **Candidate side missing** (no skills, experience or expected pay given) → the signal is
  **unavailable**. It would be identical for every job, so it is dropped and the remaining
  weights are renormalised.
* **Job side missing** (no posted salary or experience range, no vector yet) → the signal is
  **unknown** and gets a neutral prior (`RANK_UNKNOWN_PRIOR`, default 50). Scoring it 0 would
  punish terse postings; dropping it would reward jobs for hiding information.

`final = Σ wᵢ·sᵢ / Σ wᵢ` over usable signals. Ties are broken by similarity, then recency, then job id.

### Worked example (real API response, dev database)
Request: `query="python fastapi backend APIs"`, filters `remote_only, min_salary=150000`,
candidate skills `python, fastapi, postgresql, docker` with 4 years' experience. There is no API
key, so the search runs in **lexical** mode. Top result: **#7 Backend Engineer @ Fernhill Foods**
(remote, $125k–$160k, 2–5 yrs, posted 51 days ago).

| Signal | Computation | Score | × weight | Points |
|---|---|---|---|---|
| Skills | covers 4/5 required, 0/3 preferred → 4 / (5 + 1.5) | 61.54 | 0.40 | 24.6 |
| Relevance | best keyword rank in the candidate set (lexical fallback) | 100.00 | 0.30 | 30.0 |
| Experience | 4 yrs within 2–5 | 100.00 | 0.15 | 15.0 |
| Recency | 100 · 0.5^(51/21) | 18.57 | 0.10 | 1.9 |
| Salary | expectation = the $150k floor; within $125–160k → 70 + 30·(160−150)/(160−125) | 78.57 | 0.05 | 3.9 |
| **Total** | | | | **75.4** |

Missing required skill reported: `rest apis`. Each result's `explanation[]` contains these lines verbatim.

## Performance

`python -m scripts.bench_retrieval --rows 20000 --runs 30` builds a scratch database with 20,000
jobs whose vectors are clustered (as real embeddings are), then compares HNSW with exact search.
Measured on the development machine (Windows 11, Docker Desktop, 12 cores) with a candidate pool of 100:

| Scenario (20k rows) | Plan chosen by Postgres | Server execution* | HNSW recall@100 vs exact | recall@10 |
|---|---|---|---|---|
| Semantic, unfiltered | HNSW index scan | **8.6 ms** (exact: ~110 ms) | 0.998 | 1.0 |
| Semantic, remote + min salary | B-tree bitmap → exact sort of 3.5k rows | 74 ms | 1.0 | 1.0 |
| Semantic, tech `all` (18% selectivity) | Seq scan → exact sort | 95 ms | 1.0 | 1.0 |
| Filter-only, remote + min salary | B-tree | client p50 27 ms | — | — |

\* `EXPLAIN (ANALYZE)` of the exact statement the app runs. **Client-observed** latency from the
Windows host adds a fixed ~50 ms per vector query. I traced this with cProfile (all time spent
blocked in socket `select`) and confirmed it by running the same query *inside* the container
(~3 ms). It's Docker Desktop's port forwarding of the ~9 KB vector parameter, not Postgres; to be
re-measured with the backend inside Compose in Phase 7.

Findings that changed the code:
* **Pool 200 → 100.** At 20k rows and `ef_search=200`, the planner sometimes flipped to a 110 ms
  sequential scan; at 100 it stayed on HNSW, and recall@pool rose from 0.978 to 0.998.
* **Tech `all` filter** rewritten from `array_cat(required, preferred) @> X` (row estimate 1 vs
  3,721 actual) to an AND of per-tech overlaps, which can use the GIN indexes (estimate 2,773).
* **`shm_size: 512mb`** added to Compose: parallel HNSW builds failed with Docker's 64 MB `/dev/shm`.

On the 220-job demo set, the planner correctly prefers a sequential scan; HNSW only matters at scale.

## API

Interactive docs at `/docs` (Swagger UI) while the server runs.

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | DB + pgvector check; 503 if the DB is down |
| POST | `/jobs/ingest` | Batch upsert (≤500), `X-Admin-Token` |
| GET | `/jobs`, `/jobs/{id}` | Listing / detail |
| POST | `/jobs/search` | Hybrid search. Body: `query`, `filters{…}`, `candidate{skills, years_experience, expected_salary}`, `resume_id`, `weights{…}`, `sort` (`relevance`/`date`/`salary`), `page`, `page_size` (≤50) |
| POST | `/resumes/{id}/match` | Top-N matches for a resume (`X-Session-ID` required). Matching is real; resume **upload** arrives in Phase 3 |

Every result returns `match_score`; `components.{skills,semantic,experience,recency,salary}` with
`score`, `status`, `weight` and `contribution`; `matched_skills`; `missing_required_skills`;
`missing_preferred_skills`; and `explanation[]`. Responses also include `mode`, `warnings`
and `timings`.

**Session isolation:** resumes belong to an anonymous `X-Session-ID` (16–64 URL-safe characters,
generated by the browser). Another session's resume returns **404**, so its existence isn't
confirmed. This is capability-based isolation for a public demo, **not authentication**.

## Local setup

Prerequisites: Docker Desktop, Python 3.12+.

```bash
cp .env.example .env                  # add GEMINI_API_KEY for semantic search (optional)
docker compose up -d db               # Postgres 17 + pgvector on localhost:5433
cd backend
python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt   # Windows path; bin/ on Unix
.venv/Scripts/alembic upgrade head
.venv/Scripts/python -m scripts.seed  # 220 synthetic jobs; rerun after adding a key to backfill embeddings
.venv/Scripts/uvicorn app.main:app --reload
```

Full `docker compose up --build` (backend + frontend) arrives in Phase 7.

## Testing

```bash
cd backend
.venv/Scripts/python -m pytest            # 93 tests, real Postgres, no network
.venv/Scripts/python -m pytest -m live -s # live Gemini relevance test (needs GEMINI_API_KEY)
```

* Tests recreate a `career_test` database from the Alembic migrations each run.
* The only test double is a deterministic feature-hashing embedder, injected through FastAPI
  dependency overrides. Exact-ordering tests write hand-built vectors to pgvector.
* **Live semantic test:** ground truth is in `data/eval/semantic_queries.json`, separate from the
  code. The test writes Precision@5, the similarity distribution (for calibrating
  `SEMANTIC_SIM_FLOOR/CEIL`) and latency to `reports/live_semantic.json`. **Not yet run: no API
  key configured, so no semantic accuracy is claimed.**

## Known limitations / technical debt

* **Semantic quality is unmeasured** until the live test runs with a key. The calibration
  defaults (0–1) are neutral placeholders.
* **Lexical fallback scores are relative** to the best match in each result set, so they can't be
  compared across queries. Templated synthetic descriptions also produce genuine rank ties.
* **Keyword fallback can't read intent.** "backend internships" ranks senior backend roles highly,
  because "internships" is just one OR'd keyword. Structured filters (`employment_types`,
  `seniority`) fix this; the Phase 4 agent will set them from natural language.
* **Candidate pool cap of 100.** Pagination covers the top 100 candidates per query
  (`candidate_pool_capped` flags it).
* **Filtered semantic search at scale** uses exact distances on the filtered subset (74–95 ms
  server time at 20k rows). Fine for this dataset; at 1M+ rows consider partitioning or partial HNSW
  indexes per remote type.
* **Seniority rules exist twice.** They're in Python (ingest) and as a frozen SQL backfill in
  migration 0002. A one-off check confirmed they agree on all 220 seed jobs.
* **No query-embedding cache.** Repeated identical queries pay for another embedding call (Phase 6).
* **Skill matching is exact after alias resolution.** There's no "partial" credit yet (e.g. `sql`
  vs `postgresql`); Phase 3's skill-gap analysis adds it.
* **`X-Session-ID` is not authentication.**

## Project checklist

- [x] **Phase 0** — environment inspection, docs verification, architecture plan
- [x] **Phase 1** — FastAPI, Postgres + pgvector, models and migrations, 220-job seed, idempotent ingestion, health check
- [x] **Phase 2** — vector search, SQL filters, lexical fallback, explainable ranking, `/jobs/search`, `/resumes/{id}/match` interface, 93 tests, benchmark
  - [ ] Live Gemini semantic test (implemented, waiting on an API key)
- [ ] **Phase 3** — resume upload/PDF parsing, LLM extraction, skill gaps, LLM explanations
- [ ] **Phase 4** — career agent: Gemini function calling, 3 tools, persisted memory
- [ ] **Phase 5** — React + TypeScript + Tailwind frontend
- [ ] **Phase 6** — evaluation suite (P@5, R@5, NDCG@5), latency/token observability
- [ ] **Phase 7** — Docker Compose full stack, Render/Railway deployment
