"""Application settings loaded from environment variables (and an optional .env file).

All tunables -- model identifiers, ranking weights, limits -- live here so they can be
changed per environment without code edits.
"""

from functools import lru_cache
from pathlib import Path
from typing import Annotated

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

_REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(_REPO_ROOT / ".env", ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    environment: str = "development"
    log_level: str = "INFO"

    database_url: str = "postgresql+psycopg://career:change-me@localhost:5433/career"
    test_database_url: str = "postgresql+psycopg://career:change-me@localhost:5433/career_test"
    db_statement_timeout_ms: int = 15_000

    gemini_api_key: str | None = None
    gemini_chat_model: str = "gemini-3.8-flash"
    gemini_embedding_model: str = "gemini-embedding-001"
    embedding_dim: int = 768
    embedding_batch_size: int = 50
    llm_timeout_s: float = 60.0

    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:5173"]
    )
    max_upload_bytes: int = 5 * 1024 * 1024
    ingest_max_batch: int = 500
    # Required header X-Admin-Token for write endpoints like POST /jobs/ingest.
    # Unset in development = open; unset in production = endpoint disabled.
    admin_token: str | None = None

    # --- Ranking (see services/ranking_service.py) ---
    # Relative weights; normalised at use, so they need not sum to 1.
    rank_weight_skills: float = 0.40
    rank_weight_semantic: float = 0.30
    rank_weight_experience: float = 0.15
    rank_weight_recency: float = 0.10
    rank_weight_salary: float = 0.05
    # Score given to a signal when the JOB lacks the data (e.g. no posted salary).
    rank_unknown_prior: float = 50.0
    recency_half_life_days: float = 21.0
    # Cosine similarity -> 0..100 linear calibration. Defaults are the neutral [0, 1] map;
    # recalibrate per embedding model from the live test's similarity distribution.
    semantic_sim_floor: float = 0.0
    semantic_sim_ceil: float = 1.0

    # --- Retrieval ---
    # Max jobs fetched from SQL (after filters) and ranked in Python per search. Also sets
    # hnsw.ef_search. Measured (scripts/bench_retrieval.py, 20k jobs): at 200 the planner
    # sometimes switched from HNSW (~3 ms) to an exact scan (~110 ms); 100 stayed on HNSW.
    search_candidate_pool: int = 100

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _split_csv(cls, v: object) -> object:
        if isinstance(v, str) and not v.strip().startswith("["):
            return [o.strip() for o in v.split(",") if o.strip()]
        return v

    @field_validator("gemini_api_key", "admin_token", mode="before")
    @classmethod
    def _empty_is_none(cls, v: object) -> object:
        return None if isinstance(v, str) and not v.strip() else v


@lru_cache
def get_settings() -> Settings:
    return Settings()
