"""Generate the synthetic demo job dataset -> data/seed_jobs.json.

Every record is tagged source="synthetic_demo", is_synthetic=true. Companies are fictional.
These are NOT real vacancies; the UI labels them as demo data.

Deterministic (fixed RNG seed and reference date) so the dataset -- and therefore every
retrieval benchmark built on it -- is reproducible. The JSON output is committed; rerun only
when you intentionally change the dataset (and then re-check benchmark ground truth).

    python scripts/generate_seed_jobs.py
"""

import json
import random
from datetime import date, timedelta
from pathlib import Path

SEED = 20261128
REFERENCE_DATE = date(2026, 11, 28)
OUT = Path(__file__).resolve().parents[1] / "data" / "seed_jobs.json"

# --------------------------------------------------------------------------- companies
# (name, size, industry, hq, one-line mission)
COMPANIES = [
    ("Lumenpath Health", "startup", "Healthcare", "Boston, MA", "builds clinical scheduling software that cuts patient wait times for community clinics"),
    ("Quillstack", "startup", "Developer Tools", "San Francisco, CA", "makes a code-review assistant used by thousands of open-source maintainers"),
    ("Ferrovia Logistics", "mid", "Logistics", "Chicago, IL", "runs route-optimisation software for regional freight carriers"),
    ("Brightwell Bank", "large", "FinTech", "New York, NY", "is a digital-first retail bank serving four million customers"),
    ("Tessellate AI", "startup", "Artificial Intelligence", "San Francisco, CA", "builds document-understanding models for insurance and legal teams"),
    ("Northgrid Energy", "mid", "Energy", "Denver, CO", "forecasts demand and balances load for utility-scale battery storage"),
    ("Paperkite", "startup", "EdTech", "Austin, TX", "helps teachers build adaptive practice sets for K-12 maths"),
    ("Orbital Commerce", "large", "E-commerce", "Seattle, WA", "operates a marketplace platform for 40,000 independent retailers"),
    ("Halcyon Security", "mid", "Cybersecurity", "Washington, DC", "detects account-takeover attacks for consumer apps"),
    ("Cobalt Ridge Games", "mid", "Gaming", "Los Angeles, CA", "develops cross-platform multiplayer titles with live-service backends"),
    ("Verdant Analytics", "startup", "Climate Tech", "Portland, OR", "measures agricultural carbon sequestration with satellite data"),
    ("Meridian Health Systems", "large", "Healthcare", "Minneapolis, MN", "provides electronic health record software to 600 hospitals"),
    ("Kitewire", "startup", "SaaS", "Remote (US)", "builds workflow automation for small accounting firms"),
    ("Atlas Mobility", "mid", "Transportation", "Detroit, MI", "develops fleet telematics and EV-charging management"),
    ("Sparrowhawk Media", "mid", "Media", "New York, NY", "runs a personalised news and podcast recommendation app"),
    ("Granite Peak Insurance", "large", "Insurance", "Hartford, CT", "underwrites commercial insurance with a modernised claims platform"),
    ("Nimbus Forge", "startup", "Cloud Infrastructure", "Remote (US)", "offers managed Postgres and object storage for developers"),
    ("Pellucid Labs", "startup", "Artificial Intelligence", "New York, NY", "builds evaluation tooling for teams shipping LLM features"),
    ("Riverbend Retail", "large", "Retail", "Columbus, OH", "operates 900 stores and a growing online grocery business"),
    ("Helix Bioinformatics", "mid", "Biotech", "San Diego, CA", "analyses genomic sequencing data for drug-discovery partners"),
    ("Cartographer", "startup", "PropTech", "Miami, FL", "helps property managers price and lease apartments"),
    ("Juniper Payments", "mid", "FinTech", "San Francisco, CA", "processes card and bank payments for subscription businesses"),
    ("Stonebridge Systems", "large", "Enterprise Software", "Dallas, TX", "sells ERP software to manufacturers"),
    ("Wavelength Telecom", "large", "Telecommunications", "Atlanta, GA", "operates a nationwide fibre and 5G network"),
    ("Moss & Co Travel", "mid", "Travel", "Chicago, IL", "runs a booking platform for boutique hotels"),
    ("Arcadia Robotics", "startup", "Robotics", "Pittsburgh, PA", "builds autonomous inventory robots for warehouses"),
    ("Clearwater Civic", "mid", "GovTech", "Sacramento, CA", "modernises permit and licensing systems for city governments"),
    ("Fernhill Foods", "mid", "Food Tech", "Remote (US)", "runs a meal-kit subscription with demand-driven supply planning"),
    ("Ionic Data", "startup", "Data Infrastructure", "Seattle, WA", "builds a streaming data warehouse for product analytics"),
    ("Silverline Capital", "large", "Financial Services", "Charlotte, NC", "provides wealth-management and brokerage services"),
    ("Beacon Recruiting Tech", "startup", "HR Tech", "Remote (US)", "builds structured-interview software for hiring teams"),
    ("Polaris Aerospace", "large", "Aerospace", "Huntsville, AL", "builds flight-software and ground systems for satellites"),
    ("Tidewater Analytics", "mid", "Marketing Tech", "Boston, MA", "measures multi-touch marketing attribution for DTC brands"),
    ("Lattice Legal", "startup", "LegalTech", "New York, NY", "automates contract review for in-house legal teams"),
    ("Evergreen Learning", "large", "EdTech", "Remote (US)", "runs an online-degree platform with 300,000 students"),
    ("Cinder Studios", "startup", "Creative Tools", "Los Angeles, CA", "builds browser-based video editing for creators"),
    ("Redwood Diagnostics", "mid", "Healthcare", "Raleigh, NC", "ships ML-assisted radiology triage software"),
    ("Keystone Manufacturing Cloud", "mid", "Industrial IoT", "Milwaukee, WI", "collects and analyses sensor data from factory equipment"),
    ("Hearthstone Home", "startup", "Consumer", "Denver, CO", "builds a smart-home energy-monitoring app"),
    ("Vantage Point Research", "mid", "Market Research", "Philadelphia, PA", "runs large-scale survey and panel analytics"),
]

CITIES = ["New York, NY", "San Francisco, CA", "Seattle, WA", "Austin, TX", "Boston, MA", "Chicago, IL",
          "Denver, CO", "Atlanta, GA", "Los Angeles, CA", "Raleigh, NC"]

# --------------------------------------------------------------------------- roles
# Each role: title stem, list of stacks (required core), preferred pool, responsibilities.
ROLES = {
    "Backend Engineer": {
        "stacks": [
            ["python", "fastapi", "postgresql", "docker", "rest apis"],
            ["python", "django", "postgresql", "redis", "rest apis"],
            ["java", "spring boot", "postgresql", "kafka", "rest apis"],
            ["go", "grpc", "postgresql", "kubernetes"],
            ["node.js", "typescript", "postgresql", "rest apis"],
        ],
        "preferred": ["aws", "kubernetes", "redis", "kafka", "terraform", "graphql", "ci/cd", "observability", "sql"],
        "duties": [
            "design and build REST and event-driven APIs that serve our web and mobile clients",
            "own services end to end, from schema design and migrations to on-call",
            "profile and optimise slow database queries and add the right indexes",
            "build idempotent background jobs for billing, notifications and data syncs",
            "write integration tests that run against real databases in CI",
            "partner with product and frontend engineers to scope features into deliverable milestones",
            "improve service reliability with timeouts, retries and structured logging",
            "review code and help raise the bar on API design across the team",
        ],
    },
    "Frontend Engineer": {
        "stacks": [
            ["react", "typescript", "javascript", "css"],
            ["react", "next.js", "typescript", "tailwind css"],
            ["vue", "typescript", "javascript", "css"],
            ["angular", "typescript", "rxjs", "css"],
        ],
        "preferred": ["graphql", "jest", "playwright", "accessibility", "storybook", "vite", "figma", "web performance"],
        "duties": [
            "build responsive, accessible interfaces from Figma designs",
            "own component libraries and design-system primitives used across products",
            "improve Core Web Vitals and bundle size on high-traffic pages",
            "integrate with REST and GraphQL APIs and handle loading, empty and error states well",
            "write component and end-to-end tests that catch regressions before release",
            "work with designers to turn rough ideas into polished interactions",
            "lead accessibility audits and fix keyboard and screen-reader issues",
        ],
    },
    "Full Stack Engineer": {
        "stacks": [
            ["react", "typescript", "node.js", "postgresql"],
            ["react", "python", "django", "postgresql"],
            ["next.js", "typescript", "postgresql", "graphql"],
            ["vue", "python", "fastapi", "postgresql"],
            ["react", "java", "spring boot", "mysql"],
        ],
        "preferred": ["aws", "docker", "redis", "tailwind css", "ci/cd", "stripe", "playwright"],
        "duties": [
            "ship features across the stack, from database schema to UI polish",
            "build internal tools that our operations team uses every day",
            "design APIs and the React screens that consume them",
            "instrument features with analytics and use data to decide what to build next",
            "own the reliability of the features you ship, including alerts and dashboards",
            "talk directly with customers to understand problems before writing code",
        ],
    },
    "Software Engineer": {
        "stacks": [
            ["python", "sql", "git", "data structures"],
            ["java", "sql", "git", "data structures"],
            ["c++", "linux", "git", "data structures"],
            ["go", "sql", "linux", "git"],
            ["typescript", "node.js", "sql", "git"],
        ],
        "preferred": ["aws", "docker", "distributed systems", "kubernetes", "system design", "testing"],
        "duties": [
            "write well-tested, maintainable code for core product services",
            "participate in design reviews and help evaluate technical trade-offs",
            "debug production issues using logs, metrics and traces",
            "contribute to shared libraries and developer tooling",
            "break ambiguous problems into well-scoped tasks with clear milestones",
            "mentor teammates through code review and pairing",
        ],
    },
    "AI Engineer": {
        "stacks": [
            ["python", "llms", "rag", "vector databases", "fastapi"],
            ["python", "llms", "prompt engineering", "evaluation", "postgresql"],
            ["python", "llms", "agents", "function calling", "docker"],
            ["typescript", "llms", "rag", "node.js"],
        ],
        "preferred": ["pgvector", "embeddings", "huggingface", "pytorch", "aws", "observability", "kubernetes", "mlops"],
        "duties": [
            "build retrieval-augmented generation pipelines over customer documents",
            "design evaluation suites that measure answer quality, groundedness and latency",
            "implement tool-calling agents with explicit guardrails and retries",
            "optimise token usage and latency without regressing quality",
            "own the path from prototype notebook to monitored production service",
            "work with product to decide where LLMs help and where deterministic code is better",
            "build ingestion and chunking pipelines and tune embedding-based retrieval",
        ],
    },
    "Machine Learning Engineer": {
        "stacks": [
            ["python", "pytorch", "machine learning", "sql"],
            ["python", "tensorflow", "machine learning", "spark"],
            ["python", "scikit-learn", "machine learning", "sql", "airflow"],
            ["python", "pytorch", "deep learning", "kubernetes"],
        ],
        "preferred": ["mlops", "aws", "docker", "feature stores", "natural language processing", "computer vision", "ray", "mlflow"],
        "duties": [
            "train, evaluate and deploy models that power recommendations and forecasting",
            "build reproducible training pipelines with tracked experiments",
            "design online and offline metrics and run A/B tests on model changes",
            "own model-serving infrastructure with latency and cost budgets",
            "monitor production models for drift and data-quality issues",
            "collaborate with data engineers on feature pipelines",
        ],
    },
    "Data Engineer": {
        "stacks": [
            ["python", "sql", "airflow", "spark"],
            ["python", "sql", "dbt", "snowflake"],
            ["scala", "spark", "kafka", "sql"],
            ["python", "sql", "bigquery", "airflow"],
        ],
        "preferred": ["aws", "kafka", "terraform", "data modeling", "dbt", "docker", "databricks", "postgresql"],
        "duties": [
            "build batch and streaming pipelines that feed analytics and ML",
            "model data in the warehouse so analysts can trust and reuse it",
            "own data-quality checks, SLAs and lineage for critical tables",
            "optimise expensive queries and warehouse spend",
            "partner with analysts and ML engineers to define source-of-truth datasets",
            "migrate legacy cron scripts onto orchestrated, observable workflows",
        ],
    },
    "DevOps Engineer": {
        "stacks": [
            ["kubernetes", "terraform", "aws", "ci/cd", "linux"],
            ["docker", "ansible", "linux", "ci/cd", "bash"],
            ["kubernetes", "helm", "gcp", "ci/cd"],
            ["terraform", "azure", "ci/cd", "powershell"],
        ],
        "preferred": ["prometheus", "grafana", "python", "go", "argocd", "security", "observability", "github actions"],
        "duties": [
            "run and improve the Kubernetes platform our services deploy to",
            "manage infrastructure as code and keep environments reproducible",
            "build CI/CD pipelines that make deploys fast, safe and boring",
            "own monitoring, alerting and incident-response runbooks",
            "reduce cloud costs through right-sizing and autoscaling",
            "harden infrastructure with least-privilege IAM and secret management",
        ],
    },
    "Cloud Engineer": {
        "stacks": [
            ["aws", "terraform", "linux", "networking"],
            ["azure", "terraform", "networking", "powershell"],
            ["gcp", "terraform", "kubernetes", "networking"],
            ["aws", "cloudformation", "python", "networking"],
        ],
        "preferred": ["kubernetes", "security", "ci/cd", "docker", "observability", "cost optimisation", "go"],
        "duties": [
            "design secure, multi-account cloud landing zones",
            "migrate on-prem workloads to managed cloud services",
            "build reusable infrastructure modules for product teams",
            "own network architecture including VPCs, peering and private endpoints",
            "implement backup, disaster-recovery and compliance controls",
            "advise teams on choosing the right managed services",
        ],
    },
    "Java Developer": {
        "stacks": [
            ["java", "spring boot", "sql", "rest apis"],
            ["java", "spring boot", "kafka", "postgresql"],
            ["java", "hibernate", "oracle", "rest apis"],
            ["java", "microservices", "spring boot", "docker"],
        ],
        "preferred": ["kubernetes", "aws", "junit", "maven", "gradle", "redis", "kotlin", "ci/cd"],
        "duties": [
            "build and maintain Spring Boot microservices that process high transaction volumes",
            "modernise legacy Java services while keeping them running",
            "design database schemas and tune JPA/Hibernate queries",
            "write unit and integration tests with JUnit and Testcontainers",
            "integrate with internal and partner systems through REST and messaging",
            "support production releases and resolve incidents",
        ],
    },
    "Python Developer": {
        "stacks": [
            ["python", "django", "postgresql", "rest apis"],
            ["python", "fastapi", "sql", "docker"],
            ["python", "flask", "postgresql", "rest apis"],
            ["python", "pandas", "sql", "airflow"],
        ],
        "preferred": ["aws", "celery", "redis", "pytest", "docker", "linux", "ci/cd", "typescript"],
        "duties": [
            "build Python services and automation that internal teams rely on",
            "write clean, typed Python with thorough pytest coverage",
            "integrate third-party APIs and handle their failure modes gracefully",
            "maintain and improve data-processing scripts and scheduled jobs",
            "work with stakeholders to automate manual workflows",
            "improve performance of Python code paths and database access",
        ],
    },
}

# level: (title prefix, exp_min, exp_max, base salary multiplier, employment type)
LEVELS = [
    ("Intern", 0, 0, None, "internship"),
    ("Junior", 0, 2, 0.70, "full_time"),
    ("", 2, 5, 1.00, "full_time"),
    ("Senior", 5, 9, 1.35, "full_time"),
    ("Staff", 8, 15, 1.70, "full_time"),
]
LEVEL_WEIGHTS = [0.12, 0.18, 0.33, 0.27, 0.10]

ROLE_BASE_SALARY = {  # mid-level base, USD
    "Backend Engineer": 145_000, "Frontend Engineer": 135_000, "Full Stack Engineer": 140_000,
    "Software Engineer": 140_000, "AI Engineer": 170_000, "Machine Learning Engineer": 165_000,
    "Data Engineer": 145_000, "DevOps Engineer": 140_000, "Cloud Engineer": 140_000,
    "Java Developer": 125_000, "Python Developer": 120_000,
}
SIZE_MULT = {"startup": 0.92, "mid": 1.0, "large": 1.12}

LEVEL_SENTENCES = {
    "Intern": "This is a 12-week paid internship for students; you'll be paired with a mentor and ship a real project by the end of the summer.",
    "Junior": "This is an early-career role: we care more about fundamentals and curiosity than years on a CV, and you'll get structured mentorship.",
    "": "You'll work independently on well-defined projects and increasingly shape how the team builds.",
    "Senior": "You'll lead projects across multiple engineers, make architecture decisions, and mentor others.",
    "Staff": "You'll set technical direction across teams, own our hardest cross-cutting problems, and grow senior engineers.",
}
REMOTE_SENTENCES = {
    "remote": "This role is fully remote within US time zones, with an optional quarterly team offsite.",
    "hybrid": "This is a hybrid role: we're in the office {n} days a week in {city}.",
    "onsite": "This role is on-site in {city}, working closely with the team in person.",
}


# Human-readable spellings for prose only; structured fields keep canonical lowercase names.
DISPLAY = {
    "python": "Python", "java": "Java", "go": "Go", "c++": "C++", "scala": "Scala", "typescript": "TypeScript",
    "javascript": "JavaScript", "node.js": "Node.js", "fastapi": "FastAPI", "django": "Django", "flask": "Flask",
    "spring boot": "Spring Boot", "postgresql": "PostgreSQL", "mysql": "MySQL", "oracle": "Oracle", "redis": "Redis",
    "kafka": "Kafka", "grpc": "gRPC", "rest apis": "REST APIs", "graphql": "GraphQL", "docker": "Docker",
    "kubernetes": "Kubernetes", "terraform": "Terraform", "aws": "AWS", "gcp": "GCP", "azure": "Azure",
    "react": "React", "next.js": "Next.js", "vue": "Vue", "angular": "Angular", "rxjs": "RxJS", "css": "CSS",
    "tailwind css": "Tailwind CSS", "llms": "LLMs", "rag": "RAG", "pytorch": "PyTorch", "tensorflow": "TensorFlow",
    "scikit-learn": "scikit-learn", "sql": "SQL", "spark": "Spark", "airflow": "Airflow", "dbt": "dbt",
    "snowflake": "Snowflake", "bigquery": "BigQuery", "linux": "Linux", "ci/cd": "CI/CD", "ansible": "Ansible",
    "bash": "Bash", "helm": "Helm", "powershell": "PowerShell", "cloudformation": "CloudFormation",
    "hibernate": "Hibernate", "pandas": "pandas", "git": "Git", "pgvector": "pgvector", "mlops": "MLOps",
    "huggingface": "Hugging Face", "mlflow": "MLflow", "ray": "Ray", "jest": "Jest", "playwright": "Playwright",
    "vite": "Vite", "figma": "Figma", "storybook": "Storybook", "junit": "JUnit", "maven": "Maven",
    "gradle": "Gradle", "kotlin": "Kotlin", "celery": "Celery", "pytest": "pytest", "prometheus": "Prometheus",
    "grafana": "Grafana", "argocd": "Argo CD", "github actions": "GitHub Actions", "databricks": "Databricks",
    "stripe": "Stripe",
}


def _pretty(skill: str) -> str:
    return DISPLAY.get(skill, skill)


def _round_k(x: float) -> int:
    return int(round(x / 5000.0) * 5000)


def build() -> list[dict]:
    rng = random.Random(SEED)
    jobs: list[dict] = []
    per_role = 20
    n = 0
    for role, spec in ROLES.items():
        for _ in range(per_role):
            n += 1
            company, size, industry, hq, mission = rng.choice(COMPANIES)
            prefix, emin, emax, mult, emp = rng.choices(LEVELS, LEVEL_WEIGHTS)[0]
            stack = list(rng.choice(spec["stacks"]))
            preferred = rng.sample([p for p in spec["preferred"] if p not in stack], k=min(3, len(spec["preferred"])))
            title = f"{prefix} {role}".strip() if prefix != "Intern" else f"{role} Intern"

            remote = rng.choices(["remote", "hybrid", "onsite"], [0.38, 0.40, 0.22])[0]
            city = hq if not hq.startswith("Remote") else rng.choice(CITIES)
            location = "Remote (US)" if remote == "remote" else city
            if remote != "remote" and hq.startswith("Remote"):
                remote = "remote"
                location = "Remote (US)"

            if emp == "internship":
                hourly = rng.choice([28, 32, 36, 40, 45, 50])
                salary_min = salary_max = None
                pay_sentence = f"Interns are paid ${hourly}/hour."
                if rng.random() < 0.6:  # annualised equivalent for filtering
                    salary_min = salary_max = hourly * 2080
            else:
                base = ROLE_BASE_SALARY[role] * mult * SIZE_MULT[size] * rng.uniform(0.92, 1.08)
                salary_min, salary_max = _round_k(base * 0.9), _round_k(base * 1.15)
                pay_sentence = f"The base salary range is ${salary_min:,}–${salary_max:,}, plus equity and benefits."
                if rng.random() < 0.15:  # realistic: some posts omit pay
                    salary_min = salary_max = None
                    pay_sentence = "Compensation is competitive and discussed early in the process."

            exp_min, exp_max = emin, emax
            if emp != "internship" and rng.random() < 0.08:
                exp_min = exp_max = None  # posts that don't state experience

            duties = rng.sample(spec["duties"], k=4)
            shown = [_pretty(x) for x in stack]
            stack_text = ", ".join(shown[:-1]) + f" and {shown[-1]}" if len(shown) > 1 else shown[0]
            pref_text = ", ".join(_pretty(x) for x in preferred)
            exp_text = (
                "" if exp_min is None else
                ("No professional experience is required. " if exp_max == 0 else f"We're looking for {exp_min}–{exp_max} years of relevant experience. ")
            )
            remote_text = REMOTE_SENTENCES[remote].format(n=rng.choice([2, 3]), city=city)
            description = (
                f"{company} {mission}. We're hiring a {title} to join a small, product-focused team.\n\n"
                f"What you'll do:\n" + "\n".join(f"- {d[0].upper()}{d[1:]}." for d in duties) + "\n\n"
                f"What we're looking for:\n"
                f"- Hands-on experience with {stack_text}.\n"
                f"- {exp_text}Clear written communication and good judgement about trade-offs.\n"
                f"- Nice to have: {pref_text}.\n\n"
                f"{LEVEL_SENTENCES[prefix]} {remote_text} {pay_sentence}"
            )
            posted = REFERENCE_DATE - timedelta(days=int(rng.triangular(0, 75, 8)))

            jobs.append({
                "source": "synthetic_demo",
                "external_id": f"demo-{n:04d}",
                "source_url": None,
                "title": title,
                "company": company,
                "description": description,
                "required_skills": stack,
                "preferred_skills": preferred,
                "experience_min": exp_min,
                "experience_max": exp_max,
                "salary_min": salary_min,
                "salary_max": salary_max,
                "location": location,
                "remote_type": remote,
                "employment_type": emp,
                "company_size": size,
                "industry": industry,
                "date_posted": posted.isoformat(),
                "is_synthetic": True,
            })
    return jobs


if __name__ == "__main__":
    data = build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {len(data)} jobs -> {OUT}")
