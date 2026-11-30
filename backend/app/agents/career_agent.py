"""The agent loop: native Gemini function calling, executed by our own code.

    contents = replayed history + [user message]
    repeat up to max_iterations:
        step = model(system + state, contents, tool declarations)     # may request N calls
        record(step.content)                                           # verbatim, with signatures
        if no function calls: return step.text                         # final answer
        results = [executor.execute(call) for call in calls]           # validated, isolated
        record(results); contents += [step.content, results]           # paired by call id
    one last call with tools disabled -> the model must answer from what it has

The model only ever *requests* tools; nothing runs unless the executor validates it. The SDK's
automatic function calling is disabled (see llm_service.GeminiLLM.chat).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Protocol

from google.genai import types

from app.agents.tool_executor import ExecutedCall, ToolExecutor
from app.agents.tool_registry import ToolRegistry
from app.services.llm_service import ChatResult, LLMClient, LLMError, Usage

log = logging.getLogger(__name__)

EMPTY_ANSWER = "I wasn't able to produce an answer for that. Could you rephrase or give a bit more detail?"
LIMIT_FALLBACK = "I ran several lookups but couldn't finish this request in the allowed number of steps. Please narrow the question."


class Recorder(Protocol):
    def model_step(self, step: ChatResult, iteration: int) -> None: ...

    def tool_step(self, response: types.Content, executed: list[ExecutedCall], iteration: int) -> None: ...


class AgentModelError(Exception):
    def __init__(self, message: str, partial: AgentRun, *, code: int | None = None, transient: bool = False):
        super().__init__(message)
        self.partial = partial
        self.code = code
        self.transient = transient


@dataclass
class AgentRun:
    text: str = ""
    calls: list[ExecutedCall] = field(default_factory=list)
    iterations: int = 0
    stopped_reason: str = "final_answer"
    usage: Usage = field(default_factory=Usage)


class CareerAgent:
    def __init__(self, llm: LLMClient, registry: ToolRegistry, *, max_iterations: int, max_calls_per_step: int):
        self.llm = llm
        self.registry = registry
        self.max_iterations = max_iterations
        self.max_calls_per_step = max_calls_per_step

    def _step(self, system: str, contents: list[types.Content], run: AgentRun, allow_tools: bool) -> ChatResult:
        try:
            step = self.llm.chat(system=system, contents=contents, tools=self.registry.gemini_tools(), allow_tools=allow_tools)
        except LLMError as exc:
            raise AgentModelError(str(exc), run, code=exc.code, transient=exc.transient) from exc
        run.usage.add(step.usage)
        return step

    def run(self, *, system: str, contents: list[types.Content], executor: ToolExecutor, recorder: Recorder) -> AgentRun:
        run = AgentRun()
        for iteration in range(1, self.max_iterations + 1):
            run.iterations = iteration
            step = self._step(system, contents, run, allow_tools=True)
            recorder.model_step(step, iteration)
            contents.append(step.content)
            if not step.function_calls:
                run.text = step.text or EMPTY_ANSWER
                return run

            executed = []
            for n, call in enumerate(step.function_calls):
                if n >= self.max_calls_per_step:  # every call still needs a paired response
                    executed.append(ExecutedCall(call.id, call.name or "", dict(call.args or {}), False, None,
                                                 f"Too many tool calls in one step (max {self.max_calls_per_step}).",
                                                 "too_many_calls", "rejected: too many calls", 0.0, iteration))
                else:
                    executed.append(executor.execute(call, iteration))
            run.calls += executed
            response = types.Content(role="user", parts=[e.response_part() for e in executed])
            recorder.tool_step(response, executed, iteration)
            contents.append(response)

        # Iteration budget spent: force a text answer from the evidence gathered so far.
        run.stopped_reason = "iteration_limit"
        log.warning("agent iteration limit", extra={"fields": {"iterations": run.iterations}})
        step = self._step(system, contents, run, allow_tools=False)
        recorder.model_step(step, run.iterations + 1)
        run.text = (step.text if not step.function_calls else "") or LIMIT_FALLBACK
        return run
