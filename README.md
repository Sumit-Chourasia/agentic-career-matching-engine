# Career Agent — Agentic Job Search & Career Matching

An AI career platform: upload a resume, get it parsed into a structured profile, search jobs with
hybrid (semantic + SQL) retrieval, see a transparent match score for every job, and talk to a
stateful agent that can search, analyse skill gaps and draft outreach.

> **Status: backend complete through Phase 5A.1; frontend foundation (Phase 5B.1) in place.**
> Backend, database, ingestion, hybrid retrieval, ranking, resume intelligence and the stateful
> career agent are implemented and tested. The React frontend currently has its foundation: API
> client, session handling, live backend status and an app shell. Product screens, evaluation and
> deployment are still to come — sections for them below are marked *planned*.
>
> **No live Gemini check has passed yet.** A key is configured in development. Earlier live runs
> (before the resilience changes) failed on free-tier quota (429) and service availability
> (503/504), and the current live suite (`pytest -m live -rs -s`) hasn't completed a run yet.
> Gemini code paths are covered deterministically by stubbed transports and a scripted model.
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
- [Resume intelligence](#resume-intelligence)
- [Career agent](#career-agent)
- [Gemini quotas, retries and timeouts](#gemini-quotas-retries-and-timeouts)
- [Frontend](#frontend)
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
    API --> RES[Resume service<br/>upload · extract · embed]
    RES --> DOC[Document service<br/>pypdf, validation]
    RES --> PARSE[Resume parser<br/>LLM + grounding]
    PARSE --> LLM[(Gemini API<br/>gemini-3.8-flash)]
    API --> MATCH[Match + skill-gap services]
    MATCH --> RET
    MATCH --> LLM
    RES --> PG
    API --> AGENT[Career agent<br/>native function calling<br/>3 tools, persisted memory]
    AGENT --> RET
    AGENT --> MATCH
    AGENT --> LLM
```

Design rules that the code follows:

* **Routes are thin.** Business logic lives in `app/services/`; routes validate input and resolve
  ownership.
* **Ranking never touches the LLM.** `ranking_service.py` is pure Python with no DB or network
  calls. LLM-written match explanations describe these scores and never change them.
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
| Chat model | `gemini-3.8-flash` (env `GEMINI_CHAT_MODEL`) | Listed as stable by Google, checked 2 Dec 2026 (`gemini-2.5-flash` is deprecated) |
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

### Search quality benchmark (no AI calls)

`cd backend && python -m scripts.eval_retrieval` runs the real search code on the 220 demo jobs and
writes `backend/reports/retrieval_benchmark.json` and `.md`. Measured on 2026-12-02
(Windows AMD64, Python 3.14.2, PostgreSQL 17.12 (Debian 17.12-1.pgdg12+1); 8 queries, 50 timed runs each):

| Ranking | Precision@5 | Recall@5 | NDCG@5 | p50 | p95 |
|---|---|---|---|---|---|
| App default (all five signals) | 1.000 | 0.146 (best possible 0.146) | 1.000 | 14.4 ms | 20.9 ms |
| Keyword relevance only | 1.000 | 0.146 (best possible 0.146) | 1.000 | 14.1 ms | 20.8 ms |
| Baseline: newest jobs, query ignored | 0.225 | 0.028 (best possible 0.146) | 0.234 | 8.4 ms | 10.9 ms |

* **This is keyword search only.** Semantic (Gemini) search is **not measured**.
* **The test is easy.** The queries reuse words from the templated demo jobs, so a perfect score does
  not predict quality on real job ads.
* Recall@5 is low because most queries have 20 to 60 relevant jobs and only 5 are shown.
* Latency is for one user and does not include HTTP.

## Resume intelligence

```mermaid
flowchart TD
    U[POST /resumes/upload<br/>PDF or TXT, X-Session-ID] --> V{validate<br/>extension + magic bytes<br/>size + page cap}
    V -- reject --> E[4xx with code:<br/>unsupported_type · type_mismatch · pdf_corrupted<br/>pdf_encrypted · ocr_required · empty_document · file_too_large]
    V --> X[pypdf / text decode → normalise<br/>stored: resumes.extracted_text]
    X --> S[strip lines addressed to an AI<br/>'ignore previous instructions…']
    S --> L{Gemini configured?}
    L -- yes --> G[Gemini structured output<br/>JSON schema = CandidateProfile<br/>retry 429/5xx, 1 repair pass]
    L -- no --> R[rule-based: only technologies<br/>literally named in the text]
    G -- fails --> F[extraction_status = failed<br/>retry: POST /resumes/id/extract]
    G --> GR[ground_profile<br/>deterministic checks vs sanitised text]
    R --> GR
    GR --> P[(structured_profile JSONB<br/>+ warnings, tokens, latency)]
    P --> EM[embed profile text<br/>RETRIEVAL_QUERY, 768-d]
    EM -- no key / error --> ES[embedding_status = unavailable / failed<br/>profile kept; retry endpoint]
    EM --> M[POST /resumes/id/match]
```

Each stage commits its own result. An LLM outage never loses the upload, and an embedding
outage never loses the profile. **The original file is processed in memory and never written to
disk**; only the extracted text and the structured profile are stored. `DELETE /resumes/{id}`
removes the text, profile, embedding and match snapshots (FK cascade), and detaches
conversations (FK `SET NULL`).

### PDF and text extraction (`services/document_service.py`)
* **Type comes from content.** A `.pdf` must start with `%PDF-`, and a `.txt` must decode as
  text with no NUL bytes. A mismatch in either direction is rejected.
* **Limits:** `MAX_UPLOAD_BYTES` (default 5 MB; checked against `Content-Length` and by reading at
  most limit+1 bytes), 15 pages, 60k characters (truncation is reported as a warning).
* **pypdf**, non-strict. Encrypted PDFs are tried with an empty password (many only restrict
  editing); otherwise `pdf_encrypted`. A page that fails to parse doesn't hide the others.
* **Scanned PDFs:** fewer than 80 non-whitespace characters → `ocr_required`. Nothing is stored,
  and the upload is never reported as a success.
* **Normalisation:** NFKC, unified newlines and bullets, collapsed spaces, words hyphenated across
  a line break re-joined (`Kuber-\nnetes`). **Line structure is kept**, because section boundaries
  (Experience / Projects / Skills) carry meaning.
* Text decoding: UTF-8 (with BOM), UTF-16 with BOM, and cp1252 only when the result is ≥95% printable.

### Candidate profile schema (`schemas/resume.py`)
| Field | Type | Rule |
|---|---|---|
| `programming_languages`, `frameworks`, `databases`, `cloud_platforms`, `developer_tools`, `technical_skills` | `Skill[]` | see below |
| `years_experience` + `years_experience_basis` + `_evidence` | float / `computed_from_roles` \| `explicitly_stated` \| null | never from graduation year |
| `seniority_level` | intern…staff \| null | stated, or derived from verified years |
| `previous_roles`, `internships` | `Position[]` (title, organization, `YYYY[-MM]` dates, is_current, employment_type, technologies) | internships kept separate |
| `projects` | `Project[]` with `context`: professional / academic / personal / hackathon / open_source | |
| `education`, `certifications` | nested models | must appear in the text |
| `soft_skills`, `primary_stack`, `target_roles`, `preferred_locations` | `str[]` | |
| `remote_preference`, `expected_salary`, `career_summary` | nullable | only if stated |

`Skill = {name, normalized_name, evidence, confidence, evidence_type, contexts}`
* `evidence` is a verbatim snippet.
* `evidence_type` is `explicitly_stated` or `inferred`.
* `contexts` ⊆ {professional, internship, academic, personal_project, skills_section, certification, other},
  which is how "used in a paid role" is kept apart from "appeared in a class project".
* `normalized_name` is **always recomputed** by our canonicaliser; the model's value is ignored.
* A skill with no evidence can't be `explicitly_stated`.
* Contact details (name, email, phone, address, URLs) are **not in the schema at all**.

### Structured extraction and grounding
Gemini (`GEMINI_CHAT_MODEL`, default `gemini-3.8-flash`) is called with
`response_mime_type="application/json"`, `response_json_schema=CandidateProfile.model_json_schema()`,
temperature 0.1 and thinking level `LOW`. The output is then **validated locally with the same
Pydantic model**. Error handling (`services/llm_service.py`):
* 429/5xx and timeouts: up to 3 attempts with exponential backoff.
* Other 4xx: fail fast.
* Schema-invalid JSON: one repair turn that feeds the validation errors back, then `LLMError`.
* Blocked or empty responses: explicit errors.

Token usage (prompt / completion / thinking / total) and latency are stored in
`resumes.extraction_meta`. If a configured model fails, the status is `failed` with the error.
**There is no silent fallback**; `POST /resumes/{id}/extract` retries.

**Prompt-injection defence, in layers:**
1. Lines that address an AI system are removed before the model sees the text, and the count is
   reported to the user.
2. The resume is wrapped in `<resume>` tags with a system instruction that the content is
   untrusted data.
3. Structured output limits what the model can return.
4. **`ground_profile` re-checks every claim against the sanitised text.** Anything supported only
   by an injected line is rejected too.

`ground_profile` rules (all deterministic, and every correction becomes a user-visible warning):
* An `explicitly_stated` skill must be named in the text (any alias, with word boundaries so `java`
  isn't found inside `javascript`). Otherwise it's **dropped**.
* An evidence quote that isn't verbatim is replaced by the real line that names the skill. A skill
  that is named is marked explicitly stated; an unnamed inference is capped at 0.4–0.6 confidence.
* **Years of experience:** computed from dated non-internship roles with overlaps merged (and
  `null` if any counted role lacks dates). Otherwise a model number survives only with a verbatim
  "N years … experience" quote. Otherwise `null`.
* Salary, remote preference, locations, target roles, certifications, organisations and schools
  survive only if the text mentions them.

**Without a key**, a rule-based extractor records only technologies literally named in the text.
Each has the line as evidence and the resume section it appeared under as context; it's labelled
`extraction_method: "rule_based"` with a warning. Roles, education and projects are deliberately
not attempted.

### Skill normalisation and matching (`services/skills.py`)
| Relation | Example | Credit |
|---|---|---|
| **Equivalent** (alias table) | Postgres = PostgreSQL, K8s = Kubernetes, ReactJS = React | full (it *is* the same skill) |
| **Related, directional** (`_RELATED[(have, need)]`) | PostgreSQL → SQL 0.75 · SQL → PostgreSQL 0.5 · React → React Native 0.4 · TypeScript → JavaScript 0.8 · Docker → Kubernetes 0.25 · GitHub Actions → CI/CD 0.8 | partial, and still listed as *missing* |
| **Unrelated by design** | Java ↔ JavaScript, C ↔ C++ | 0 |

These are explicit tables, not fuzzy matching: every pair is reviewable and unit-tested.
Directionality matters because a specific engine demonstrates the generic skill better than the
other way round. In ranking, a job skill's credit is `max(exact confidence, related credit ×
confidence)`. A partial match is reported under `partial_skills` but **never removed from
`missing_*`**.

### Resume embeddings
* `profile_embedding_text(profile)` covers target roles, seniority, verified years, explicit and
  inferred skills, role titles and descriptions, and project summaries. **No name, contact
  details, employers or schools** (a test asserts the sample resume's name, email, phone and
  city are absent).
* Embedded with the job index's model and dimensions (`gemini-embedding-001`, 768, L2-normalised)
  as `RETRIEVAL_QUERY`, against jobs stored as `RETRIEVAL_DOCUMENT`.
* `embedding_status` is one of `pending | succeeded | failed | unavailable`, with the error
  stored. Re-extraction clears the stale vector. Retry with `POST /resumes/{id}/embedding`;
  matching also generates a missing embedding on demand and stores it for reuse.

### Matching workflow (`POST /resumes/{id}/match`)
1. Check ownership (`X-Session-ID`), then load and validate the stored profile (409 if extraction
   hasn't succeeded).
2. **Query vector:** the stored resume embedding. If there isn't one, generate it now. If that
   fails, fall back to profile keywords (lexical) with a warning.
3. **Filters:** the caller's `filters` if given. Otherwise profile defaults: `remote_only` when the
   resume *states* a remote preference, and a seniority window of ±1 level. These appear in
   `applied_filters` and `filter_notes`.
4. **The Phase 2 `hybrid_search` with the profile as candidate context**, so the same five-signal
   ranking applies and there is no second ranking implementation. Inferred skills count at 0.5,
   related skills at partial credit.
5. **Evidence mapping:** every matched or partial job skill is linked to the resume quote that
   supports it, with its evidence type and contexts.
6. **Narrative:** Gemini gets the computed scores and skill lists *as facts*, with instructions not
   to recompute them. Its output is filtered: a "why relevant" sentence that credits a skill the
   candidate lacks is dropped, preparation topics the resume already covers are dropped, and
   invented job ids are ignored. With no key, or on failure, a deterministic narrative is built
   from the same data. `explanation_source` says which was used, and failures add a warning.
   **Scores and order are fixed before any LLM call** (a test compares runs with and without it).
7. A snapshot is stored in `resume_matches`, so `GET /resumes/{id}/matches` costs nothing to repeat.

### Skill gap (`GET /resumes/{id}/jobs/{job_id}/skill-gap`, deterministic)
* Existing required and preferred skills, each with `strength`: professional / non_professional
  (projects, coursework, skills list only) / inferred.
* Missing required and preferred skills, each with status missing or partial (plus the related
  skill), priority and reason. Priority: required + no related skill = **high**;
  required + related = **medium** ("strengthen"); preferred = **low**.
* **Learning sequence:** ordered by priority. A missing skill's prerequisites
  (`PREREQUISITES`, e.g. Kubernetes ← Docker, Linux) are scheduled first. **Skills the resume
  already demonstrates are never recommended.** That includes prerequisites covered by a strongly
  related skill: MySQL experience means SQL isn't suggested.

### Example: real API output (dev database, no Gemini key → rule-based extraction, keyword retrieval)
`data/sample_resumes/backend_engineer.txt` (a fictional candidate):

```json
{
  "years_experience": 4.0, "years_experience_basis": "explicitly_stated",
  "years_experience_evidence": "4 years of professional experience", "seniority_level": "mid",
  "frameworks": [
    {"name": "fastapi", "normalized_name": "fastapi", "confidence": 0.6, "evidence_type": "explicitly_stated",
     "evidence": "- Built and maintain REST APIs in Python with FastAPI serving 2M requests/day.",
     "contexts": ["professional", "skills_section"]},
    {"normalized_name": "flask", "contexts": ["internship", "skills_section"], "...": "..."}
  ],
  "databases": [{"normalized_name": "postgresql", "...": "..."}, {"normalized_name": "sqlite", "contexts": ["personal_project", "skills_section"], "...": "..."}]
}
```

Top 5 from `POST /resumes/{id}/match` (profile filter applied: seniority junior/mid/senior):

| # | Score | Job | Skills | Rel.* | Exp | Notes |
|---|---|---|---|---|---|---|
| 1 | 95.5 | Python Developer @ Arcadia Robotics | 100 | 100 | 100 | 4/4 required + 3 preferred |
| 2 | 92.8 | Python Developer @ Redwood Diagnostics | 100 | 88.9 | 100 | |
| 3 | 92.6 | Senior Python Developer @ Meridian Health Systems | 98.2 | 100 | 70 | 1 yr below 5–9; CI/CD partial via GitHub Actions (0.8) |
| 4 | 90.2 | Python Developer @ Tidewater Analytics | 98.2 | 100 | 100 | posted long ago (recency 14) |
| 5 | 89.6 | Python Developer @ Vantage Point Research | 90.9 | 100 | 100 | missing preferred TypeScript |

\* keyword relevance (no key). With a key the same call uses the resume embedding.

Result #1 includes `resume_evidence` such as `("flask", "- Built internal dashboards with Flask.")`, plus
deterministic `why_relevant` ("You cover 4 of 4 required skills…", "Experience fits: 4 yrs fits the
2-5 yrs range.") and `score_breakdown` lines.

## Career agent

A stateful assistant built on **native Gemini function calling** (`google-genai` 2.8.0,
`client.models.generate_content`). **The tool loop is our own code.** The SDK's automatic function
calling (AFC) is explicitly disabled (`AutomaticFunctionCallingConfig(disable=True)`) on **every**
`generate_content` request: agent chat steps, *and* structured-output calls (extraction, match
explanations, outreach). Left unset, the SDK defaults AFC to enabled. The model can only
*request* a tool; nothing runs until the executor validates it.

```mermaid
flowchart LR
    API[POST /agent/conversations/id/messages] --> SVC[agent_service<br/>lease · persistence]
    SVC --> CONV[conversation_service<br/>history replay + state block]
    CONV --> PG[(PostgreSQL<br/>messages · search_sessions)]
    SVC --> AG[career_agent<br/>explicit tool loop]
    AG <-->|contents + tool declarations<br/>function_call / function_response| GEM[(Gemini<br/>GEMINI_CHAT_MODEL)]
    AG --> EX[tool_executor<br/>registry lookup · Pydantic validation<br/>savepoint · loop guard]
    EX --> T1[search_jobs] --> RET[retrieval_service.hybrid_search]
    EX --> T2[get_skill_gap] --> GAP[skill_gap_service]
    EX --> T3[draft_outreach] --> OUT[outreach_service<br/>grounding check]
    T1 & T2 & T3 --> CTX[ToolContext<br/>resume ownership · job allow-list]
```

### Execution flow (one user message)
1. **Validate:** session ownership of the conversation (404 otherwise), message size, and any
   `resume_id` to bind (it must belong to the session).
2. **Take the turn lease.** An atomic `UPDATE conversations SET locked_until = now()+…` is a
   compare-and-set, so a second concurrent message gets **409** `turn_in_progress`. It's a lease,
   not a held lock, so no transaction stays open across LLM calls, and a crashed request's lease expires.
3. Persist the user message, then load history (see the context strategy below) and build the
   system instruction: role prompt + **CONVERSATION STATE** JSON from the database.
4. **Loop** (≤ `AGENT_MAX_ITERATIONS`, default 5):
   1. `chat(system, contents, tools)` → the model's `Content`, persisted **verbatim** (thought signatures included).
   2. No function calls → that text is the answer.
   3. Otherwise execute each call (≤ `AGENT_MAX_CALLS_PER_STEP` per step; extra calls get an error
      response), build one `Content(role="user")` of `function_response` parts **paired by call
      `id`**, persist it, append both, and repeat.
5. **Budget spent:** one final call with `FunctionCallingConfigMode.NONE` makes the model answer
   from the evidence it has (`stopped_reason: "iteration_limit"`).
6. **Gemini failure** (after 3 attempts with backoff in `llm_service`): a model-role notice is
   stored so the history stays replayable, and the reply is `stopped_reason: "model_error"` with
   the tool activity done so far. **Nothing is retried silently, and no tool is reported that
   didn't run.**
7. Release the lease, log the turn metrics, and return the `AgentReply`.

### Tools
Declarations are **generated from the Pydantic argument models** (`gemini_schema()` drops titles and
collapses `Optional`), so what the model sees and what the executor enforces can't drift.
Arguments use `extra="forbid"`: an invented parameter is an error, not silently ignored.

| Tool | Arguments | Backed by | Returns |
|---|---|---|---|
| `search_jobs` | `query?`, `resume_id?`, `location?`, `remote_only`, `min_salary?`, `experience_years?` (excludes jobs needing > years+1), `employment_type[]?`, `technologies[]?`, `seniority[]?`, `company_size[]?`, `limit` 1–10 | `hybrid_search` (Phase 2 ranking, unchanged); ranks against the conversation's resume by default | positions, job ids, title/company/location, `match_score`, per-signal scores, matched/missing/partial skills, top explanation lines. **No descriptions** (long untrusted text) |
| `get_skill_gap` | `job_id`, `resume_id?` | `skill_gap` (Phase 3) | coverage %, existing/missing/partial required and preferred skills, priorities, learning sequence with prerequisites |
| `draft_outreach` | `job_id`, `resume_id?`, `recipient_name?`, `recipient_role?`, `tone` professional\|friendly\|concise, `message_type` linkedin\|email | `outreach_service` | editable draft, `grounded_on`, `missing_information`, `removed_claims`, `source` llm\|template, `status: "draft_not_sent"` |

Example call → response (from the database-backed demo below):
```json
{"name": "get_skill_gap", "args": {"job_id": 211}}
{"result": {"job_id": 211, "job_title": "Python Developer", "required_coverage_pct": 100.0,
            "missing_required": [], "missing_preferred": [{"skill": "typescript", "priority": "low", "...": "..."}],
            "learning_sequence": [{"order": 1, "skill": "javascript", "kind": "prerequisite"},
                                  {"order": 2, "skill": "typescript", "kind": "learn"}]}}
```

**Executor gate**, applied to every call:
1. The name must be in the closed registry (no reflection, no dynamic import) → else `unknown_tool`.
2. Pydantic validation → else `invalid_arguments` with field-level messages.
3. An identical successful call earlier in the turn → cached result plus a note (loop guard).
4. The handler runs in a **SAVEPOINT**:
   * `ToolError` → a safe message plus `error_type`;
   * any other exception → rollback, a server-side log, and a generic message (no stack traces or
     internal details reach the model or the user; a test asserts a secret in the exception text never leaks).

Errors go back to the model as function responses, so it can recover by asking the user or
searching first.

**Grounded outreach.** The model writes; `grounding_problems()` checks the result
deterministically:
* A first-person sentence may name **only skills the resume demonstrates exactly**. A related
  skill (Docker for Kubernetes) earns ranking credit but never justifies "I have Kubernetes experience".
* **Every number must appear as a whole token** in the resume, the job or the verified profile years.

A failing draft gets one revision pass with the problems listed. If it still fails, the offending
sentences are removed and reported in `removed_claims`. Without a key, a template built from the
same facts is returned (`source: "template"`); it only calls a skill "project" experience when it
wasn't used in a paid role.

### Conversation persistence and memory
Existing tables, extended by migration `0004` (additive): `conversations.title`,
`conversations.locked_until`, `messages.turn`, `messages.meta`.

| Row | `content` | `tool_calls` | `model_parts` |
|---|---|---|---|
| user | text | — | `[Content(user, text)]` |
| assistant | visible text | `[{id, name, args}]` when tools were requested | the model's `Content` **exactly as returned** |
| tool | — | executed-call records (args, ok, error, summary, latency, result) | `[Content(user, function_responses)]` as sent |

**Replay is lossless:** history = the `model_parts` concatenated in `seq` order. A test disposes
the connection pool (as a restart would) and verifies the replay, including **thought-signature
bytes** and the call-id ↔ response-id pairing.

**Context-window strategy** (deterministic, no summarisation, no vector memory):
* The last `AGENT_HISTORY_TURNS` (default 8) user turns are replayed in full. Older turns are
  dropped **as whole turns**, so a function call is never separated from its response.
* Every turn, the system instruction carries a **CONVERSATION STATE** block from the database:
  bound resume (id, status, verified years, explicit skills) and the **latest search's ordered
  results** (position → job id, title, company), plus `earlier_turns_not_shown`. "The second one"
  resolves even after the turn that produced it has been truncated away (tested).
* Tool payloads are compact by construction (≤ 10 jobs, no descriptions).

**Reference grounding is enforced in code.** A tool may act only on job ids that this
conversation's searches returned (`search_sessions`) or that the user typed ("job 42", "#42").
Any other id, even one that exists in the database, is rejected as `unknown_job_reference`,
so the model can't use a guessed id.

### Security and session isolation
* Every route is scoped to `X-Session-ID`. Another session's conversation or resume returns **404**
  (indistinguishable from missing) on read, list, message, delete and `/agent/chat`.
* **Ownership is checked in tool code, not the prompt.** `ToolContext.resolve_resume` filters by
  session. A model that "smuggles" another session's `resume_id` into a tool call gets
  `not_found`, and none of that resume's data enters the context (tested).
* **Untrusted data:**
  * Resume text is sanitised at extraction, and only grounded profile fields reach the agent.
  * Job descriptions are never returned by `search_jobs`. In outreach they pass through
    `strip_injection` before reaching the model.
  * The system prompt labels the state block and tool results as data.
  * Tests plant injections in a resume and in a job description, and assert neither reaches the model.
* Tool arguments are bound SQL parameters (an SQL-injection-shaped `location` is just a string,
  and tables stay intact; tested).
* The agent never sends anything: outreach is draft-only, and the model is told it can't contact anyone.
* **Logs** contain conversation id, a SHA-256 tag of the session (never the token), model,
  iterations, tool names/latency/ok, tokens and latency. They contain **no message text, resume
  content, emails or phone numbers** (verified by scanning a demo run's logs).

### Example: database-backed conversation (scripted model, real tools)
There's no API key yet, so this run used a **scripted stand-in for Gemini's decisions**. Every tool
executed for real against the dev database (220 jobs) and the uploaded sample resume, and the
script resolved "the second one" only from the state block the agent provides:

```
USER: Find remote Python backend jobs for me
  [tool] iter 1 search_jobs({"query": "python backend APIs", "remote_only": true, "limit": 5}) ok
         -> 5 job(s); top: #217 Python Developer @ Tidewater Analytics (90.21)
USER: What am I missing for the second one?
  [tool] iter 1 get_skill_gap({"job_id": 211}) ok -> required coverage 100.0%, 0 missing required
USER: Draft a LinkedIn message for that role
  [tool] iter 1 draft_outreach({"job_id": 211, "tone": "friendly", "message_type": "linkedin"}) ok
         -> linkedin draft (template, draft_not_sent)
USER: Compare my gaps for the first and fourth jobs
  [tool] iter 1 get_skill_gap({"job_id": 217}) ok      <- two function calls in one model step
  [tool] iter 1 get_skill_gap({"job_id": 208}) ok
stored rows: 16 (seq 1..16, turns 1..4: user → assistant(call) → tool → assistant)
```

## API

Interactive docs at `/docs` (Swagger UI) while the server runs. The OpenAPI document
(`/openapi.json`, OpenAPI 3.1) is accurate enough for typed clients:
* every response is typed;
* every frontend route documents its real error codes;
* `X-Session-ID` is marked **required** exactly where the server requires it, and optional on `/jobs/search`.

It was checked with `npx openapi-typescript@7 openapi.json -o api.d.ts`.

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | DB + pgvector check; 503 if the DB is down |
| POST | `/jobs/ingest` | Batch upsert (≤500), `X-Admin-Token` |
| GET | `/jobs`, `/jobs/{id}` | Listing / detail |
| POST | `/jobs/search` | Hybrid search. Body: `query`, `filters{…}`, `candidate{skills, years_experience, expected_salary}`, `resume_id`, `weights{…}`, `sort` (`relevance`/`date`/`salary`), `page`, `page_size` (≤50) |
| POST | `/resumes/upload` | multipart `file` (.pdf/.txt). 201 with statuses; 4xx `{"detail": {"code", "message"}}` |
| GET | `/resumes` | This session's resumes |
| GET | `/resumes/{id}` | Metadata, statuses, warnings, token usage (`?include_text=true` for the text) |
| GET | `/resumes/{id}/profile` | Validated `CandidateProfile` + extraction method and warnings (409 if not extracted) |
| POST | `/resumes/{id}/extract` | Retry extraction (then embedding) |
| POST | `/resumes/{id}/embedding` | Retry the embedding |
| POST | `/resumes/{id}/match` | Top-N (default 5) explained matches. Body: `limit`, `filters`, `apply_profile_filters`, `explain` |
| GET | `/resumes/{id}/matches` | Latest stored match snapshot |
| GET | `/resumes/{id}/jobs/{job_id}/skill-gap` | Deterministic gap report and learning sequence |
| POST | `/resumes/{id}/jobs/{job_id}/match` | **Score one job** for the resume (body `{explain: false}`). See [Single-job match](#single-job-match) |
| POST | `/resumes/{id}/jobs/{job_id}/outreach` | **Draft outreach** for one job (body `{tone, message_type, recipient_name?, recipient_role?}`). See [Outreach drafts](#outreach-drafts-endpoint) |
| DELETE | `/resumes/{id}` | Hard delete: text, profile, embedding, snapshots (204) |

| POST | `/agent/conversations` | Create (optional `resume_id`, `title`) → 201 |
| GET | `/agent/conversations` | This session's conversations (newest first, message counts) |
| GET | `/agent/conversations/{id}` | Conversation + ordered messages (user/assistant text, tool records; never raw model payloads). Returns **only the latest 200 messages**; use `/messages` for older ones |
| GET | `/agent/conversations/{id}/messages` | Paginated access to the full history: `limit` (1–500, default 100), `before_seq` (messages with a lower `seq`) |
| DELETE | `/agent/conversations/{id}` | Cascades messages and searches → 204 |
| POST | `/agent/conversations/{id}/messages` | `{message, resume_id?}` → `AgentReply`; 409 if a reply is in progress; 503 `llm_unavailable` without a key |
| POST | `/agent/chat` | `{message, conversation_id?, resume_id?}`: continues or starts a conversation. A new conversation is created only after resume ownership and model availability are checked, and is removed again if the turn then fails (409, internal error), so failed requests leave no empty conversations |

`AgentReply` = `conversation_id`, `message_id`, `assistant_message`, `tool_calls[]`
(name, args, ok, error, summary, latency_ms, iteration), `referenced_jobs[]`, `tool_results[]`,
`iterations`, `stopped_reason` (`final_answer` \| `iteration_limit` \| `model_error`), `model`,
`usage` (tokens), `latency_ms`. Hidden reasoning is never returned: thought parts are dropped,
and only observable tool activity is shown.

All `/resumes/*` and `/agent/*` routes require `X-Session-ID`.

### Single-job match
`POST /resumes/{resume_id}/jobs/{job_id}/match` → `SingleJobMatchResponse`
`{resume_id, generated_at, query_basis, explanation_source, result: MatchResult, warnings, usage}`.
* **Same methodology as search**, because it is the same code. `score_job()` uses the identical
  similarity SQL (`1 - (embedding <=> :resume_vector)`), the same candidate context and the same
  `rank_job`. Tests assert field-for-field equality with `POST /jobs/search {resume_id}` for the
  same job: score, all five components, and matched, missing and partial skills.
* **`explain=false` (default) is fully deterministic and makes no LLM call.** `explain=true` makes
  one LLM call for the narrative (why relevant, concerns, preparation topics). Scores are computed
  before that call and never change. If the call fails, or no model is configured, the response
  falls back to rule-based explanations and says so in `warnings`.
* **Missing data is reported honestly:**
  * With no resume embedding (`query_basis: "none"`), the semantic signal is *unavailable*: it is
    dropped and the weights are renormalised, as search does in filter-only mode, plus a warning.
    The keyword fallback isn't used, because its score is relative to a result set and means
    nothing for a single job.
  * A job without an embedding gets semantic status *unknown* (neutral prior), as in search.
  * A missing resume embedding is generated on demand when an embedding service is configured.
* **Errors:** 401, 404 (resume of another session, or unknown job), 409 (profile not extracted), 422.

### Outreach drafts endpoint
`POST /resumes/{resume_id}/jobs/{job_id}/outreach` → `OutreachDraftOut`
`{job_id, job_title, company, message_type, tone, subject, body, char_count, grounded_on, missing_information, removed_claims, revision_used, source, status, usage}`.
* It calls the same `outreach_service.draft_outreach` as the agent's `draft_outreach` tool, so the
  same fact-checking applies: unsupported first-person skill claims and numbers are removed and
  listed in `removed_claims`.
* `status` is always `"draft_not_sent"`. Nothing is sent and nothing is stored: there is no draft
  persistence in this milestone, so edits live in the client.
* With no AI model configured, `source: "template"` is a draft built from the same facts.
* **Errors:** 503 `llm_unavailable` (transient AI failure), 502 `llm_error` (unusable AI result),
  401, 404, 409, 422 (bad `tone`/`message_type` or unknown fields). AI error messages are generic
  and never relay upstream details.

### Error responses
| Status | Body (schema) | When |
|---|---|---|
| 401 / 404 / 409 / 413 / 415 / 502 / 503 | `ErrorResponse` = `{"detail": "text"}` or `{"detail": {"code", "message"}}` | auth header, ownership/not found, prerequisites, upload size/type, AI failures |
| 422 | `HTTPValidationError` = `{"detail": [{"loc", "msg", "type"}]}`; for uploads also `ErrorResponse` with a document code (`ocr_required`, `pdf_corrupted`, …) | invalid request / rejected document |
| 500 | `InternalErrorResponse` = `{"detail": "internal server error", "request_id"}` | unhandled error; `request_id` equals the `X-Request-ID` header |

**CORS:** allowed origins come from `CORS_ORIGINS`. Methods are `GET`/`POST`/`DELETE`, and request
headers are `Content-Type`/`X-Session-ID`/`X-Admin-Token`. `X-Request-ID` is **exposed** to browser
JavaScript. The CORS middleware is the outermost layer, so CORS headers are present on every
response, including 500s. Before this, a 500 had no CORS headers and its body was unreadable
cross-origin.

```bash
# example (needs GEMINI_API_KEY)
SID=demo-0123456789abcdef
CID=$(curl -s -X POST localhost:8000/agent/conversations -H "X-Session-ID: $SID" \
      -H 'Content-Type: application/json' -d '{"resume_id": "<resume uuid>"}' | jq -r .id)
curl -s -X POST localhost:8000/agent/conversations/$CID/messages -H "X-Session-ID: $SID" \
     -H 'Content-Type: application/json' -d '{"message": "Find remote Python backend jobs"}'
```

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
python -m venv .venv
.venv/Scripts/pip install -r requirements-dev.txt   # Windows path; bin/ on Unix
.venv/Scripts/alembic upgrade head
.venv/Scripts/python -m scripts.seed  # 220 synthetic jobs; rerun after adding a key to backfill embeddings
.venv/Scripts/uvicorn app.main:app --reload
```

Full `docker compose up --build` (backend + frontend) arrives in Phase 7.

## Run everything with Docker

```bash
cp .env.example .env              # set POSTGRES_PASSWORD; GEMINI_API_KEY is optional
docker compose up --build -d --wait
docker compose exec backend python -m scripts.seed   # once: loads the 220 demo jobs
```

Open <http://localhost:8080>. API docs: <http://localhost:8000/docs>.

* **db** (PostgreSQL + pgvector) → **backend** (updates the database, then serves the API) →
  **frontend** (Nginx). Each starts only when the one before it is healthy.
* Nginx serves the pages and forwards `/api/...` to the backend, so the browser sees one address.
* Ports are open to this computer only. Both app containers run without root.
* With a `GEMINI_API_KEY`, the seed step also creates job embeddings, which uses Gemini quota.
* `docker compose down` stops everything and keeps the data. Adding `-v` **deletes the data**.
* The database password is set when the database is first created; changing it in `.env` later is not enough.

## Deployment

`render.yaml` describes a Render setup: database, API (Docker) and static frontend. **It has not been
deployed or tested on Render.** Check Render's current plans and prices first.

1. Push the repository to GitHub. Make sure `.env` is not in it.
2. In Render choose **New → Blueprint** and pick the repository.
3. Enter `GEMINI_API_KEY` (or leave it empty), and for now guess the two addresses:
   `CORS_ORIGINS` = the frontend's address, `VITE_API_BASE_URL` = the API's address.
   Use `https://` and no slash at the end.
4. When Render shows the real addresses, correct those two values. Then **rebuild the frontend**:
   its API address is fixed when it is built.
5. Open a shell on the API service and run `python -m scripts.seed` once.
6. Check `https://<api>/health`: `status` must be `ok` and `jobs` must be 220.

Before real users:
* **Keep one API instance.** Migrations run at start, and AI pacing is counted per process.
* **There is no login and no rate limit.** Anyone who can reach the site can use your Gemini quota, so
  set a spending limit at Google or put access control in front.
* **Set up database backups.**

## Gemini quotas, retries and timeouts

All Gemini calls (`llm_service`, `embedding_service`) go through **one** retry policy,
`services/gemini_retry.py`. The SDK's own retries are off (`HttpOptions.retry_options=None`),
so requests are never multiplied by two stacked retry loops.

| Situation | Behaviour |
|---|---|
| 429, 500, 502, 503 | Retried up to `LLM_MAX_ATTEMPTS` (3) / `EMBEDDING_MAX_ATTEMPTS` (4) |
| Server says how long to wait (`google.rpc.RetryInfo.retryDelay` in the error body, or a `Retry-After` header) | That delay is used |
| Server delay > `GEMINI_MAX_RETRY_WAIT_S` (60 s) | **Fail fast** with `retry_after` set, instead of blocking a request for minutes |
| No server delay | Backoff 1, 2, 4, 8 s, plus 0–25 % jitter |
| 504 DEADLINE_EXCEEDED | Retried at most `GEMINI_MAX_504_RETRIES` (1) time. The deadline is our own timeout (the SDK sends `LLM_TIMEOUT_S` as `X-Server-Timeout`), so repeating the same call usually times out again. The default timeout is **120 s** (it was 60 s, which produced 504s on structured extraction) |
| Network timeout or connection error | Transient, so retried with backoff |
| Other 4xx (bad key, unknown model, invalid request), unexpected exceptions | **Permanent**: no retry, `transient=False` |

Every failure surfaces as `LLMError` / `EmbeddingError` (both are `GeminiError`) with `code`,
`transient` and `retry_after`. The app reports the cause wherever it absorbs failures:
* `resumes.extraction_meta.error_code` / `error_transient`;
* `AgentReply.model_error = {"code", "transient"}`;
* tool `error_kind = "model_unavailable"` (transient) vs `"model_error"`.

**A configured model that fails is still reported as failed.** There is never a silent
rule-based fallback.

**Embedding pacing.** `EMBEDDING_MAX_TEXTS_PER_MINUTE` (default **90**, `0` disables) is a
client-side sliding-window limiter, applied before every attempt. Batches are capped at that
budget.
> The 90/min default is an **assumption based on observed behaviour**, not a documented Gemini
> limit. On the free tier this project hit `429 embed_content_free_tier_requests` after two
> batches of 50, which suggests each text in a batched `embed_content` call counts as one request
> against a 100/min quota. Quotas differ by project and tier (AI Studio shows yours). Set the value
> to your real quota minus some headroom. The limiter is per process.

**Partial progress is kept.** If batch *k* fails, `EmbeddingError.completed` carries the vectors
from batches 1…*k*-1, and ingestion stores them. Only the failed and unprocessed jobs stay pending,
and re-running ingestion embeds **only** those: unchanged jobs that already have vectors are
skipped. `python -m scripts.seed` stops calling the API after the first embedding failure,
stores the remaining jobs with embeddings pending, and tells you to re-run it later.

## Frontend

`frontend/` contains a React 19 + TypeScript (strict) + Vite 8 app, styled with Tailwind CSS v4.
It talks **only** to the FastAPI backend: no API keys or secrets exist in the browser, and only
`VITE_*` variables are bundled.

**Phase 5B.1 (foundation) contains:** the API client, generated API types, session handling,
TanStack Query setup, live backend status, and a minimal routed shell. Product screens (resume
upload, job discovery, matching, assistant) arrive in later phases. The dashboard (below) shows
only live backend data, never sample data.

```
frontend/src/
  api/         client.ts (the single HTTP client), errors.ts (ApiError), config.ts (VITE_API_BASE_URL),
               health.ts, types.ts (aliases onto generated types), generated/schema.d.ts (do not edit)
  session/     sessionId.ts (generation/validation), sessionStore.ts (localStorage), SessionProvider.tsx,
               queryKeys.ts (session/public key conventions), useSessionMutation.ts
  app/         queryClient.ts, router.tsx, AppProviders.tsx
  components/  ui/ (Button, Input+Field, Badge, Card, Dialog, Tooltip, Skeleton, EmptyState, ErrorState,
               Spinner, cx), layout/ (PageContainer, PageHeader, PageStack)
  features/    health/, session/, resumes/ (queries, overview, status badges), matches/ (queries,
               overview, match item), profile/ (profile view helpers, overview), dashboard/ (section
               card, profile gate, quick actions)
  lib/         format.ts (pure date/period formatting)
  layouts/     AppShell.tsx, navigation.ts
               also jobs/ (search, cards, facts), skillGap/, outreach/, assistant/
  pages/       DashboardPage; lazy-loaded: ProfilePage, JobsPage, JobDetailPage, AssistantPage; NotFoundPage, RouteErrorPage
  test/        MSW server, setup, render helpers
```

**Key decisions:**
* **One HTTP client** (`api/client.ts`):
  * Base URL from `VITE_API_BASE_URL` (validated with Zod). `X-Session-ID` is attached unless a
    call opts out (only public `/health` does).
  * JSON bodies set `Content-Type`. `FormData` bodies don't, so the browser writes the multipart
    boundary.
  * Every attempt has an `AbortController` timeout (15 s default, 30 s search, 300 s for resume
    processing, AI matching and agent turns), and caller `AbortSignal`s are honoured.
  * Errors are normalised from the backend's documented shapes into one `ApiError`
    (`kind`, `status`, `code`, `message`, `fieldErrors`, `requestId` from `X-Request-ID`).
* **Retries in exactly one place:** the client retries **GET only**, on network errors, timeouts
  or 5xx, up to 2 retries (400 ms / 1.2 s). POST and DELETE are never retried (an upload or agent
  message isn't idempotent). TanStack Query's own retries are off for queries and mutations.
* **Types come from the backend's OpenAPI**, never hand-written: `types.ts` only aliases
  `components["schemas"][...]`.
* **Health:** the backend returns the same `HealthResponse` body with HTTP 200 *or* 503
  (database down). The UI distinguishes:
  * backend unreachable;
  * backend reachable but database unavailable;
  * pgvector missing;
  * AI not configured (`llm_configured: false`), shown as a configuration state, **not** an outage.

  It also shows the last successful check time. No LLM call is made to check the key.
* **Server state** lives in TanStack Query (staleTime 30 s, health refreshed every 30 s).
  Session-scoped query keys are built with `sessionQueryKey(sessionId, …)` (`["session", id, …]`),
  and the query function sends exactly that id (`sessionIdOf(queryKey)`). Public data uses
  `publicQueryKey(…)`.
* **Session-safe writes:** session-scoped mutations use `useSessionMutation`. It captures the
  session id when `mutate` is called and sends it explicitly. If the user has switched session by
  the time the response arrives, `onSuccess`/`onError`/`onSettled` are skipped (no cache writes or
  invalidations) and the result is not rendered. Invalidate with the *captured* id, never with
  `ALL_SESSION_QUERIES`. The request itself still completes on the server.
* **The page area remounts on every session switch** (`<Outlet key={sessionId} />`), so no
  component state (form input, selections, results) carries over into another session.

### Dashboard (Phase 5B.3 Stage 1)
Every number and label on the dashboard comes from the backend. There is no demo data.
* **Data flow:** `GET /resumes` (newest first) → the most recent resume → only if its extraction
  succeeded: `GET /resumes/{id}/profile` and `GET /resumes/{id}/matches`. Requests whose answer is
  already known (a 409 for a profile that wasn't extracted) are never sent.
* **Sections:**
  * resume overview: count, most recent file, extraction and embedding status;
  * job matches: score 0–100 as returned, rounded; matching and missing required skills;
  * skills and experience: only what was extracted;
  * quick actions;
  * system status: the shared health query, so one `/health` request serves the header and the page.
* **No automatic AI work:** `GET /matches` returns the last saved run, and a 404 there means "no run
  yet". A new run starts only from the **Find matches** button. It sends `explain: false`, so the
  backend ranks with its deterministic scoring and makes no Gemini chat call.
* **States:** every section has loading skeletons, an empty state, and an error state with retry.
  401 is explained in user terms. Each section has its own error boundary, so one failure doesn't
  blank the page.
* **Honest navigation:** quick actions link only to things that exist. Job discovery is listed as
  upcoming, not as a button.

### Resume upload (Phase 5B.3 Stage 2)
* **The backend processes a resume inside the upload request.** `POST /resumes/upload` validates
  the file, stores the extracted text, extracts the profile (Gemini, or rule-based without a key)
  and creates the embedding, then returns the record with final statuses. The frontend therefore
  **never** calls `/extract` or `/embedding` after an upload: that would repeat the AI work.
  "Extracting" isn't a stored state; it's only the time the request is in flight.
* **Client-side pre-checks** mirror the backend (`.pdf`/`.txt` by extension, not empty, ≤ 5 MB by
  default). The server stays the authority and its messages (415/413/422 with `{code, message}`) are
  shown as-is.
* **No fake progress.** `fetch` can't report upload progress, and the real wait is server-side
  processing that doesn't report progress either, so the UI shows one indeterminate state.
* **The original file is not stored.** Only the extracted text (at most 60,000 characters), the
  profile and the embedding are kept.
* **Retries are deliberate and separate.**
  * **Retry extraction** (`POST /resumes/{id}/extract`, which also re-embeds) is offered only when
    extraction failed or was interrupted.
  * **Retry embedding** (`POST /resumes/{id}/embedding`) is offered only when the profile exists
    but the embedding failed or was interrupted.
  * Nothing is offered for `unavailable`, which means no API key, so retrying can't help.
  * A retry that returns 200 but still reports failure is shown as a failure.
* **Session safety:**
  * Uploads use `useSessionMutation`, so the session is captured at submit time and a late
    result from a previous session is dropped.
  * The page is remounted on a switch, so page-local state such as the selected file is reset.
  * The upload state lives in the page, so closing the dialog never loses an upload in progress.

### Candidate profile (Phase 5B.3 Stage 3)
`/profile` shows everything `GET /resumes/{id}/profile` returns for the most recent resume, and
nothing else.
* **Stated vs inferred skills.** The backend only keeps a skill as `explicitly_stated` if it is
  literally named in the resume, and only keeps an evidence quote if it appears there verbatim.
  The page marks each skill (visually and in screen-reader text) and puts the verbatim quote behind
  a "Show evidence" disclosure, not a tooltip, so it also works on touch devices.
  * `confidence` is shown only as a caveated detail: it's the extraction's own, uncalibrated
    number, and ranking uses fixed weights (stated 1.0, inferred 0.5) instead.
  * `primary_stack` and `soft_skills` are plain strings in the schema, so they carry no evidence.
* **Missing is not zero.** `years_experience: null` shows "Not determined from the resume"; a
  real `0` shows "0 years". Empty lists say so, and preferences appear only when the resume states
  them.
* **Professional roles and internships stay separate**, as the backend extracted them.
* **States:**
  * no resume → a link to the dashboard upload;
  * extraction pending or failed → the processing status with **Retry extraction** (the profile
    isn't requested, since the backend would answer 409);
  * 404 and 409 → plain-language errors with a retry that also refreshes the resume list.
* **Code splitting:** the profile page is a separate ~15 kB chunk (`React.lazy` with a skeleton
  fallback, kept in its own module so it doesn't pull the page back in). The dashboard stays eager
  because it's the landing page.

### Multiple resumes (Phase 5B.3 Stage 4)
* **Active resume:**
  * The dashboard and `/profile` show one *active* resume. The newest is active by default; another
    can be selected from the dashboard's resume list, or from the picker on `/profile`. The profile,
    matches and retry actions all follow it.
  * The selection is only a preference, always resolved against the current session's
    `GET /resumes` list. An id the list doesn't contain (deleted, or another session's) falls back
    to the newest, so the app never requests a resume id the list didn't return.
  * It's kept in memory above the routes, stamped with its session, and reset on every session
    switch. It isn't put in the URL, where a stale `?resume=` would outlive a session switch.
  * A new upload becomes the active resume.
* **Deletion:**
  * `DELETE /resumes/{id}` is a hard delete: stored text, profile, embedding and saved matches go
    (FK CASCADE); assistant conversations stay, unlinked (FK SET NULL). The confirmation dialog says
    exactly that.
  * While the request runs the dialog can't be dismissed and the button can't be pressed again.
  * On success, in the session it started in, the resume's cached profile and matches are removed,
    the selection forgets it and the list refreshes, so the active resume falls back to the newest
    remaining one, or the empty state. A 404 is treated as "already deleted".
* **Vendor chunks:** `build.rolldownOptions.output.codeSplitting.groups` puts React and the router,
  TanStack Query, and Radix/Lucide in separate chunks. Vite 8 bundles with Rolldown, where Rollup's
  `manualChunks` and the `rollupOptions` name are deprecated aliases. Largest chunk: `react`,
  313 kB (99 kB gzipped); no chunk-size warning.

### Jobs, match, skill gap and outreach (Phases 5C and 5D)
* **`/jobs`** uses `POST /jobs/search` for everything, also when there is no text and no filter.
  * It searches on submit only. A typed search costs one AI embedding request per new page, so pages
    are cached for five minutes.
  * A match score is shown only when a resume with an extracted profile is used. Without one, the
    search is public and sends no session key.
  * The page shows the search mode, all backend warnings, and whether the candidate limit was hit.
  * The search is kept in memory while you visit a job, and cleared when the session changes.
* **`/jobs/:jobId`** shows the job, the match, the skill gap and an outreach draft.
  * Scores come from rules. The page scores by itself (`explain: false`) only if the resume already
    has an embedding, because the backend would otherwise create one with Gemini.
  * A signal that is `unknown` shows the neutral points it added; `unavailable` shows "Not counted".
    Neither shows a score of 0.
  * The AI explanation needs a click. It replaces the text only, never the numbers.
  * Outreach drafts need a click, can be edited and copied, and are never sent or stored. Removed
    claims and missing details are listed.

### Career assistant (Phase 5E)
* **`/assistant`** shows the session's conversations (a drawer on small screens) and the open chat.
* **History is the single source.** The backend saves every tool call with its result, so tool
  activity, job links and drafts are built from saved messages and survive a reload. Tool records
  are free-form JSON, so they are checked with Zod first.
* **First message:** `POST /agent/chat` creates the conversation only if the message can be handled.
  Later messages use `POST /agent/conversations/{id}/messages`.
* **Older messages** (`before_seq`) are joined by number. A page that would leave a hole is dropped.
* **Nothing is sent twice by itself,** and the typed text is kept on 409, 503, lost connections and
  `model_error`. Without a server AI key, chats can still be read and deleted.
* **The open chat lives above the pages,** so a user can look at a job while a reply is written. It
  is tied to its session: a switch clears it, and late replies are ignored.
* AI text is shown as plain text, never as HTML.

### Design system
Tokens live in `src/index.css` (Tailwind v4 `@theme`), so each becomes a utility class
(`bg-brand-600`, `rounded-card`, `shadow-raised`, `max-w-page`, …):
* **Colour:** an `ink` neutral scale, `brand` (iris) for primary actions, active navigation and
  focus, `ai` (teal) reserved for AI-related content, and `success`/`warning`/`danger` for status
  only. Components use semantic tokens (`canvas`, `surface`, `line`, `fg`, `fg-muted`,
  `fg-subtle`, `ring`) where one exists, so a dark theme would only need to redefine those. Text
  and background pairs used by the components meet WCAG AA (4.5:1; checked when the tokens were
  defined).
* **Type:** the system UI font stack (no web-font download or layout shift), a 15 px body with
  paired line heights, and tabular figures for numbers.
* **Shape and depth:** `control`/`card`/`overlay` radii, `card`/`raised`/`overlay` ink-tinted shadows.
* **States:** one global `:focus-visible` ring; disabled controls are dimmed and inert; loading
  buttons keep their label, show a spinner and set `aria-busy`. `prefers-reduced-motion` turns
  animations off.
* **Components** (`src/components/ui`) are small wrappers on the existing stack: Radix Dialog
  (modal and left drawer) and Radix Tooltip (hover *and* keyboard focus; never the only place
  information lives). `ErrorState` shows the API message and request reference, and renders
  nothing for a deliberate cancellation. No class-merging library is used: variant maps are written
  to be conflict-free, and `cx()` just joins classes.
* **AppShell:** a skip link to `<main>`, a sticky header, desktop navigation from `md` up, and a
  focus-trapped navigation drawer below it (it closes on navigation, Escape, overlay click, or when
  the viewport grows to desktop). `NAV_ITEMS` lists only routes that exist.

### Session key and its limits
* On first visit the browser generates **32 random bytes with `crypto.getRandomValues`**, encoded
  as 43-character unpadded base64url. That matches the backend's `^[A-Za-z0-9_-]{16,64}$`, which
  a test checks.
* The key is stored in `localStorage` (`career-agent.session.v1`), so a refresh keeps access to your
  resumes and conversations. It's sent only in the `X-Session-ID` header, never in URLs, and never
  logged.
* The **Session** dialog shows the key masked. It can copy it (to continue in another browser),
  import a key (validated), or start a new session (with confirmation).
* **Every session change clears the TanStack Query cache**, so data from one session can't appear
  under another.
* **This is not authentication.** The key is a bearer secret: anyone who has it (for example via
  XSS, a shared browser or a copied key) can read that session's data. There is no password, no
  account and no recovery if the key is lost. If storage is blocked, the key lasts only for the
  tab. Sessions aren't synchronised across tabs that switch keys independently.

### Setup and commands
Prerequisites: **Node ≥ 22.12** (developed on Node 24.11 / npm 11.6), and the backend running on
`http://localhost:8000` (see [Local setup](#local-setup)).

```bash
cd frontend
npm install
cp .env.example .env.local        # optional; default VITE_API_BASE_URL=http://localhost:8000
npm run dev                       # http://localhost:5173 (the origin the backend's CORS allows)
npm run typecheck                 # tsc -b, strict
npm test                          # Vitest + React Testing Library + MSW (no network)
npm run build                     # typecheck + production build into frontend/dist
npm run preview                   # serves the build on :5173
npm run gen:api                   # regenerate src/api/generated/schema.d.ts (backend must be running)
```

* **Environment:** `VITE_API_BASE_URL` (default `http://localhost:8000`). The frontend's origin must
  be listed in the backend's `CORS_ORIGINS` (`http://localhost:5173` by default). `.env`,
  `.env.local` and `.env.*.local` are git-ignored.
* **API types:** `npm run gen:api` runs `openapi-typescript` against
  `http://localhost:8000/openapi.json`. Regenerate after any backend API change and commit the
  result. For another URL run `npx openapi-typescript <url>/openapi.json -o src/api/generated/schema.d.ts`.
  The generated file is never edited by hand.
* **TypeScript is pinned to 5.9** because `openapi-typescript` 7 requires `typescript ^5.x`.

### Frontend tests
* MSW intercepts all HTTP in tests. Unhandled requests **fail** the test
  (`onUnhandledFrame: "error"`), so nothing reaches a real network.
* Fixtures are typed against the generated schema.
* The API client tests run in Vitest's `node` environment: the client is DOM-free, and jsdom's
  `FormData` isn't compatible with Node's `fetch`. Component tests run in jsdom.
* jsdom computes no layout and applies no CSS, so responsive tests check behaviour (drawer
  open/close, closing at the `md` breakpoint via a stubbed `matchMedia`, labelled landmarks), not
  pixel layout.

## Testing

```bash
cd backend
# Deterministic suite: real Postgres + pgvector, no Gemini, no network. Live tests are deselected.
.venv/Scripts/python -m pytest

# Live Gemini checks (needs GEMINI_API_KEY in ../.env). -rs prints every skip reason.
.venv/Scripts/python -m pytest -m live -rs -s

# One live check at a time
.venv/Scripts/python -m pytest -m live -rs -s tests/test_live_gemini.py::test_live_embedding_smoke
.venv/Scripts/python -m pytest -m live -rs -s tests/test_live_gemini.py::test_live_resume_extraction

# Force fresh job embeddings instead of the cache (~220 embedding texts, paced: ~3 min at 90/min)
LIVE_REFRESH_EMBEDDINGS=1 .venv/Scripts/python -m pytest -m live -rs -s          # bash
$env:LIVE_REFRESH_EMBEDDINGS="1"; .venv/Scripts/python -m pytest -m live -rs -s  # PowerShell
```

**Live checks are independent of each other:**

| Test | Gemini usage | Verifies |
|---|---|---|
| `test_live_embedding_smoke` | 4 embedding texts | 768 dims, unit norm, the relevant document is closest |
| `test_live_semantic_relevance` | job index + 8 query embeddings | Precision@5 against `data/eval/semantic_queries.json` |
| `test_live_resume_extraction` | 3 extraction calls (shared per session) | schema, grounding invariants, no invented experience for the new grad, no contact details |
| `test_live_match_explanations` | job index + 1 resume embedding + 1 call | real explanations; scores unchanged by the LLM |
| `test_live_multi_turn_agent` | ~10 chat calls, **no embedding calls** | function calling, "the second one" resolution, outreach on the same job. Uses the 220 real job rows with embeddings left pending/NULL and the embedding service unconfigured for its client, so `search_jobs` runs in keyword/filter (lexical) mode. Semantic retrieval isn't exercised here; the report's `limitations` field says so |

**Real-embedding cache (live tests only).** The 220 synthetic *job* vectors are genuine Gemini
outputs, cached in `backend/.cache/live_embeddings/job_embeddings.json` (gitignored):
* **Key:** `model|dimensions|sha256(exact embedded text)`.
* **Writes are atomic** (temp file + `os.replace`).
* **Every vector is validated on load** (length, finite values, unit norm), and invalid entries
  are dropped. A corrupted file is renamed `*.corrupt-<ts>` and rebuilt.
* **Only job texts are cached.** The cache refuses anything not in the job-embedding format, so
  resume embeddings, queries and personal data are never stored.
* Each report states `job_embedding_source: {from_cache, from_gemini, refresh_requested}`. Query
  and resume embeddings are always fresh API calls.
* Every live test starts from an empty database (asserted) and re-ingests from the cache, so no
  database state is shared between tests.
* **Session-wide prefetch gate** (`JOB_INDEX_GATE` in `tests/live_support.py`): the first
  *transient* failure of the 220-job prefetch (429/503/504/timeout) is remembered for the rest of
  the pytest session. Later tests needing the job index skip immediately with the **original**
  reason, without re-running the prefetch or spending quota again. Permanent errors are never
  remembered; they fail every time. Live checks that don't need the job index (embedding smoke,
  resume extraction, agent) are unaffected. The gate resets with each new pytest session, and the
  cache keeps every vector that did succeed.

**Reading live results:**
* `PASSED`: real Gemini calls succeeded and the assertions held.
* `SKIPPED  NOT VERIFIED: Gemini <step> quota exceeded (429)` / `temporarily unavailable (503)` /
  `deadline exceeded (504)` / `network timeout`: a **transient external** failure that persisted
  after retries. The feature was **not verified** in that run. Re-run later, or lower
  `EMBEDDING_MAX_TEXTS_PER_MINUTE` if you keep seeing 429s. A skip is never a pass.
* `SKIPPED  GEMINI_API_KEY not configured`: no key.
* `FAILED`: everything else, including an invalid API key (400/401/403), an unknown model (404),
  500/502, malformed or schema-invalid output, and application bugs. These are never turned into skips.

* Tests recreate a `career_test` database from the Alembic migrations each run.
* **The deterministic suite cannot reach Gemini.** An autouse fixture
  (`_no_gemini_outside_live_tests` in `tests/conftest.py`) blanks `gemini_api_key` and resets the
  cached Gemini clients for every test **not** marked `live`, even when `../.env` holds a real key.
  `monkeypatch` restores everything afterwards. Tests that need a configured-looking client use a
  dummy key and never make a call.
* Test doubles are injected through FastAPI dependency overrides and never wired into the app:
  * a deterministic feature-hashing embedder;
  * a scripted `FakeLLM`, which can return a fixed profile, "obey" a prompt injection, or fail;
  * a stubbed SDK transport for `GeminiLLM`'s retry/repair logic.

  Exact-ordering tests write hand-built vectors to pgvector, and PDFs are generated byte-by-byte
  in `tests/pdf_utils.py` (valid, blank/"scanned", truncated).
* **Live extraction test:** runs Gemini on the three sample resumes. It asserts grounding
  invariants (every explicit skill is named, every quote is verbatim, the new grad has no invented
  experience) and records warnings, tokens and latency in `reports/live_extraction.json`.
  **Not yet verified:** no live run has completed under the current code.
* **Agent tests** use a scripted `FakeLLM.chat()`. Each step can be fixed, a function of what the
  model was shown (so reference resolution is tested on the real history and state block), or an
  exception. They cover:
  * tool selection and follow-up turns;
  * parallel and sequential calls, and empty results;
  * missing resume or job, unshown job ids, invalid arguments, unknown tools;
  * the iteration limit and loop guard, tool crashes, model errors, and the concurrency lease;
  * persistence and replay after a pool reset;
  * whole-turn truncation;
  * cross-session access, resume smuggling, SQL-shaped arguments, and resume and job-description injection.
* **Live agent test** (`tests/test_live_agent.py`): a real 4-turn Gemini conversation over job rows
  without embeddings (lexical search, no embedding calls). It asserts that `search_jobs` is called
  and ran in lexical mode, that "the second one" resolves to the second result's id for
  `get_skill_gap`, and that `draft_outreach` targets the same job. Transient model failures are
  classified by `classify_agent_reply` (tested deterministically). Writes `reports/live_agent.json`.
  **Not yet verified.**
* **Live semantic test:** ground truth is in `data/eval/semantic_queries.json`, separate from the
  code. The test writes Precision@5, the similarity distribution (for calibrating
  `SEMANTIC_SIM_FLOOR/CEIL`) and latency to `reports/live_semantic.json`. **Not yet verified,
  so no semantic accuracy is claimed.**

## Known limitations / technical debt

* **Semantic quality is unmeasured** until the live semantic test completes. The calibration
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
* **Gemini extraction and explanations are unverified against the real API.** Prompt quality,
  `response_json_schema` acceptance of the nested schema, and real token costs need the live tests.
* **No OCR.** Scanned PDFs are rejected with `ocr_required`.
* **The rule-based fallback is shallow by design.** It finds technologies only, not roles, dates
  or education, so without a key "years of experience" is known only when the resume states it.
  Stated remote preferences aren't parsed either.
* **Grounding is lexical.** It checks that a skill or quote appears in the text. It can't tell
  whether a claimed *level* of expertise is true, and a skill named only in a "not familiar with X"
  sentence would still count as stated.
* **The injection filter is pattern-based.** It catches common phrasings; novel ones rely on the
  other layers (system prompt, schema, grounding).
* **Relation credits are hand-chosen.** The values in `_RELATED` are judgement calls, documented and
  tested but not learned. Docker → Kubernetes (0.25) means Kubernetes shows as *partial* for Docker users.
* **Uploads are processed synchronously** (extraction plus embedding inside the request, typically
  several seconds with Gemini). A job queue would be needed for heavy traffic. **No rate limiting
  yet** (planned with the security pass).
* **pypdf runs in-process** with size and page caps but no wall-clock timeout; a hostile PDF could
  still consume CPU.
* **Location preferences are not a ranking signal.** Only a stated remote preference becomes a filter.
* **Conversations keep their text after resume deletion.** Only the link is removed (FK `SET NULL`).
  Stored tool results (skill gaps, drafts) can contain resume-derived facts; deleting the conversation
  removes them. Scrubbing them automatically on resume deletion is still to do.
* **The agent is unverified against real Gemini.** Whether `gemini-3.8-flash` accepts the generated
  declarations, how reliably it resolves references, and real token costs need `pytest -m live`.
* **The agent requires an API key** (503 without one); there is no non-LLM chat mode.
* **Sync turns.** A reply runs inside the request (several model and tool round trips) on a
  threadpool worker. There's no streaming, and no job queue for heavy load.
* **The job allow-list is strict.** The model may only act on ids from this conversation's searches,
  or ids the user typed. A UI that wants "ask about this job" must include the id in the message
  (`#42`), or run a search first.
* **The context strategy is truncation plus a state block,** not summarisation. Facts from very old
  turns (other than the latest search and the bound resume) are forgotten after
  `AGENT_HISTORY_TURNS` turns.
* **Outreach grounding is lexical.** It catches unsupported skill claims and numbers, but not every
  possible embellishment (e.g. adjectives like "expert"). The template draft prints canonical
  lowercase skill names.
* **Embedding pacing is per process.** Several workers or processes sharing one Gemini project
  each pace independently, so the combined rate can exceed the quota. A shared limiter (e.g. in
  Postgres or Redis) would be needed for multi-worker deployments.
* **The 90 texts/min default is an observed free-tier assumption,** not a documented limit; set
  `EMBEDDING_MAX_TEXTS_PER_MINUTE` from your project's real quota.
* **The real-embedding cache is a test utility only.** The application always embeds through the API.
* **`X-Session-ID` is not authentication.**

## Project checklist

- [x] **Phase 0** — environment inspection, docs verification, architecture plan
- [x] **Phase 1** — FastAPI, Postgres + pgvector, models and migrations, 220-job seed, idempotent ingestion, health check
- [x] **Phase 2** — vector search, SQL filters, lexical fallback, explainable ranking, `/jobs/search`, `/resumes/{id}/match` interface, 93 tests, benchmark
  - [ ] Live Gemini semantic test (implemented; not yet verified against live Gemini)
- [x] **Phase 3** — upload + PDF/TXT validation, Gemini structured extraction with grounding, rule-based fallback, skill relations, resume embeddings, explained matching, skill gaps, resume CRUD, 184 tests
  - [ ] Live Gemini extraction/explanation test (implemented; not yet verified against live Gemini)
- [x] **Phase 4** — stateful career agent: native Gemini function calling, explicit tool loop, 3 tools over existing services, PostgreSQL history replay with thought signatures, state block, job allow-list, turn lease, 219 tests
  - [ ] Live Gemini agent test (implemented; not yet verified against live Gemini)
- [x] **Gemini resilience** — shared retry policy (server retry delay, cap, 504 budget, transient vs permanent), embedding pacing, partial-batch persistence, independent live checks, real-embedding cache for live tests, explicit NOT VERIFIED skips, session-wide prefetch gate, embedding-free agent live test, AFC disabled on all requests, non-live Gemini guard, no empty conversations from failed `/agent/chat`; 295 deterministic tests
- [x] **Phase 5A.1 API readiness** — standalone outreach endpoint, single-job match endpoint (search-consistent), typed OpenAPI with documented errors and accurate session header, CORS exposes X-Request-ID (also on 500s); 316 deterministic tests
- [x] **Phase 5B.1 Frontend foundation** — Vite + React 19 + strict TS + Tailwind v4, generated OpenAPI types, single API client (session header, timeouts, GET-only retries, typed errors), session store/provider with cache clearing, TanStack Query, live health status, app shell; 43 frontend tests
- [x] **Phase 5B.2 Session safety + design system** — explicit per-request session ids, session-safe mutations, page remount on switch; design tokens, UI components, responsive AppShell; 83 frontend tests
- [x] **Phase 5B.3 Stage 1 Dashboard** — live resume overview, saved matches with an explicit AI-free match run, extracted skills and experience, shared health status
- [x] **Phase 5B.3 Stage 2 Resume upload** — drag-and-drop/browse upload with pre-validation, real processing statuses, separate deliberate extraction/embedding retries, session-safe
- [x] **Phase 5B.3 Stage 3 Candidate profile** — lazy `/profile` route with stated/inferred skills and verbatim evidence, roles vs internships, projects, education, certifications, stated preferences, honest missing values
- [x] **Phase 5B.3 Stage 4 Multiple resumes** — session-scoped active-resume selection across dashboard and profile, confirmed hard delete with fallback, vendor chunk splitting (no >500 kB chunk); 165 frontend tests
- [x] **Phase 5C and 5D Jobs** — search, match breakdown, opt-in AI explanation, skill gap, editable outreach drafts; 198 frontend tests
- [x] **Phase 5E Career assistant** — conversations, tool activity, job links, inline drafts; 232 frontend tests
- [ ] **Phase 6** — offline keyword-search benchmark (P@5, R@5, NDCG@5, latency); 325 backend and 235 frontend tests (implemented, awaiting review)
  - [ ] Live Gemini semantic evaluation (not run)
- [ ] **Phase 7** — Docker Compose full stack (tested locally), Render blueprint (not deployed; awaiting review)
