"""Career agent: tool loop behaviour against real PostgreSQL, with a scripted fake model."""

import json
from pathlib import Path

import pytest
from sqlalchemy import func, select

from app.core.config import get_settings
from app.models.conversation import Message, SearchSession
from app.services import retrieval_service
from app.services.ingestion_service import ingest_jobs
from app.services.skill_gap_service import skill_gap
from app.schemas.resume import CandidateProfile
from app.models.job import Job
from app.models.resume import Resume
from app.services.llm_service import LLMError
from tests.agent_utils import calls, say, state, tool_results
from tests.conftest import FakeLLM
from tests.test_ingestion import make_job

SAMPLES = Path(__file__).resolve().parents[1] / "data" / "sample_resumes"
S1, S2 = "agent-session-aaaaaaaaaaaa", "agent-session-bbbbbbbbbbbb"
H1, H2 = {"X-Session-ID": S1}, {"X-Session-ID": S2}


@pytest.fixture
def jobs(db, embedder):
    batch = [
        make_job("intern-py", title="Backend Engineer Intern", employment_type="internship", experience_min=0, experience_max=0,
                 required_skills=["python", "fastapi", "postgresql"], preferred_skills=["docker"], salary_min=62_400, salary_max=62_400,
                 description="Paid summer internship building Python FastAPI services backed by PostgreSQL."),
        make_job("intern-java", title="Software Engineer Intern", employment_type="internship", experience_min=0, experience_max=0,
                 required_skills=["java", "spring boot", "sql"], preferred_skills=["kafka"], salary_min=58_000, salary_max=58_000,
                 description="Internship on Java Spring Boot microservices with SQL databases."),
        make_job("backend-mid", title="Backend Engineer", required_skills=["python", "django", "postgresql", "redis"],
                 preferred_skills=["aws", "kubernetes"], description="Build Django APIs for a scheduling product on PostgreSQL and Redis."),
        make_job("frontend", title="Frontend Engineer", required_skills=["react", "typescript"], preferred_skills=["jest"],
                 description="Build accessible React and TypeScript interfaces for clinicians."),
    ]
    ingest_jobs(db, batch, embedder)
    return {j.external_id: j.id for j in db.scalars(select(Job))}


@pytest.fixture
def resume_id(client):
    text = (SAMPLES / "backend_engineer.txt").read_bytes()
    r = client.post("/resumes/upload", files={"file": ("cv.txt", text, "text/plain")}, headers=H1)
    assert r.status_code == 201
    return r.json()["id"]


@pytest.fixture
def conv(client, resume_id):
    r = client.post("/agent/conversations", json={"resume_id": resume_id}, headers=H1)
    assert r.status_code == 201
    return r.json()["id"]


def send(client, cid, message, headers=H1, **extra):
    return client.post(f"/agent/conversations/{cid}/messages", json={"message": message, **extra}, headers=headers)


def rows(db, cid):
    db.expire_all()
    return list(db.scalars(select(Message).where(Message.conversation_id == cid).order_by(Message.seq)))


# ------------------------------------------------------------------ basic behaviour
def test_general_question_answered_without_tools(client, db, conv, llm_holder):
    llm_holder.value = fake = FakeLLM(chat_script=[say("Quantify impact and mirror the posting's keywords.")])
    r = send(client, conv, "How do I make my resume stand out?")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["assistant_message"].startswith("Quantify") and body["tool_calls"] == []
    assert body["iterations"] == 1 and body["stopped_reason"] == "final_answer"
    assert body["usage"]["total_tokens"] == 880
    assert [m.role for m in rows(db, conv)] == ["user", "assistant"]
    assert len(fake.chat_calls[0]["tools"][0].function_declarations) == 3


def test_search_request_invokes_search_jobs(client, db, conv, jobs, llm_holder):
    llm_holder.value = FakeLLM(chat_script=[
        calls(("search_jobs", {"query": "python backend internship", "employment_type": ["internship"]})),
        lambda system, contents: say(f"Found {len(tool_results(contents, 'search_jobs')[0]['result']['results'])} internships."),
    ])
    body = send(client, conv, "Find Python backend internships").json()
    tc = body["tool_calls"][0]
    assert tc["name"] == "search_jobs" and tc["ok"] and tc["iteration"] == 1
    results = body["tool_results"][0]["result"]["results"]
    assert {r["job_id"] for r in results} == {jobs["intern-py"], jobs["intern-java"]}
    assert results[0]["job_id"] == jobs["intern-py"]  # ranked against the resume: python beats java
    assert results[0]["match_score"] > results[1]["match_score"]
    assert body["tool_results"][0]["result"]["ranked_against_resume"] is True
    assert [ref["position"] for ref in body["referenced_jobs"]] == [1, 2]
    assert body["assistant_message"] == "Found 2 internships."
    ss = db.scalar(select(SearchSession).where(SearchSession.conversation_id == conv))
    assert ss.retrieved_job_ids == [r["job_id"] for r in results]
    assert "description" not in results[0]  # untrusted long text never goes back to the model


def test_follow_up_turns_resolve_references_and_reuse_services(client, db, conv, jobs, resume_id, llm_holder):
    second = {}

    def pick_second(system, contents):
        st = state(system)  # the model only knows what history + state block tell it
        second["id"] = st["last_search"]["results"][1]["job_id"]
        return calls(("get_skill_gap", {"job_id": second["id"]}))

    def draft_for_same(system, contents):
        gap = tool_results(contents, "get_skill_gap")[-1]["result"]  # from the replayed history
        return calls(("draft_outreach", {"job_id": gap["job_id"], "message_type": "linkedin", "tone": "friendly"}))

    llm_holder.value = fake = FakeLLM(
        responses={"OutreachDraft": {"body": "Hi [Recipient name], I'm interested in this role. In my work I've used Python and PostgreSQL. Best, [Your name]",
                                     "missing_information": ["your name"]}},
        chat_script=[
            calls(("search_jobs", {"query": "python backend", "limit": 5})), say("Here are 3 jobs."),
            say("#1 has the best skill match (highest match_score)."),
            pick_second, say("You're missing a few skills."),
            draft_for_same, say("Here's a draft."),
        ])
    send(client, conv, "Find Python backend jobs")
    r2 = send(client, conv, "Which of these has the best skill match?").json()
    assert r2["tool_calls"] == []
    # turn 2 replayed turn 1's function call + response from PostgreSQL
    replay = fake.chat_calls[2]["contents"]
    assert tool_results(replay, "search_jobs") and replay[-1].parts[0].text == "Which of these has the best skill match?"

    r3 = send(client, conv, "What am I missing for the second one?").json()
    gap = r3["tool_results"][0]["result"]
    assert r3["tool_calls"][0]["name"] == "get_skill_gap" and gap["job_id"] == second["id"]
    expected = skill_gap(CandidateProfile.model_validate(db.get(Resume, __import__("uuid").UUID(resume_id)).structured_profile),
                         db.get(Job, second["id"]))
    assert [g["skill"] for g in gap["missing_required"]] == [g.skill for g in expected.missing_required]

    r4 = send(client, conv, "Draft a LinkedIn message for that role.").json()
    draft = r4["tool_results"][0]["result"]
    assert r4["tool_calls"][0]["name"] == "draft_outreach" and draft["job_id"] == second["id"]
    assert draft["status"] == "draft_not_sent" and draft["source"] == "llm" and draft["removed_claims"] == []
    turns = [m.turn for m in rows(db, conv)]
    assert turns == sorted(turns) and max(turns) == 4


def test_multiple_tool_calls_in_one_step(client, db, conv, jobs, llm_holder):
    a, b = jobs["intern-py"], jobs["backend-mid"]
    llm_holder.value = FakeLLM(chat_script=[
        calls(("search_jobs", {"query": "backend"})),
        calls(("get_skill_gap", {"job_id": a}), ("get_skill_gap", {"job_id": b})),
        say("Compared both."),
    ])
    body = send(client, conv, "Compare the skill gaps of the first two backend jobs").json()
    gaps = [t for t in body["tool_calls"] if t["name"] == "get_skill_gap"]
    assert [g["args"]["job_id"] for g in gaps] == [a, b] and all(g["ok"] for g in gaps) and {g["iteration"] for g in gaps} == {2}
    tool_rows = [m for m in rows(db, conv) if m.role == "tool"]
    parts = tool_rows[1].model_parts[0]["parts"]
    assert len(parts) == 2  # both responses returned to the model in one turn, in call order
    call_ids = [p["function_call"]["id"] for p in [m for m in rows(db, conv) if m.role == "assistant"][1].model_parts[0]["parts"]]
    assert [p["function_response"]["id"] for p in parts] == call_ids


def test_sequential_calls_across_model_steps(client, conv, jobs, llm_holder):
    def gap_of_top(system, contents):
        top = tool_results(contents, "search_jobs")[0]["result"]["results"][0]["job_id"]
        return calls(("get_skill_gap", {"job_id": top}))

    llm_holder.value = FakeLLM(chat_script=[calls(("search_jobs", {"query": "python"})), gap_of_top, say("Done.")])
    body = send(client, conv, "Find a python job and tell me what I'm missing for the top one").json()
    assert [(t["name"], t["iteration"]) for t in body["tool_calls"]] == [("search_jobs", 1), ("get_skill_gap", 2)]
    assert body["iterations"] == 3


def test_empty_search_results(client, conv, jobs, llm_holder):
    llm_holder.value = FakeLLM(chat_script=[calls(("search_jobs", {"query": "haskell", "technologies": ["haskell"]})),
                                            say("No matching jobs.")])
    body = send(client, conv, "Haskell jobs?").json()
    res = body["tool_results"][0]["result"]
    assert res["results"] == [] and "do not invent" in res["message"] and body["referenced_jobs"] == []


# ------------------------------------------------------------------ errors returned to the model
def test_missing_resume_reported_to_model(client, jobs, llm_holder):
    cid = client.post("/agent/conversations", headers=H1).json()["id"]
    llm_holder.value = fake = FakeLLM(chat_script=[calls(("get_skill_gap", {"job_id": jobs["frontend"]})),
                                                   say("Please upload a resume first.")])
    body = send(client, cid, f"What am I missing for job {jobs['frontend']}?").json()
    tc = body["tool_calls"][0]
    assert not tc["ok"] and "No resume" in tc["error"]
    err = tool_results(fake.chat_calls[1]["contents"], "get_skill_gap")[0]
    assert err["error_type"] == "missing_resume" and "result" not in err


def test_missing_and_unshown_job_ids(client, conv, jobs, llm_holder):
    unshown = jobs["frontend"]
    llm_holder.value = FakeLLM(chat_script=[
        calls(("get_skill_gap", {"job_id": 999999}), ("get_skill_gap", {"job_id": unshown})), say("ok")])
    body = send(client, conv, "Tell me about job 999999").json()  # user typed 999999; never mentioned `unshown`
    missing, guessed = body["tool_calls"]
    assert not missing["ok"] and "does not exist" in missing["error"]
    assert not guessed["ok"] and "has not been shown" in guessed["error"]


def test_invalid_arguments_rejected_before_execution(client, db, conv, jobs, llm_holder):
    llm_holder.value = FakeLLM(chat_script=[
        calls(("search_jobs", {"query": "python", "limit": 50, "bogus": 1}), ("get_skill_gap", {"job_id": "abc"})),
        say("Sorry.")])
    body = send(client, conv, "find jobs").json()
    a, b = body["tool_calls"]
    assert not a["ok"] and "limit" in a["error"] and "bogus" in a["error"]
    assert not b["ok"] and "job_id" in b["error"]
    assert db.scalar(select(func.count()).select_from(SearchSession)) == 0  # never executed


def test_unknown_tool_never_executes(client, conv, llm_holder):
    llm_holder.value = FakeLLM(chat_script=[calls(("__import__('os').system", {"cmd": "rm -rf /"}), ("send_email", {})),
                                            say("I can't do that.")])
    body = send(client, conv, "run something").json()
    assert [t["ok"] for t in body["tool_calls"]] == [False, False]
    assert all("Unknown tool" in t["error"] for t in body["tool_calls"])


def test_iteration_limit_forces_final_answer(client, conv, jobs, llm_holder, monkeypatch):
    monkeypatch.setattr(get_settings(), "agent_max_iterations", 3)
    llm_holder.value = fake = FakeLLM(chat_script=[calls(("search_jobs", {"query": "python"}))] * 3 + [say("Summary of what I found.")])
    body = send(client, conv, "keep searching forever").json()
    assert body["stopped_reason"] == "iteration_limit" and body["iterations"] == 3
    assert body["assistant_message"] == "Summary of what I found."
    assert [c["allow_tools"] for c in fake.chat_calls] == [True, True, True, False]
    # repeated identical calls are served from the turn cache (loop guard)
    assert sum("duplicate" in t["summary"] for t in body["tool_calls"]) == 2


def test_too_many_parallel_calls(client, conv, jobs, llm_holder, monkeypatch):
    monkeypatch.setattr(get_settings(), "agent_max_calls_per_step", 2)
    llm_holder.value = FakeLLM(chat_script=[calls(*[("search_jobs", {"query": f"q{i}"}) for i in range(4)]), say("ok")])
    body = send(client, conv, "search a lot").json()
    assert [t["ok"] for t in body["tool_calls"]] == [True, True, False, False]
    assert len(body["tool_calls"]) == 4  # every call still got a paired response


def test_tool_crash_is_contained(client, db, conv, jobs, llm_holder, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("database exploded: password=hunter2")

    monkeypatch.setattr(retrieval_service, "hybrid_search", boom)
    monkeypatch.setattr("app.tools.search_jobs.hybrid_search", boom)
    llm_holder.value = fake = FakeLLM(chat_script=[calls(("search_jobs", {"query": "python"})), say("Search failed, sorry.")])
    r = send(client, conv, "find python jobs")
    assert r.status_code == 200
    tc = r.json()["tool_calls"][0]
    assert tc["error"].startswith("The tool failed due to an internal error") and "hunter2" not in json.dumps(r.json())
    assert "hunter2" not in json.dumps([c.model_dump(mode="json") for c in fake.chat_calls[1]["contents"]])
    assert db.scalar(select(func.count()).select_from(SearchSession)) == 0


def test_model_error_is_graceful_and_history_stays_replayable(client, db, conv, jobs, llm_holder):
    llm_holder.value = FakeLLM(chat_script=[calls(("search_jobs", {"query": "python"})),
                                            LLMError("Gemini request failed (503): overloaded")])
    body = send(client, conv, "find python jobs").json()
    assert body["stopped_reason"] == "model_error" and "temporarily unavailable" in body["assistant_message"]
    assert body["tool_calls"][0]["ok"]  # the work done before the failure is reported, not hidden
    assert [m.role for m in rows(db, conv)] == ["user", "assistant", "tool", "assistant"]  # ends on a model turn
    llm_holder.value = fake = FakeLLM(chat_script=[say("Back online.")])
    assert send(client, conv, "hello?").json()["assistant_message"] == "Back online."  # lease released
    assert [c.role for c in fake.chat_calls[0]["contents"]] == ["user", "model", "user", "model", "user"]


def test_agent_requires_llm(client, conv):
    r = send(client, conv, "hi")
    assert r.status_code == 503 and r.json()["detail"]["code"] == "llm_unavailable"


def test_concurrent_turn_rejected_and_stale_lease_expires(client, db, conv, llm_holder):
    from sqlalchemy import text

    db.execute(text("UPDATE conversations SET locked_until = now() + interval '60 seconds' WHERE id = :id"), {"id": conv})
    db.commit()
    llm_holder.value = FakeLLM(chat_script=[say("hi")])
    r = send(client, conv, "hello")
    assert r.status_code == 409 and r.json()["detail"]["code"] == "turn_in_progress"
    db.execute(text("UPDATE conversations SET locked_until = now() - interval '1 second' WHERE id = :id"), {"id": conv})
    db.commit()
    assert send(client, conv, "hello").status_code == 200


def test_outreach_fabrications_are_removed(client, conv, jobs, llm_holder):
    job = jobs["backend-mid"]
    llm_holder.value = FakeLLM(
        responses={"OutreachDraft": {"body": "Hi [Recipient name], I'm applying for the Backend Engineer role. "
                                             "I have 10 years of Kubernetes experience. I've built Django services on PostgreSQL. "
                                             "Best, [Your name]"}},
        chat_script=[calls(("draft_outreach", {"job_id": job})), say("Draft ready.")])
    body = send(client, conv, f"Write an email for job #{job}").json()
    d = body["tool_results"][0]["result"]
    assert d["revision_used"] is True  # one revision attempt with the problems listed
    assert any("Kubernetes" in s for s in d["removed_claims"]) and "Kubernetes" not in d["body"]
    assert "Django services on PostgreSQL" in d["body"]
