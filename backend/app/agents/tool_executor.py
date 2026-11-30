"""Validates and executes model-requested tool calls.

Every call goes through the same gate:
    1. name must be in the registry           -> else error result "unknown_tool"
    2. args must validate against the model   -> else error result "invalid_arguments"
    3. identical call already ran this turn   -> cached result + note (loop guard)
    4. handler runs inside a SAVEPOINT        -> ToolError: safe message back to the model;
                                                 any other exception: rolled back, logged,
                                                 generic message (no stack traces leak)
Errors are returned to the model as function responses, so it can recover (ask the user,
search first, fix an argument) instead of the whole turn failing.
"""

from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass
from typing import Any

from google.genai import types
from pydantic import ValidationError

from app.agents.tool_registry import ToolContext, ToolError, ToolRegistry

log = logging.getLogger(__name__)


@dataclass
class ExecutedCall:
    call_id: str | None
    name: str
    args: dict[str, Any]
    ok: bool
    result: dict[str, Any] | None
    error: str | None
    error_kind: str | None
    summary: str
    latency_ms: float
    iteration: int

    def response_part(self) -> types.Part:
        payload = {"result": self.result} if self.ok else {"error": self.error, "error_type": self.error_kind}
        return types.Part(function_response=types.FunctionResponse(id=self.call_id, name=self.name, response=payload))

    def record(self) -> dict[str, Any]:
        """Persisted / API-visible activity record (results kept for UI rendering)."""
        return {"call_id": self.call_id, "name": self.name, "args": self.args, "ok": self.ok, "error": self.error,
                "error_kind": self.error_kind, "summary": self.summary, "latency_ms": round(self.latency_ms, 1),
                "iteration": self.iteration, "result": self.result}


def _validation_message(exc: ValidationError) -> str:
    return "; ".join(f"{'.'.join(map(str, e['loc'])) or 'args'}: {e['msg']}" for e in exc.errors()[:8])


class ToolExecutor:
    def __init__(self, registry: ToolRegistry, ctx: ToolContext):
        self.registry = registry
        self.ctx = ctx
        self._seen: dict[str, ExecutedCall] = {}

    def execute(self, call: types.FunctionCall, iteration: int) -> ExecutedCall:
        started = time.perf_counter()
        name = call.name or ""
        raw_args = dict(call.args or {})

        def done(ok: bool, result=None, error=None, kind=None, summary="", args=raw_args) -> ExecutedCall:  # noqa: ANN001
            ex = ExecutedCall(call.id, name, args, ok, result, error, kind, summary,
                              (time.perf_counter() - started) * 1000, iteration)
            log.info("tool call", extra={"fields": {"tool": name, "ok": ok, "error_kind": kind, "iteration": iteration,
                                                    "latency_ms": round(ex.latency_ms, 1),
                                                    "conversation_id": str(self.ctx.conversation.id)}})
            return ex

        spec = self.registry.get(name)
        if spec is None:
            return done(False, error=f"Unknown tool '{name[:60]}'. Available tools: {', '.join(self.registry.names)}.",
                        kind="unknown_tool", summary="rejected: unknown tool")
        try:
            args = spec.args_model.model_validate(raw_args)
        except ValidationError as exc:
            return done(False, error=f"Invalid arguments: {_validation_message(exc)}", kind="invalid_arguments",
                        summary="rejected: invalid arguments")
        clean_args = args.model_dump(mode="json", exclude_none=True)

        key = name + json.dumps(clean_args, sort_keys=True)
        if key in self._seen and self._seen[key].ok:
            prev = self._seen[key]
            return done(True, result={**prev.result, "note": "Identical call already executed this turn; reuse this result."},
                        summary=f"duplicate of earlier call ({prev.summary})", args=clean_args)

        savepoint = self.ctx.db.begin_nested()
        try:
            result = spec.handler(self.ctx, args)
            savepoint.commit()
        except ToolError as exc:
            savepoint.rollback()
            return done(False, error=exc.message, kind=exc.kind, summary=f"failed: {exc.kind}", args=clean_args)
        except Exception:
            savepoint.rollback()
            log.exception("tool crashed", extra={"fields": {"tool": name, "conversation_id": str(self.ctx.conversation.id)}})
            return done(False, error="The tool failed due to an internal error. Tell the user it could not be completed.",
                        kind="internal_error", summary="failed: internal error", args=clean_args)
        ex = done(True, result=result, summary=spec.summarize(result), args=clean_args)
        self._seen[key] = ex
        return ex
