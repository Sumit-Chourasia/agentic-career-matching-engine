"""GeminiLLM retry / repair / error logic, with the SDK's HTTP layer stubbed (no network)."""

from types import SimpleNamespace

import pytest
from google.genai import errors as genai_errors
from pydantic import BaseModel

from app.services import llm_service
from app.services.llm_service import GeminiLLM, LLMError


class Out(BaseModel):
    answer: str
    count: int


def resp(text: str | None, blocked: str | None = None):
    usage = SimpleNamespace(prompt_token_count=100, candidates_token_count=20, thoughts_token_count=5, total_token_count=125)
    return SimpleNamespace(text=text, usage_metadata=usage,
                           prompt_feedback=SimpleNamespace(block_reason=blocked) if blocked else None,
                           candidates=[SimpleNamespace(finish_reason="STOP")])


def api_error(code: int) -> genai_errors.APIError:
    return genai_errors.APIError(code, {"error": {"message": f"http {code}", "status": "X"}})


class StubModels:
    def __init__(self, script):
        self.script = list(script)
        self.calls = []

    def generate_content(self, *, model, contents, config):
        self.calls.append(contents)
        step = self.script.pop(0)
        if isinstance(step, Exception):
            raise step
        return step


@pytest.fixture
def make_llm(monkeypatch):
    monkeypatch.setattr(llm_service.time, "sleep", lambda s: None)  # no real backoff waits

    def build(script, max_attempts=3):
        llm = GeminiLLM(api_key="test-key-not-used", model="gemini-test", timeout_s=5, max_attempts=max_attempts)
        stub = StubModels(script)
        llm._client = SimpleNamespace(models=stub)
        return llm, stub

    return build


def test_valid_json_first_try(make_llm):
    llm, stub = make_llm([resp('{"answer": "ok", "count": 2}')])
    out = llm.generate_structured(system="s", prompt="p", schema=Out)
    assert out.value == Out(answer="ok", count=2) and out.attempts == 1
    assert out.usage.total_tokens == 125 and out.usage.calls == 1


def test_rate_limit_and_5xx_are_retried_with_backoff(make_llm):
    llm, stub = make_llm([api_error(429), api_error(503), resp('{"answer": "ok", "count": 1}')])
    assert llm.generate_structured(system="s", prompt="p", schema=Out).value.count == 1
    assert len(stub.calls) == 3


def test_retries_are_bounded(make_llm):
    llm, stub = make_llm([api_error(503)] * 3)
    with pytest.raises(LLMError, match="503"):
        llm.generate_structured(system="s", prompt="p", schema=Out)
    assert len(stub.calls) == 3


def test_client_errors_are_not_retried(make_llm):
    llm, stub = make_llm([api_error(400)])
    with pytest.raises(LLMError, match="400"):
        llm.generate_structured(system="s", prompt="p", schema=Out)
    assert len(stub.calls) == 1


def test_timeouts_are_retried_then_reported(make_llm):
    llm, stub = make_llm([TimeoutError("read timed out")] * 3)
    with pytest.raises(LLMError, match="TimeoutError"):
        llm.generate_structured(system="s", prompt="p", schema=Out)


def test_malformed_json_gets_one_repair_attempt(make_llm):
    llm, stub = make_llm([resp('{"answer": "ok", "count": "many"'), resp('{"answer": "ok", "count": 3}')])
    out = llm.generate_structured(system="s", prompt="p", schema=Out)
    assert out.value.count == 3 and out.attempts == 2
    repair_turn = stub.calls[1][-1].parts[0].text
    assert "did not validate" in repair_turn and "Do not add information" in repair_turn
    assert out.usage.calls == 2 and out.usage.total_tokens == 250


def test_still_invalid_after_repair_raises_instead_of_guessing(make_llm):
    llm, _ = make_llm([resp('{"answer": 1}'), resp("not json at all")])
    with pytest.raises(LLMError, match="schema validation"):
        llm.generate_structured(system="s", prompt="p", schema=Out)


def test_blocked_and_empty_responses_raise(make_llm):
    llm, _ = make_llm([resp(None, blocked="SAFETY")])
    with pytest.raises(LLMError, match="blocked"):
        llm.generate_structured(system="s", prompt="p", schema=Out)
    llm, _ = make_llm([resp("")])
    with pytest.raises(LLMError, match="empty response"):
        llm.generate_structured(system="s", prompt="p", schema=Out)


def test_get_llm_is_none_without_key(monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "gemini_api_key", None)
    assert llm_service.get_llm() is None


# ------------------------------------------------------------------ chat (function calling)
from google.genai import types  # noqa: E402

from app.agents.tool_registry import default_registry  # noqa: E402


def chat_resp(*parts):
    usage = SimpleNamespace(prompt_token_count=300, candidates_token_count=40, thoughts_token_count=10, total_token_count=350)
    content = types.Content(role="model", parts=list(parts))
    return SimpleNamespace(text=None, usage_metadata=usage, prompt_feedback=None,
                           candidates=[SimpleNamespace(content=content, finish_reason="STOP")])


class RecordingModels(StubModels):
    def generate_content(self, *, model, contents, config):
        self.configs = getattr(self, "configs", []) + [config]
        return super().generate_content(model=model, contents=contents, config=config)


def test_chat_function_call_round_trip(make_llm, monkeypatch):
    call_part = types.Part(function_call=types.FunctionCall(id="c1", name="search_jobs", args={"query": "python"}),
                           thought_signature=b"opaque")
    thought = types.Part(text="internal reasoning", thought=True)
    llm, _ = make_llm([])
    stub = RecordingModels([api_error(503), chat_resp(thought, call_part), chat_resp(types.Part(text="Final answer."))])
    llm._client = SimpleNamespace(models=stub)
    tools = default_registry().gemini_tools()
    contents = [types.Content(role="user", parts=[types.Part(text="find python jobs")])]

    step = llm.chat(system="sys", contents=contents, tools=tools)
    assert [c.name for c in step.function_calls] == ["search_jobs"] and step.text == ""  # thought text never surfaced
    assert step.content.parts[1].thought_signature == b"opaque"  # returned verbatim for replay
    cfg = stub.configs[-1]
    assert cfg.automatic_function_calling.disable is True
    assert cfg.tool_config.function_calling_config.mode == types.FunctionCallingConfigMode.AUTO
    assert [d.name for d in cfg.tools[0].function_declarations] == ["search_jobs", "get_skill_gap", "draft_outreach"]
    assert len(stub.calls) == 2  # 503 retried once

    final = llm.chat(system="sys", contents=contents, tools=tools, allow_tools=False)
    assert final.text == "Final answer." and final.function_calls == []
    assert stub.configs[-1].tool_config.function_calling_config.mode == types.FunctionCallingConfigMode.NONE


def test_chat_empty_candidate_raises(make_llm):
    llm, _ = make_llm([SimpleNamespace(text=None, usage_metadata=None, prompt_feedback=None, candidates=[])])
    with pytest.raises(LLMError, match="empty response"):
        llm.chat(system="s", contents=[], tools=[])


def test_structured_output_requests_disable_afc(make_llm):
    """generate_structured (extraction, explanations, outreach) must not leave the SDK's automatic
    function calling enabled: the application owns all tool execution."""
    from google.genai import _extra_utils

    llm, _ = make_llm([])
    stub = RecordingModels([resp('{"answer": "ok", "count": 1}')])
    llm._client = SimpleNamespace(models=stub)
    llm.generate_structured(system="s", prompt="p", schema=Out)
    cfg = stub.configs[-1]
    assert cfg.automatic_function_calling is not None and cfg.automatic_function_calling.disable is True
    assert _extra_utils.should_disable_afc(cfg) is True  # the SDK's own decision agrees
    assert cfg.response_mime_type == "application/json"  # structured output itself unchanged
