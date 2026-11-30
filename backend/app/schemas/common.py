"""Shared API response models: errors and health.

Error bodies the API actually produces (verified in source):
  * HTTPException(detail="text")                     -> {"detail": "text"}
  * HTTPException(detail={"code", "message"}) / upload -> {"detail": {"code": ..., "message": ...}}
  * request validation (FastAPI)                     -> {"detail": [{"loc", "msg", "type"}]}  (HTTPValidationError)
  * unhandled exception (request middleware)         -> {"detail": "internal server error", "request_id": ...}
"""

from typing import Literal

from pydantic import BaseModel, Field


class ErrorDetail(BaseModel):
    code: str = Field(description="Machine-readable error code, e.g. llm_unavailable, ocr_required, turn_in_progress")
    message: str = Field(description="Human-readable explanation, safe to show to users")


class ErrorResponse(BaseModel):
    detail: ErrorDetail | str


class InternalErrorResponse(BaseModel):
    detail: Literal["internal server error"]
    request_id: str = Field(description="Matches the X-Request-ID response header; quote it when reporting a problem")


class HealthDatabase(BaseModel):
    ok: bool
    pgvector: str | None
    jobs: int | None
    error: str | None
    latency_ms: float


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    database: HealthDatabase
    llm_configured: bool = Field(description="False when GEMINI_API_KEY is not set: AI features return 503 / fall back")
    chat_model: str
    embedding_model: str
