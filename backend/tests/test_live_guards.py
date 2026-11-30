"""The live-test guard logic (skip vs fail), exercised deterministically. These functions decide
whether a live run reports NOT VERIFIED or FAILED, so they are tested without any live call."""

import pytest

from app.services.embedding_service import EmbeddingError
from tests.live_support import PrefetchGate, classify_agent_reply, skip_if_transient_meta

SKIP = pytest.skip.Exception


# ------------------------------------------------------------------ skip_if_transient_meta
@pytest.mark.parametrize(("code", "reason"), [
    (429, "NOT VERIFIED: Gemini resume extraction quota exceeded (429)"),
    (503, "NOT VERIFIED: Gemini resume extraction temporarily unavailable (503)"),
    (504, "NOT VERIFIED: Gemini resume extraction deadline exceeded (504)"),
    (None, "NOT VERIFIED: Gemini resume extraction network timeout"),
])
def test_meta_skips_recorded_transient_failures(code, reason):
    with pytest.raises(SKIP, match=reason.replace("(", r"\(").replace(")", r"\)")):
        skip_if_transient_meta(code, True, "resume extraction")


@pytest.mark.parametrize(("code", "transient"), [(400, False), (404, False), (500, True), (502, True),
                                                  (503, False), (None, False), (None, None)])
def test_meta_does_not_skip_permanent_or_unlisted_failures(code, transient):
    skip_if_transient_meta(code, transient, "resume extraction")  # returns -> caller's assertion fails


# ------------------------------------------------------------------ agent reply classification
def reply(stopped="final_answer", model_error=None, tools=()):
    return {"stopped_reason": stopped, "model_error": model_error, "tool_calls": list(tools)}


def test_agent_transient_model_error_skips():
    with pytest.raises(SKIP, match=r"NOT VERIFIED: Gemini agent chat quota exceeded \(429\)"):
        classify_agent_reply(reply("model_error", {"code": 429, "transient": True}))
    with pytest.raises(SKIP, match=r"deadline exceeded \(504\)"):
        classify_agent_reply(reply("model_error", {"code": 504, "transient": True}))


def test_agent_permanent_model_error_does_not_skip():
    classify_agent_reply(reply("model_error", {"code": 400, "transient": False}))
    classify_agent_reply(reply("model_error", {"code": 500, "transient": True}))  # server bug -> fail
    classify_agent_reply(reply("model_error", None))  # no structured details -> fail, never skip


def test_agent_drafting_outage_inside_a_tool_skips():
    tool = {"name": "draft_outreach", "ok": False, "error_kind": "model_unavailable",
            "error": "The drafting model failed: Gemini request failed (503): overloaded"}
    with pytest.raises(SKIP, match=r"outreach drafting temporarily unavailable \(503\)"):
        classify_agent_reply(reply(tools=[tool]))


@pytest.mark.parametrize("tool", [
    {"name": "draft_outreach", "ok": False, "error_kind": "model_error", "error": "failed (400): bad request"},
    {"name": "get_skill_gap", "ok": False, "error_kind": "not_found", "error": "Job 7 does not exist."},
    {"name": "search_jobs", "ok": False, "error_kind": "internal_error", "error": "The tool failed (503)"},
    {"name": "search_jobs", "ok": True, "error_kind": None, "error": None},
])
def test_other_tool_outcomes_do_not_skip(tool):
    classify_agent_reply(reply(tools=[tool]))


def test_successful_reply_does_not_skip():
    classify_agent_reply(reply())


# ------------------------------------------------------------------ session prefetch gate (D2)
def test_gate_records_first_transient_failure_and_skips_later_without_calling():
    gate, calls = PrefetchGate(), {"n": 0}

    def failing():
        calls["n"] += 1
        raise EmbeddingError("Gemini embedding failed (429): quota", code=429, transient=True)

    with pytest.raises(SKIP, match=r"NOT VERIFIED: Gemini job embedding quota exceeded \(429\)"):
        gate.run(failing)
    assert gate.failure == "NOT VERIFIED: Gemini job embedding quota exceeded (429)"
    for _ in range(2):  # later tests in the same session
        with pytest.raises(SKIP, match=r"quota exceeded \(429\)"):
            gate.run(failing)
    assert calls["n"] == 1  # the 220-job prefetch was attempted exactly once


@pytest.mark.parametrize("exc", [EmbeddingError("bad key (400)", code=400, transient=False),
                                 EmbeddingError("server bug (500)", code=500, transient=True),
                                 ValueError("application bug")])
def test_gate_lets_permanent_errors_fail_every_time(exc):
    gate, calls = PrefetchGate(), {"n": 0}

    def failing():
        calls["n"] += 1
        raise exc

    for _ in range(2):
        with pytest.raises(type(exc)):
            gate.run(failing)
    assert gate.failure is None and calls["n"] == 2  # not memoised, not skipped


def test_gate_success_runs_normally():
    gate, calls = PrefetchGate(), {"n": 0}
    gate.run(lambda: calls.__setitem__("n", calls["n"] + 1))
    gate.run(lambda: calls.__setitem__("n", calls["n"] + 1))
    assert calls["n"] == 2 and gate.failure is None  # success is not cached by the gate (the cache is)
