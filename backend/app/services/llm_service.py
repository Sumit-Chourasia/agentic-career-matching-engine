"""Gemini text-generation client (google-genai SDK, `client.models.generate_content`).

Responsibilities:
  * structured output: JSON mode + response_json_schema from a Pydantic model, then LOCAL
    validation with that same model (the API schema is a hint; Pydantic is the contract)
  * bounded retries with exponential backoff for 429 / 5xx / timeouts
  * one "repair" retry when the model returns malformed or schema-invalid JSON, feeding the
    validation error back -- then give up and raise. Never fabricate a result.
  * token usage + latency accounting on every call

Callers depend on the `LLMClient` protocol, so tests inject a deterministic fake and the app
returns `None` from `get_llm()` when no API key is configured.
"""

from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Protocol, TypeVar

from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from pydantic import BaseModel, ValidationError

from app.core.config import get_settings

log = logging.getLogger(__name__)
T = TypeVar("T", bound=BaseModel)
_RETRYABLE = {429, 500, 502, 503, 504}


class LLMError(RuntimeError):
    """The model could not produce a valid result after bounded retries."""


@dataclass
class Usage:
    prompt_tokens: int = 0
    completion_tokens: int = 0
    thinking_tokens: int = 0
    total_tokens: int = 0
    calls: int = 0
    latency_ms: float = 0.0

    def add(self, other: "Usage") -> None:
        for f in ("prompt_tokens", "completion_tokens", "thinking_tokens", "total_tokens", "calls", "latency_ms"):
            setattr(self, f, getattr(self, f) + getattr(other, f))

    def as_dict(self) -> dict[str, Any]:
        d = dict(vars(self))
        d["latency_ms"] = round(self.latency_ms, 1)
        return d


@dataclass
class StructuredResult:
    value: BaseModel
    usage: Usage
    model: str
    attempts: int
    warnings: list[str] = field(default_factory=list)


class LLMClient(Protocol):
    model_name: str

    def generate_structured(self, *, system: str, prompt: str, schema: type[T], temperature: float = 0.1) -> StructuredResult: ...


class GeminiLLM:
    def __init__(self, api_key: str, model: str, timeout_s: float, max_attempts: int = 3):
        self.model_name = model
        self.max_attempts = max_attempts
        self._client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=int(timeout_s * 1000)))

    def _call(self, system: str, contents: list[types.Content], schema: type[BaseModel], temperature: float) -> tuple[str, Usage]:
        config = types.GenerateContentConfig(
            system_instruction=system,
            temperature=temperature,
            response_mime_type="application/json",
            response_json_schema=schema.model_json_schema(),
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW),
        )
        for attempt in range(1, self.max_attempts + 1):
            started = time.perf_counter()
            try:
                resp = self._client.models.generate_content(model=self.model_name, contents=contents, config=config)
            except genai_errors.APIError as exc:
                if exc.code in _RETRYABLE and attempt < self.max_attempts:
                    sleep = 2 ** (attempt - 1)
                    log.warning("llm retry", extra={"fields": {"code": exc.code, "attempt": attempt, "sleep_s": sleep}})
                    time.sleep(sleep)
                    continue
                raise LLMError(f"Gemini request failed ({exc.code}): {exc.message}") from exc
            except Exception as exc:  # timeouts / network
                if attempt < self.max_attempts:
                    time.sleep(2 ** (attempt - 1))
                    continue
                raise LLMError(f"Gemini request failed: {type(exc).__name__}: {exc}") from exc

            um = resp.usage_metadata
            usage = Usage(
                prompt_tokens=(um.prompt_token_count or 0) if um else 0,
                completion_tokens=(um.candidates_token_count or 0) if um else 0,
                thinking_tokens=(um.thoughts_token_count or 0) if um else 0,
                total_tokens=(um.total_token_count or 0) if um else 0,
                calls=1,
                latency_ms=(time.perf_counter() - started) * 1000,
            )
            if resp.prompt_feedback and resp.prompt_feedback.block_reason:
                raise LLMError(f"prompt blocked: {resp.prompt_feedback.block_reason}")
            text = resp.text
            if not text:
                reason = resp.candidates[0].finish_reason if resp.candidates else "no candidates"
                raise LLMError(f"empty response (finish_reason={reason})")
            return text, usage
        raise LLMError("unreachable")

    def generate_structured(self, *, system: str, prompt: str, schema: type[T], temperature: float = 0.1) -> StructuredResult:
        contents = [types.Content(role="user", parts=[types.Part.from_text(text=prompt)])]
        total = Usage()
        last_error = ""
        for attempt in (1, 2):  # second pass = repair attempt
            text, usage = self._call(system, contents, schema, temperature)
            total.add(usage)
            try:
                value = schema.model_validate_json(text)
                log.info("llm structured ok", extra={"fields": {"schema": schema.__name__, "attempt": attempt, **total.as_dict()}})
                return StructuredResult(value, total, self.model_name, attempt)
            except ValidationError as exc:
                last_error = _short_errors(exc)
                log.warning("llm output invalid", extra={"fields": {"schema": schema.__name__, "attempt": attempt, "error": last_error[:500]}})
                contents += [
                    types.Content(role="model", parts=[types.Part.from_text(text=text[:20_000])]),
                    types.Content(role="user", parts=[types.Part.from_text(
                        text="Your previous output did not validate against the schema. Errors:\n"
                        f"{last_error}\nReturn the corrected JSON only. Do not add information that is not in the source."
                    )]),
                ]
        raise LLMError(f"model output failed schema validation after repair: {last_error[:500]}")


def _short_errors(exc: ValidationError) -> str:
    try:
        return "; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors()[:15])
    except Exception:  # pragma: no cover
        return str(exc)[:1000]


def dumps_untrusted(value: Any) -> str:
    """Serialise data for a prompt; JSON-encoding keeps untrusted text clearly inside strings."""
    return json.dumps(value, ensure_ascii=False, default=str)


_llm: GeminiLLM | None = None


def get_llm() -> LLMClient | None:
    """FastAPI dependency. None when GEMINI_API_KEY is not configured (callers degrade explicitly)."""
    global _llm
    s = get_settings()
    if not s.gemini_api_key:
        return None
    if _llm is None:
        _llm = GeminiLLM(s.gemini_api_key, s.gemini_chat_model, s.llm_timeout_s)
    return _llm
