"""Engine / session management.

Design choice: synchronous SQLAlchemy + psycopg3. FastAPI runs ``def`` endpoints in a
threadpool, so sync DB access does not block the event loop, and sync code is simpler to
reason about and debug. Our bottleneck is LLM latency, not DB concurrency, so async
SQLAlchemy would add complexity without a measurable win here.
"""

from collections.abc import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings


def build_engine(url: str) -> Engine:
    settings = get_settings()
    engine = create_engine(url, pool_pre_ping=True, pool_size=5, max_overflow=10)

    @event.listens_for(engine, "connect")
    def _set_timeout(dbapi_conn, _record):  # noqa: ANN001
        # Server-side guard so a runaway query can't hold a connection forever.
        with dbapi_conn.cursor() as cur:
            cur.execute(f"SET statement_timeout = {int(settings.db_statement_timeout_ms)}")
        dbapi_conn.commit()

    return engine


engine = build_engine(get_settings().database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    """FastAPI dependency: one session per request; rollback on any exception.

    Services decide when to commit (they own the transaction boundary); this dependency
    guarantees that an exception never leaves a half-finished transaction open.
    """
    db = SessionLocal()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
