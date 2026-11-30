import time

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.session import get_db
from app.schemas.common import HealthResponse

router = APIRouter(tags=["health"])


@router.get("/health", response_model=HealthResponse,
            responses={503: {"model": HealthResponse, "description": "Database unreachable (status: degraded)"}})
def health(db: Session = Depends(get_db)) -> JSONResponse:
    """Liveness + readiness: verifies the DB answers and pgvector is installed.
    Returns 503 (not 200) when the DB is unreachable so load balancers stop routing."""
    s = get_settings()
    started = time.perf_counter()
    try:
        vector_ver = db.execute(
            text("SELECT extversion FROM pg_extension WHERE extname = 'vector'")
        ).scalar()
        jobs = db.execute(text("SELECT count(*) FROM jobs")).scalar()
        db_ok, err = True, None
    except Exception as exc:  # report, don't hide
        db_ok, vector_ver, jobs, err = False, None, None, type(exc).__name__
    body = {
        "status": "ok" if db_ok and vector_ver else "degraded",
        "database": {"ok": db_ok, "pgvector": vector_ver, "jobs": jobs, "error": err,
                     "latency_ms": round((time.perf_counter() - started) * 1000, 1)},
        "llm_configured": bool(s.gemini_api_key),
        "chat_model": s.gemini_chat_model,
        "embedding_model": s.gemini_embedding_model,
    }
    return JSONResponse(body, status_code=200 if db_ok else 503)
