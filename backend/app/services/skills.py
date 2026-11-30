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
