"""OpenAPI documentation of error responses (documentation only -- no runtime effect)."""

from typing import Any

from app.schemas.common import ErrorResponse

_DESCRIPTIONS = {
    401: "Missing or malformed X-Session-ID header (16-64 chars of A-Z, a-z, 0-9, '_' or '-').",
    404: "Not found -- also returned for resources owned by another session (existence is not disclosed).",
    409: "Conflict / prerequisite not met (e.g. resume profile not extracted yet, a reply already in progress).",
    413: "Uploaded file exceeds the size limit (code: file_too_large).",
    415: "Unsupported file type (code: unsupported_type).",
    502: "The AI model returned an unusable result (code: llm_error).",
    503: "AI service unavailable: GEMINI_API_KEY not configured, or a transient Gemini failure (code: llm_unavailable).",
}


def error_responses(*codes: int) -> dict[int | str, dict[str, Any]]:
    return {code: {"model": ErrorResponse, "description": _DESCRIPTIONS[code]} for code in codes}


# Upload 422 is either a document rejection ({detail: {code, message}}) or request validation.
UPLOAD_422 = {
    422: {
        "description": "Document rejected (codes: type_mismatch, pdf_corrupted, pdf_encrypted, pdf_empty, "
        "pdf_too_many_pages, ocr_required, empty_file, empty_document, binary_content, unreadable_text) "
        "or request validation error.",
        "content": {"application/json": {"schema": {"anyOf": [
            {"$ref": "#/components/schemas/ErrorResponse"},
            {"$ref": "#/components/schemas/HTTPValidationError"},
        ]}}},
    }
}
