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
    # Client-side pacing of embedding TEXTS per minute (0 disables). The default 90 is an
    # ASSUMPTION from observed free-tier behaviour (429 after 100 texts in a minute, quota
    # "embed_content_free_tier_requests"); it is not a documented universal Gemini limit.
    # Set it to your project's actual quota (AI Studio shows it) minus some headroom.
    embedding_max_texts_per_minute: int = 90
    embedding_max_attempts: int = 4
    # Sent to the server as X-Server-Timeout, i.e. it is also the server-side deadline.
    # 60 s produced 504 DEADLINE_EXCEEDED for structured extraction; docs advise a longer one.
    llm_timeout_s: float = 120.0
    llm_max_attempts: int = 3
    gemini_max_retry_wait_s: float = 60.0  # cap on one server-requested retry delay
    gemini_max_504_retries: int = 1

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

    # --- Career agent ---
    agent_max_iterations: int = 5  # model calls that may request tools, per user message
    agent_max_calls_per_step: int = 5  # parallel function calls accepted from one model turn
    agent_history_turns: int = 8  # most recent user turns replayed in full to the model
    agent_turn_lock_seconds: int = 180  # one in-flight reply per conversation (lease)
    agent_max_message_chars: int = 4000

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _split_csv(cls, v: object) -> object:
        if isinstance(v, str) and not v.strip().startswith("["):
            return [o.strip() for o in v.split(",") if o.strip()]
        return v

    @field_validator("database_url", "test_database_url")
    @classmethod
    def _use_psycopg3(cls, v: str) -> str:
        """Hosts (Render, Railway) hand out postgres:// or postgresql:// URLs, which SQLAlchemy
        would open with psycopg2 -- not installed here."""
        for prefix in ("postgres://", "postgresql://"):
            if v.startswith(prefix):
                return "postgresql+psycopg://" + v.removeprefix(prefix)
        return v

    @field_validator("gemini_api_key", "admin_token", mode="before")
    @classmethod
    def _empty_is_none(cls, v: object) -> object:
        return None if isinstance(v, str) and not v.strip() else v


@lru_cache
def get_settings() -> Settings:
    return Settings()
