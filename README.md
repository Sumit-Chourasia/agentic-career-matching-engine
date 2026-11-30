# Career Agent — Agentic Job Search & Career Matching

An AI career platform: upload a resume, get it parsed into a structured profile, search jobs with
hybrid (semantic + SQL) retrieval, see a transparent match score for every job, and talk to a
stateful agent that can search, analyse skill gaps and draft outreach.

> **Status: Phase 3 of 7 complete.** Backend, database, ingestion, hybrid retrieval, ranking and
> resume intelligence (upload, extraction, matching, skill gaps) are implemented and tested.
> The agent, frontend, evaluation and deployment are still to come — sections for them below are
> marked *planned*.
>
> **Real Gemini calls have not been run yet** (no API key configured in development). Gemini code
> paths are covered by stubbed-transport tests, and live tests are ready (`pytest -m live`).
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
    API -. planned .-> AGENT[Career agent<br/>Gemini function calling]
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

## API

Interactive docs at `/docs` (Swagger UI) while the server runs.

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
| DELETE | `/resumes/{id}` | Hard delete: text, profile, embedding, snapshots (204) |

All `/resumes/*` routes require `X-Session-ID`.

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
.venv/Scripts/python -m pytest            # 184 tests, real Postgres, no network
.venv/Scripts/python -m pytest -m live -s # live Gemini tests (needs GEMINI_API_KEY)
```

* Tests recreate a `career_test` database from the Alembic migrations each run.
* Test doubles are injected through FastAPI dependency overrides and never wired into the app:
  * a deterministic feature-hashing embedder;
  * a scripted `FakeLLM`, which can return a fixed profile, "obey" a prompt injection, or fail;
  * a stubbed SDK transport for `GeminiLLM`'s retry/repair logic.

  Exact-ordering tests write hand-built vectors to pgvector, and PDFs are generated byte-by-byte
  in `tests/pdf_utils.py` (valid, blank/"scanned", truncated).
* **Live extraction test:** runs Gemini on the three sample resumes. It asserts grounding
  invariants (every explicit skill is named, every quote is verbatim, the new grad has no invented
  experience) and records warnings, tokens and latency in `reports/live_extraction.json`.
  **Not yet run.**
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
* **Conversations keep their text after resume deletion.** Only the link is removed; Phase 4 will
  need to scrub any resume quotes stored in messages.
* **`X-Session-ID` is not authentication.**

## Project checklist

- [x] **Phase 0** — environment inspection, docs verification, architecture plan
- [x] **Phase 1** — FastAPI, Postgres + pgvector, models and migrations, 220-job seed, idempotent ingestion, health check
- [x] **Phase 2** — vector search, SQL filters, lexical fallback, explainable ranking, `/jobs/search`, `/resumes/{id}/match` interface, 93 tests, benchmark
  - [ ] Live Gemini semantic test (implemented, waiting on an API key)
- [x] **Phase 3** — upload + PDF/TXT validation, Gemini structured extraction with grounding, rule-based fallback, skill relations, resume embeddings, explained matching, skill gaps, resume CRUD, 184 tests
  - [ ] Live Gemini extraction/explanation test (implemented, waiting on an API key)
- [ ] **Phase 4** — career agent: Gemini function calling, 3 tools, persisted memory
- [ ] **Phase 5** — React + TypeScript + Tailwind frontend
- [ ] **Phase 6** — evaluation suite (P@5, R@5, NDCG@5), latency/token observability
- [ ] **Phase 7** — Docker Compose full stack, Render/Railway deployment
