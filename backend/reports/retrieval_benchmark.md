# Retrieval benchmark (offline, no AI calls)

Run on 2026-12-02T08:14:48+00:00 over 220 seeded synthetic jobs and 8 queries. Machine: Windows AMD64, Python 3.14.2, PostgreSQL 17.12 (Debian 17.12-1.pgdg12+1).

**Mode: keyword (lexical) search.** Semantic (Gemini) search was not measured.

| Ranking | Precision@5 | Recall@5 (best possible) | NDCG@5 | p50 | p95 |
|---|---|---|---|---|---|
| App default (all five signals) | 1.000 | 0.146 (0.146) | 1.000 | 14.4 ms | 20.9 ms |
| Keyword relevance only | 1.000 | 0.146 (0.146) | 1.000 | 14.1 ms | 20.8 ms |
| Baseline: newest jobs, query ignored | 0.225 | 0.028 (0.146) | 0.234 | 8.4 ms | 10.9 ms |

Picking jobs at random would give Precision@5 of about 0.182.

## App default (all five signals), per query

| Query | Relevant jobs | P@5 | NDCG@5 |
|---|---|---|---|
| training and deploying deep learning models with PyTorch, monitoring model drift | 40 | 1.00 | 1.00 |
| infrastructure as code, Kubernetes clusters, CI/CD pipelines and on-call reliability | 40 | 1.00 | 1.00 |
| building accessible user interfaces in React and TypeScript from Figma designs | 40 | 1.00 | 1.00 |
| batch and streaming data pipelines feeding the analytics warehouse with Airflow and Spark | 20 | 1.00 | 1.00 |
| retrieval-augmented generation over documents with LLM evaluation and tool-calling agents | 20 | 1.00 | 1.00 |
| Spring Boot microservices processing high transaction volumes with JPA and Kafka | 60 | 1.00 | 1.00 |
| designing multi-account cloud landing zones, VPC networking and disaster recovery | 40 | 1.00 | 1.00 |
| automating internal workflows with typed Python, Django and pytest | 60 | 1.00 | 1.00 |

## Keyword relevance only, per query

| Query | Relevant jobs | P@5 | NDCG@5 |
|---|---|---|---|
| training and deploying deep learning models with PyTorch, monitoring model drift | 40 | 1.00 | 1.00 |
| infrastructure as code, Kubernetes clusters, CI/CD pipelines and on-call reliability | 40 | 1.00 | 1.00 |
| building accessible user interfaces in React and TypeScript from Figma designs | 40 | 1.00 | 1.00 |
| batch and streaming data pipelines feeding the analytics warehouse with Airflow and Spark | 20 | 1.00 | 1.00 |
| retrieval-augmented generation over documents with LLM evaluation and tool-calling agents | 20 | 1.00 | 1.00 |
| Spring Boot microservices processing high transaction volumes with JPA and Kafka | 60 | 1.00 | 1.00 |
| designing multi-account cloud landing zones, VPC networking and disaster recovery | 40 | 1.00 | 1.00 |
| automating internal workflows with typed Python, Django and pytest | 60 | 1.00 | 1.00 |

## Baseline: newest jobs, query ignored, per query

| Query | Relevant jobs | P@5 | NDCG@5 |
|---|---|---|---|
| training and deploying deep learning models with PyTorch, monitoring model drift | 40 | 0.20 | 0.21 |
| infrastructure as code, Kubernetes clusters, CI/CD pipelines and on-call reliability | 40 | 0.20 | 0.17 |
| building accessible user interfaces in React and TypeScript from Figma designs | 40 | 0.40 | 0.47 |
| batch and streaming data pipelines feeding the analytics warehouse with Airflow and Spark | 20 | 0.00 | 0.00 |
| retrieval-augmented generation over documents with LLM evaluation and tool-calling agents | 20 | 0.20 | 0.21 |
| Spring Boot microservices processing high transaction volumes with JPA and Kafka | 60 | 0.20 | 0.15 |
| designing multi-account cloud landing zones, VPC networking and disaster recovery | 40 | 0.20 | 0.17 |
| automating internal workflows with typed Python, Django and pytest | 60 | 0.40 | 0.49 |

## Limits

* Only 8 queries, all over synthetic, templated jobs: do not generalise to real listings.
* Relevance is decided by job title, a rough stand-in for human judgement.
* The test is easy: the queries reuse many words of the templated job texts, so keyword search finds them. A perfect score here does not show how well the app handles different wording.
* Recall@5 is limited by k=5, because most queries have far more than 5 relevant jobs.
* Latency covers the search function and database for one caller, not HTTP or concurrent load.
