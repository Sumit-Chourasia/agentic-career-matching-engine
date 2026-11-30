"""LIVE career-agent test: real Gemini function calling end to end (pytest -m live -rs -s).

Verifies that Gemini accepts the generated tool declarations, requests real function calls,
receives our function responses (paired by id, with thought signatures replayed from
PostgreSQL), produces final answers, and resolves references across turns. Behavioural
assertions only (tool chosen, job resolved); wording varies between runs.

Scope / limitations (also written into reports/live_agent.json):
  * No embedding quota is used. The 220 real synthetic job rows are stored with embeddings
    pending (NULL), and the embedding dependency is set to "not configured" for this client
    only, so search_jobs uses the existing keyword/filter fallback (mode "lexical"). Semantic
    retrieval quality is verified separately by test_live_semantic_relevance.
  * The resume row is built from the session's real Gemini extraction (live_extractions), so
    the agent test costs no extra extraction call.
Transient Gemini failures (429/503/504/timeouts) SKIP with "NOT VERIFIED: ..."; anything else
FAILS.
"""

import json
import time
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.models.resume import Resume
from app.services.embedding_service import get_embedder
from tests.live_fixtures import live_extractions, live_jobs_without_embeddings  # noqa: F401  (fixtures)
from tests.live_support import classify_agent_reply

ROOT = Path(__file__).resolve().parents[1]
pytestmark = [pytest.mark.live,
              pytest.mark.skipif(not get_settings().gemini_api_key, reason="GEMINI_API_KEY not configured")]
SESSION = "live-agent-session-" + uuid.uuid4().hex[:10]
H = {"X-Session-ID": SESSION}
LIMITATIONS = [
    "Jobs have no embeddings (pending/NULL) and the embedding service is not configured for this "
    "client: search_jobs runs in keyword/filter (lexical) mode. Semantic retrieval is NOT exercised here.",
    "Verifies real Gemini native function calling, multi-turn reference resolution, real tool execution "
    "and PostgreSQL-backed conversation persistence.",
]


def test_live_multi_turn_agent(db, live_jobs_without_embeddings, live_extractions):
    from app.main import app

    item = live_extractions["backend_engineer.txt"]
    resume = Resume(session_id=SESSION, filename="backend_engineer.txt", extracted_text=item["text"],
                    structured_profile=item["outcome"].profile.model_dump(mode="json"),
                    extraction_status="succeeded", embedding_status="pending", extraction_meta={"method": "llm"})
    db.add(resume)
    db.commit()
    report: dict = {"model": get_settings().gemini_chat_model, "jobs": live_jobs_without_embeddings,
                    "limitations": LIMITATIONS, "turns": []}

    app.dependency_overrides[get_embedder] = lambda: None  # real Gemini chat; no embedding calls
    try:
        with TestClient(app) as client:
            cid = client.post("/agent/conversations", json={"resume_id": str(resume.id)}, headers=H).json()["id"]

            def turn(message: str) -> dict:
                t0 = time.perf_counter()
                r = client.post(f"/agent/conversations/{cid}/messages", json={"message": message}, headers=H)
                assert r.status_code == 200, r.text
                body = r.json()
                report["turns"].append({"message": message, "wall_ms": round((time.perf_counter() - t0) * 1000),
                                        "tools": [(t["name"], t["args"], t["ok"], t["error_kind"]) for t in body["tool_calls"]],
                                        "iterations": body["iterations"], "stopped": body["stopped_reason"],
                                        "model_error": body["model_error"], "usage": body["usage"],
                                        "answer": body["assistant_message"][:600]})
                _write(report)
                classify_agent_reply(body)  # transient Gemini failure -> NOT VERIFIED skip
                assert body["stopped_reason"] == "final_answer", body
                return body

            t1 = turn("Find remote Python backend jobs that fit my resume.")
            results = [r for t in t1["tool_results"] if t["name"] == "search_jobs" for r in t["result"]["results"]]
            assert any(t["name"] == "search_jobs" and t["ok"] for t in t1["tool_calls"]), "model did not call search_jobs"
            assert len(results) >= 2
            report["search_mode"] = [t["result"]["mode"] for t in t1["tool_results"] if t["name"] == "search_jobs"]
            assert set(report["search_mode"]) == {"lexical"}  # confirms no embedding path was used

            t2 = turn("What skills am I missing for the second one?")
            gaps = [t for t in t2["tool_calls"] if t["name"] == "get_skill_gap" and t["ok"]]
            assert gaps and gaps[0]["args"]["job_id"] == results[1]["job_id"], "reference 'the second one' not resolved"

            t3 = turn("Draft a short LinkedIn message for that role.")
            drafts = [t for t in t3["tool_calls"] if t["name"] == "draft_outreach" and t["ok"]]
            assert drafts and drafts[0]["args"]["job_id"] == results[1]["job_id"]

            t4 = turn("Thanks! Any general tip for the interview?")
            report["turn4_used_tools"] = bool(t4["tool_calls"])
    finally:
        app.dependency_overrides.pop(get_embedder, None)
    _write(report)


def _write(report: dict) -> None:
    out = ROOT / "reports" / "live_agent.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
