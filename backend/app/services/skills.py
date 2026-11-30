"""Skill-name canonicalisation.

Problem: resumes and job posts spell the same technology many ways ("Postgres", "PostgreSQL",
"postgres db"; "K8s"/"Kubernetes"; "JS"/"JavaScript"). Exact string matching would make skill
overlap -- the heaviest ranking signal -- noisy. Every skill entering the system (job ingestion,
resume extraction, search filters, agent tool args) passes through ``canonical_skill`` so all
comparisons happen in one vocabulary.

Deliberately a small explicit alias table rather than fuzzy matching or embeddings: it is
deterministic, testable, and never silently merges distinct skills (Java vs JavaScript).
"""

import re

_ALIASES: dict[str, str] = {
    "js": "javascript",
    "ecmascript": "javascript",
    "ts": "typescript",
    "py": "python",
    "python3": "python",
    "golang": "go",
    "c sharp": "c#",
    "csharp": "c#",
    "cpp": "c++",
    "node": "node.js",
    "nodejs": "node.js",
    "node js": "node.js",
    "react.js": "react",
    "reactnative": "react native",
    "react-native": "react native",
    "postgres db": "postgresql",
    "postgresql db": "postgresql",
    "gitlab ci/cd": "gitlab ci",
    "k8": "kubernetes",
    "reactjs": "react",
    "vue.js": "vue",
    "vuejs": "vue",
    "next": "next.js",
    "nextjs": "next.js",
    "angularjs": "angular",
    "postgres": "postgresql",
    "postgre": "postgresql",
    "psql": "postgresql",
    "mongo": "mongodb",
    "ms sql": "sql server",
    "mssql": "sql server",
    "k8s": "kubernetes",
    "amazon web services": "aws",
    "google cloud": "gcp",
    "google cloud platform": "gcp",
    "microsoft azure": "azure",
    "gh actions": "github actions",
    "ci/cd": "ci/cd",
    "cicd": "ci/cd",
    "sklearn": "scikit-learn",
    "scikit learn": "scikit-learn",
    "tf": "tensorflow",
    "torch": "pytorch",
    "hugging face": "huggingface",
    "transformers": "huggingface",
    "llm": "llms",
    "large language models": "llms",
    "retrieval augmented generation": "rag",
    "spring": "spring boot",
    "springboot": "spring boot",
    "rest": "rest apis",
    "rest api": "rest apis",
    "restful apis": "rest apis",
    "fast api": "fastapi",
    "apache kafka": "kafka",
    "apache spark": "spark",
    "pyspark": "spark",
    "apache airflow": "airflow",
    "tailwindcss": "tailwind css",
    "tailwind": "tailwind css",
    "gql": "graphql",
    "elastic search": "elasticsearch",
    "terraform cloud": "terraform",
    "ml": "machine learning",
    "dl": "deep learning",
    "nlp": "natural language processing",
}

_WS = re.compile(r"\s+")


def canonical_skill(raw: str) -> str:
    s = _WS.sub(" ", raw.strip().lower())
    s = s.strip(" .,;:")
    return _ALIASES.get(s, s)


def canonical_skills(raw: list[str] | None) -> list[str]:
    """Canonicalise, drop empties, de-duplicate, preserve first-seen order."""
    seen: dict[str, None] = {}
    for item in raw or []:
        if not isinstance(item, str):
            continue
        c = canonical_skill(item)
        if c and len(c) <= 60:
            seen.setdefault(c, None)
    return list(seen)


# Vocabulary used to spot technologies inside free-text queries ("python fastapi backend").
# Canonical names only; aliases are resolved by canonical_skill before lookup.
KNOWN_SKILLS: frozenset[str] = frozenset(_ALIASES.values()) | frozenset({
    "go", "python", "javascript", "typescript", "node.js", "agents", "evaluation",
    "java", "kotlin", "scala", "c++", "rust", "ruby", "php", "swift", "sql", "bash", "powershell",
    "django", "flask", "fastapi", "spring boot", "hibernate", "express", "rails", "grpc", "graphql",
    "react", "angular", "vue", "next.js", "rxjs", "css", "html", "tailwind css", "redux",
    "postgresql", "mysql", "oracle", "redis", "mongodb", "sqlite", "dynamodb", "cassandra",
    "elasticsearch", "snowflake", "bigquery", "databricks", "dbt", "airflow", "spark", "kafka",
    "pandas", "numpy", "pytorch", "tensorflow", "scikit-learn", "huggingface", "mlflow", "ray",
    "llms", "rag", "pgvector", "embeddings", "vector databases", "prompt engineering",
    "function calling", "mlops", "machine learning", "deep learning", "computer vision",
    "natural language processing", "feature stores",
    "docker", "kubernetes", "helm", "terraform", "ansible", "cloudformation", "argocd",
    "aws", "gcp", "azure", "linux", "ci/cd", "github actions", "prometheus", "grafana",
    "microservices", "distributed systems", "data modeling", "rest apis",
    "jest", "playwright", "pytest", "junit", "maven", "gradle", "storybook", "vite", "figma",
    "celery", "stripe",
})

# Single words that name a skill in a skills list but are usually plain English in a
# sentence ("I want to go remote", "the rest of", "travel agents"). Matched on the word as
# written, so "golang" or "rest api" are still detected. Explicit technology filters are
# unaffected.
_AMBIGUOUS_WORDS = frozenset({"go", "rest", "agents", "evaluation", "spring", "next", "node", "ts", "tf"})
_TOKEN = re.compile(r"[a-z0-9+#./-]+")


def detect_skills(text: str) -> list[str]:
    """Greedy longest-match (3..1-grams) of known skills in free text, in order of appearance."""
    tokens = [t.strip(".,") for t in _TOKEN.findall(text.lower())]
    found: dict[str, None] = {}
    i = 0
    while i < len(tokens):
        for n in (3, 2, 1):
            if i + n > len(tokens):
                continue
            phrase = " ".join(tokens[i : i + n])
            canon = canonical_skill(phrase)
            if canon in KNOWN_SKILLS and (n > 1 or phrase not in _AMBIGUOUS_WORDS):
                found.setdefault(canon, None)
                i += n
                break
        else:
            i += 1
    return list(found)


# --------------------------------------------------------------------------- relations
# Equivalence is handled by _ALIASES (Postgres == PostgreSQL). Everything below is RELATED
# but NOT equivalent, so it earns partial credit only, never a full match.
#
# Relations are DIRECTIONAL: _RELATED[(have, need)] = credit in (0, 1).
#   ("postgresql", "sql") = 0.75 -- PostgreSQL work demonstrates most of what "SQL" asks for
#   ("sql", "postgresql") = 0.5  -- generic SQL is only partial evidence of PostgreSQL
# Pairs that are deliberately absent (no credit at all): java/javascript, java/scala,
# c/c++, react/react native in either direction at full credit, aws/azure as equivalents.
def _sym(a: str, b: str, credit: float) -> dict[tuple[str, str], float]:
    return {(a, b): credit, (b, a): credit}


_RELATED: dict[tuple[str, str], float] = {
    # SQL dialects: a specific engine implies SQL; SQL partially implies an engine.
    **{(db, "sql"): 0.75 for db in ("postgresql", "mysql", "sql server", "sqlite", "oracle", "snowflake", "bigquery")},
    **{("sql", db): 0.5 for db in ("postgresql", "mysql", "sql server", "sqlite", "oracle")},
    **_sym("postgresql", "mysql", 0.5),
    **_sym("postgresql", "sql server", 0.4),
    **_sym("mysql", "sql server", 0.4),
    # JS family
    ("typescript", "javascript"): 0.8,
    ("javascript", "typescript"): 0.5,
    ("react", "react native"): 0.4,  # same component model, different platform APIs
    ("react native", "react"): 0.5,
    ("next.js", "react"): 0.8,  # Next.js apps are React apps
    ("react", "next.js"): 0.4,
    **_sym("react", "vue", 0.3),
    **_sym("react", "angular", 0.3),
    **_sym("vue", "angular", 0.3),
    ("node.js", "javascript"): 0.6,
    ("express", "node.js"): 0.7,
    # Python web frameworks transfer partially to each other
    **_sym("django", "flask", 0.4),
    **_sym("django", "fastapi", 0.4),
    **_sym("flask", "fastapi", 0.5),
    # JVM
    **_sym("java", "kotlin", 0.4),
    ("spring boot", "java"): 0.7,
    # ML
    **_sym("pytorch", "tensorflow", 0.5),
    **{(fw, "machine learning"): 0.6 for fw in ("pytorch", "tensorflow", "scikit-learn")},
    **{(fw, "deep learning"): 0.6 for fw in ("pytorch", "tensorflow")},
    ("rag", "llms"): 0.7,
    ("llms", "rag"): 0.3,
    ("pgvector", "vector databases"): 0.7,
    ("embeddings", "vector databases"): 0.4,
    # Data
    ("databricks", "spark"): 0.7,
    ("spark", "databricks"): 0.5,
    **_sym("snowflake", "bigquery", 0.5),
    # Infra
    ("kubernetes", "docker"): 0.6,
    ("docker", "kubernetes"): 0.25,
    ("helm", "kubernetes"): 0.7,
    **_sym("terraform", "cloudformation", 0.5),
    **_sym("aws", "gcp", 0.3),
    **_sym("aws", "azure", 0.3),
    **_sym("gcp", "azure", 0.3),
    **{(ci, "ci/cd"): 0.8 for ci in ("github actions", "gitlab ci", "jenkins", "argocd", "circleci")},
    **_sym("prometheus", "grafana", 0.4),
    # API styles
    **{(fw, "rest apis"): 0.6 for fw in ("fastapi", "django", "flask", "spring boot", "express")},
}

# Skills worth learning before a missing skill (used to order learning plans).
PREREQUISITES: dict[str, tuple[str, ...]] = {
    "kubernetes": ("docker", "linux"),
    "helm": ("kubernetes",),
    "argocd": ("kubernetes",),
    "typescript": ("javascript",),
    "react": ("javascript",),
    "react native": ("react",),
    "next.js": ("react",),
    "vue": ("javascript",),
    "angular": ("typescript",),
    "node.js": ("javascript",),
    "express": ("node.js",),
    "spring boot": ("java",),
    "hibernate": ("java", "sql"),
    "django": ("python",),
    "flask": ("python",),
    "fastapi": ("python",),
    "pandas": ("python",),
    "pytorch": ("python",),
    "tensorflow": ("python",),
    "scikit-learn": ("python",),
    "airflow": ("python",),
    "postgresql": ("sql",),
    "mysql": ("sql",),
    "dbt": ("sql",),
    "snowflake": ("sql",),
    "bigquery": ("sql",),
    "spark": ("python",),
    "rag": ("llms", "embeddings"),
    "pgvector": ("postgresql", "embeddings"),
    "terraform": ("aws",),
    "mlops": ("machine learning", "docker"),
}


def related_credit(have: str, need: str) -> float:
    """Partial credit for having `have` when `need` is required (0 if unrelated)."""
    return _RELATED.get((have, need), 0.0)


def best_match(candidate: dict[str, float], need: str) -> tuple[str, float, str | None]:
    """How well a candidate's skills (canonical -> confidence) cover one job skill.

    Returns (kind, credit, via): kind is "exact" | "partial" | "none"; credit is in [0, 1]
    and already multiplied by the candidate's confidence; via names the related skill used.
    An exact match always wins over a related one.
    """
    if need in candidate:
        return "exact", candidate[need], None
    best, via = 0.0, None
    for have, conf in sorted(candidate.items()):  # sorted: ties resolve deterministically
        c = related_credit(have, need) * conf
        if c > best:
            best, via = c, have
    return ("partial", best, via) if best > 0 else ("none", 0.0, None)


# Category used when a skill must be filed without an LLM (rule-based extraction).
SKILL_CATEGORY: dict[str, str] = {
    **{s: "programming_languages" for s in (
        "python", "java", "javascript", "typescript", "go", "c++", "c#", "rust", "ruby", "php",
        "kotlin", "scala", "swift", "sql", "bash", "powershell")},
    **{s: "frameworks" for s in (
        "django", "flask", "fastapi", "spring boot", "hibernate", "express", "rails", "react",
        "react native", "angular", "vue", "next.js", "node.js", "pytorch", "tensorflow",
        "scikit-learn", "pandas", "numpy", "huggingface", "tailwind css", "redux", "rxjs", "spark")},
    **{s: "databases" for s in (
        "postgresql", "mysql", "oracle", "redis", "mongodb", "sqlite", "dynamodb", "cassandra",
        "elasticsearch", "snowflake", "bigquery", "sql server", "pgvector")},
    **{s: "cloud_platforms" for s in ("aws", "gcp", "azure")},
    **{s: "developer_tools" for s in (
        "docker", "kubernetes", "helm", "terraform", "ansible", "cloudformation", "argocd", "git",
        "github actions", "gitlab ci", "jenkins", "linux", "prometheus", "grafana", "airflow",
        "dbt", "databricks", "mlflow", "jest", "playwright", "pytest", "junit", "maven", "gradle",
        "storybook", "vite", "figma", "celery", "kafka")},
}

KNOWN_SKILLS = KNOWN_SKILLS | frozenset(SKILL_CATEGORY) | frozenset({"circleci", "jenkins", "gitlab ci", "git"})


def surface_forms(canonical: str) -> list[str]:
    """Every spelling that canonicalises to `canonical` (used to find a skill in raw text)."""
    forms = {canonical} | {alias for alias, target in _ALIASES.items() if target == canonical}
    return sorted(forms, key=len, reverse=True)
