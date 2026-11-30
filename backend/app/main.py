import logging
import time
import uuid

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.openapi import install_openapi
from app.api.routes import agent, health, jobs, resumes, search
from app.core.config import get_settings
from app.core.logging import configure_logging
from app.models.job import EMBEDDING_DIM
from app.schemas.common import InternalErrorResponse

settings = get_settings()
configure_logging(settings.log_level)
log = logging.getLogger("app")

if settings.embedding_dim != EMBEDDING_DIM:
    # Fail fast: a mismatch would make every insert/search fail at the DB layer.
    raise RuntimeError(
        f"EMBEDDING_DIM={settings.embedding_dim} but the jobs.embedding column is vector({EMBEDDING_DIM})"
    )

app = FastAPI(
    title="Career Agent API",
    version="0.1.0",
    responses={500: {"model": InternalErrorResponse, "description": "Unhandled server error"}},
)


@app.middleware("http")
async def request_log(request: Request, call_next):  # noqa: ANN001, ANN201
    request_id = uuid.uuid4().hex[:12]
    started = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        log.exception("unhandled error", extra={"fields": {"request_id": request_id, "path": request.url.path}})
        response = JSONResponse({"detail": "internal server error", "request_id": request_id}, status_code=500)
    ms = (time.perf_counter() - started) * 1000
    response.headers["X-Request-ID"] = request_id
    log.info(
        "request",
        extra={"fields": {"request_id": request_id, "method": request.method, "path": request.url.path,
                          "status": response.status_code, "ms": round(ms, 1)}},
    )
    return response


# Registered AFTER the request middleware so it is the OUTERMOST layer (Starlette: last added =
# outermost). CORS headers are then applied to every response -- including the 500s produced by
# request_log -- and X-Request-ID is readable by browser JavaScript via expose_headers.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Content-Type", "X-Session-ID", "X-Admin-Token"],
    expose_headers=["X-Request-ID"],
)

app.include_router(health.router)
app.include_router(search.router)  # before jobs: keeps /jobs/search distinct from /jobs/{job_id}
app.include_router(jobs.router)
app.include_router(resumes.router)
app.include_router(agent.router)
install_openapi(app)
