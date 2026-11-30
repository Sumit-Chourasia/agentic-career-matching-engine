"""Phase 5A.1 backend API readiness: G1 outreach endpoint, G2 single-job match, G3 OpenAPI
accuracy and error schemas, G4 CORS exposure of X-Request-ID. Deterministic: hashing embedder,
scripted FakeLLM, no network."""

import json
import uuid
from pathlib import Path

import pytest
from pydantic import TypeAdapter
from sqlalchemy import func, select

from app.core.config import get_settings
from app.models.conversation import Conversation, Message
from app.models.job import Job
from app.models.resume import Resume
from app.schemas.common import ErrorResponse, InternalErrorResponse
from app.schemas.matching import SingleJobMatchResponse
from app.schemas.outreach import OutreachDraftOut
from app.services.ingestion_service import ingest_jobs
from app.services.llm_service import LLMError
from tests.conftest import FakeLLM
from tests.test_ingestion import make_job

ROOT = Path(__file__).resolve().parents[1]
S1, S2 = "readiness-session-aaaaaaaaaa", "readiness-session-bbbbbbbbbb"
H1, H2 = {"X-Session-ID": S1}, {"X-Session-ID": S2}
COMPARED = ("match_score", "components", "matched_required_skills", "matched_preferred_skills",
            "partial_skills", "missing_required_skills", "missing_preferred_skills")


@pytest.fixture
def seeded(db, embedder):
    jobs = json.loads((ROOT / "data" / "seed_jobs.json").read_text(encoding="utf-8"))
    assert ingest_jobs(db, jobs, embedder).inserted == len(jobs)


def upload(client, name="backend_engineer.txt", headers=H1) -> dict:
    data = (ROOT / "data" / "sample_resumes" / name).read_bytes()
    r = client.post("/resumes/upload", files={"file": (name, data, "text/plain")}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


def failed_resume(db) -> str:
    r = Resume(session_id=S1, filename="cv.txt", extracted_text="x", extraction_status="failed",
               embedding_status="pending", structured_profile=None)
    db.add(r)
    db.commit()
    return str(r.id)


def counts(db):
    db.expire_all()
    return (db.scalar(select(func.count()).select_from(Conversation)),
            db.scalar(select(func.count()).select_from(Message)))


# ====================================================================== G2: single-job match
def _search_results(client, resume_id) -> list[dict]:
    r = client.post("/jobs/search", json={"resume_id": resume_id, "page_size": 50}, headers=H1)
    assert r.status_code == 200, r.text
    return r.json()


def test_single_job_match_equals_search_semantic(client, seeded):
    rid = upload(client)["id"]
    search = _search_results(client, rid)
    assert search["mode"] == "semantic"
    for res in search["results"][:10]:
        single = client.post(f"/resumes/{rid}/jobs/{res['job']['id']}/match", headers=H1)
        assert single.status_code == 200, single.text
        body = single.json()
        assert body["query_basis"] == "resume_embedding" and body["explanation_source"] == "deterministic"
        for field in COMPARED:
            assert body["result"][field] == res[field], (res["job"]["id"], field)


def test_single_job_match_equals_search_without_embedding(client, seeded, embedder_holder):
    embedder_holder.value = None  # no embedding service: resume has no vector
    rid = upload(client)["id"]
    search = _search_results(client, rid)
    assert search["mode"] == "filter_only"
    for res in search["results"][:5]:
        body = client.post(f"/resumes/{rid}/jobs/{res['job']['id']}/match", headers=H1).json()
        assert body["query_basis"] == "none"
        assert body["result"]["components"]["semantic"]["status"] == "unavailable"
        assert any("semantic relevance was not scored" in w for w in body["warnings"])
        for field in COMPARED:
            assert body["result"][field] == res[field], (res["job"]["id"], field)


def test_job_without_embedding_is_scored_unknown_not_zero(client, db, seeded):
    rid = upload(client)["id"]
    ingest_jobs(db, [make_job("no-vector", required_skills=["python", "fastapi"])], None)
    job_id = db.scalar(select(Job.id).where(Job.external_id == "no-vector"))
    body = client.post(f"/resumes/{rid}/jobs/{job_id}/match", headers=H1).json()
    sem = body["result"]["components"]["semantic"]
    assert sem["status"] == "unknown" and sem["score"] is None and sem["contribution"] > 0  # neutral prior
    assert any("no embedding yet" in w for w in body["warnings"])


def test_single_match_deterministic_by_default_makes_no_llm_call(client, seeded, llm_holder):
    rid = upload(client)["id"]
    llm_holder.value = fake = FakeLLM()  # any call would fail the test (no scripted responses)
    job_id = _search_results(client, rid)["results"][0]["job"]["id"]
    body = client.post(f"/resumes/{rid}/jobs/{job_id}/match", headers=H1).json()
    assert body["explanation_source"] == "deterministic" and body["usage"] is None
    assert fake.prompts == [] and fake.chat_calls == []
    r = body["result"]
    assert r["why_relevant"] or r["concerns"]
    assert all(e["quote"] is None or e["quote"] for e in r["resume_evidence"])


def test_single_match_llm_explanations_never_change_scores(client, seeded, llm_holder):
    rid = upload(client)["id"]
    job_id = _search_results(client, rid)["results"][0]["job"]["id"]
    plain = client.post(f"/resumes/{rid}/jobs/{job_id}/match", headers=H1).json()
    llm_holder.value = FakeLLM({"MatchExplanations": {"items": [
        {"job_id": job_id, "why_relevant": ["Your FastAPI work matches."], "concerns": [], "preparation_topics": ["Kafka basics"]}]}})
    explained = client.post(f"/resumes/{rid}/jobs/{job_id}/match", json={"explain": True}, headers=H1).json()
    assert explained["explanation_source"] == "llm" and explained["usage"]["total_tokens"] == 1550
    assert explained["result"]["why_relevant"] == ["Your FastAPI work matches."]
    for field in COMPARED:
        assert explained["result"][field] == plain["result"][field]


def test_single_match_explain_falls_back_visibly(client, seeded, llm_holder):
    rid = upload(client)["id"]
    job_id = _search_results(client, rid)["results"][0]["job"]["id"]
    body = client.post(f"/resumes/{rid}/jobs/{job_id}/match", json={"explain": True}, headers=H1).json()
    assert body["explanation_source"] == "deterministic"
    assert any("not configured" in w for w in body["warnings"])  # no model at all
    llm_holder.value = FakeLLM(fail_with="Gemini request failed (503): overloaded")
    body = client.post(f"/resumes/{rid}/jobs/{job_id}/match", json={"explain": True}, headers=H1).json()
    assert body["explanation_source"] == "deterministic"
    assert any("AI explanations unavailable" in w for w in body["warnings"])
    SingleJobMatchResponse.model_validate(body)


def test_single_match_errors_and_ownership(client, db, seeded):
    rid = upload(client)["id"]
    job_id = db.scalar(select(Job.id).limit(1))
    url = f"/resumes/{rid}/jobs/{job_id}/match"
    assert client.post(url).status_code == 401
    assert client.post(url, headers=H2).status_code == 404  # another session's resume
    assert client.post(f"/resumes/{rid}/jobs/999999/match", headers=H1).status_code == 404
    assert client.post(f"/resumes/{failed_resume(db)}/jobs/{job_id}/match", headers=H1).status_code == 409
    assert client.post(url, json={"explain": True, "extra": 1}, headers=H1).status_code == 422
    assert client.post(f"/resumes/{rid}/jobs/not-a-number/match", headers=H1).status_code == 422


# ====================================================================== G1: outreach endpoint
def test_outreach_template_without_model(client, db, seeded):
    rid = upload(client)["id"]
    job_id = _search_results(client, rid)["results"][0]["job"]["id"]
    r = client.post(f"/resumes/{rid}/jobs/{job_id}/outreach", headers=H1)
    assert r.status_code == 200, r.text
    d = OutreachDraftOut.model_validate(r.json())
    assert d.source == "template" and d.status == "draft_not_sent" and d.message_type == "linkedin"
    assert d.subject is None and "[Recipient name]" in d.body and "[Your name]" in d.body
    assert d.job_id == job_id and d.grounded_on.matched_skills
    email = client.post(f"/resumes/{rid}/jobs/{job_id}/outreach", headers=H1,
                        json={"message_type": "email", "tone": "concise", "recipient_name": "Dana"}).json()
    assert email["subject"] and email["body"].startswith("Hi Dana,")
    assert counts(db) == (0, 0)  # nothing sent, nothing stored, no conversation created


def test_outreach_with_model_reuses_fact_checking(client, seeded, llm_holder):
    rid = upload(client)["id"]
    job_id = _search_results(client, rid)["results"][0]["job"]["id"]
    llm_holder.value = FakeLLM({"OutreachDraft": {
        "body": "Hi [Recipient name], I'm interested in this role. I have 12 years of Kubernetes experience. "
                "I've built Python APIs with FastAPI. Best, [Your name]"}})
    d = client.post(f"/resumes/{rid}/jobs/{job_id}/outreach", headers=H1, json={"tone": "friendly"}).json()
    assert d["source"] == "llm" and d["revision_used"] is True
    assert any("Kubernetes" in c for c in d["removed_claims"]) and "Kubernetes" not in d["body"]
    assert "FastAPI" in d["body"] and d["usage"]["total_tokens"] > 0


@pytest.mark.parametrize(("exc", "status", "code"), [
    (LLMError("Gemini request failed (503): overloaded", code=503, transient=True), 503, "llm_unavailable"),
    (LLMError("model output failed schema validation", transient=False), 502, "llm_error"),
])
def test_outreach_model_failures_map_to_typed_errors(client, seeded, llm_holder, exc, status, code):
    rid = upload(client)["id"]
    job_id = _search_results(client, rid)["results"][0]["job"]["id"]
    llm_holder.value = FakeLLM()
    llm_holder.value.generate_structured = lambda **kw: (_ for _ in ()).throw(exc)
    r = client.post(f"/resumes/{rid}/jobs/{job_id}/outreach", headers=H1)
    assert r.status_code == status
    err = ErrorResponse.model_validate(r.json())
    assert err.detail.code == code and "Gemini" not in err.detail.message  # no upstream details leaked


def test_outreach_errors_and_ownership(client, db, seeded):
    rid = upload(client)["id"]
    job_id = db.scalar(select(Job.id).limit(1))
    url = f"/resumes/{rid}/jobs/{job_id}/outreach"
    assert client.post(url).status_code == 401
    assert client.post(url, headers=H2).status_code == 404
    assert client.post(f"/resumes/{rid}/jobs/999999/outreach", headers=H1).status_code == 404
    assert client.post(f"/resumes/{failed_resume(db)}/jobs/{job_id}/outreach", headers=H1).status_code == 409
    for bad in ({"tone": "angry"}, {"message_type": "sms"}, {"recipient_name": "x" * 101}, {"send": True}):
        assert client.post(url, json=bad, headers=H1).status_code == 422, bad


# ====================================================================== G3: OpenAPI + error schemas
SESSION_ROUTES = [("post", "/resumes/upload"), ("get", "/resumes"), ("get", "/resumes/{resume_id}"),
                  ("delete", "/resumes/{resume_id}"), ("get", "/resumes/{resume_id}/profile"),
                  ("post", "/resumes/{resume_id}/extract"), ("post", "/resumes/{resume_id}/embedding"),
                  ("post", "/resumes/{resume_id}/match"), ("get", "/resumes/{resume_id}/matches"),
                  ("get", "/resumes/{resume_id}/jobs/{job_id}/skill-gap"),
                  ("post", "/resumes/{resume_id}/jobs/{job_id}/match"),
                  ("post", "/resumes/{resume_id}/jobs/{job_id}/outreach"),
                  ("post", "/agent/conversations"), ("get", "/agent/conversations"),
                  ("get", "/agent/conversations/{conversation_id}"), ("delete", "/agent/conversations/{conversation_id}"),
                  ("get", "/agent/conversations/{conversation_id}/messages"),
                  ("post", "/agent/conversations/{conversation_id}/messages"), ("post", "/agent/chat")]


@pytest.fixture
def spec(client):
    return client.get("/openapi.json").json()


def _session_param(op):
    return next(p for p in op["parameters"] if p["name"] == "x-session-id")


def test_openapi_session_header_matches_runtime(spec):
    for method, path in SESSION_ROUTES:
        p = _session_param(spec["paths"][path][method])
        assert p["required"] is True, (method, path)
        assert p["schema"]["pattern"] == "^[A-Za-z0-9_-]{16,64}$"
    search = _session_param(spec["paths"]["/jobs/search"]["post"])
    assert search["required"] is False and "resume_id" in search["description"]


def test_openapi_documents_error_responses(spec):
    ref = "#/components/schemas/ErrorResponse"
    for method, path in SESSION_ROUTES:
        op = spec["paths"][path][method]
        assert op["responses"]["401"]["content"]["application/json"]["schema"]["$ref"] == ref, (method, path)
        assert op["responses"]["500"]["content"]["application/json"]["schema"]["$ref"].endswith("InternalErrorResponse")
    outreach = spec["paths"]["/resumes/{resume_id}/jobs/{job_id}/outreach"]["post"]["responses"]
    assert {"401", "404", "409", "502", "503"} <= set(outreach)
    upload_422 = spec["paths"]["/resumes/upload"]["post"]["responses"]["422"]["content"]["application/json"]["schema"]
    assert {s["$ref"].split("/")[-1] for s in upload_422["anyOf"]} == {"ErrorResponse", "HTTPValidationError"}
    assert {"ErrorResponse", "ErrorDetail", "InternalErrorResponse"} <= set(spec["components"]["schemas"])


def test_openapi_responses_are_typed(spec):
    def ok_ref(method, path, code="200"):
        return spec["paths"][path][method]["responses"][code]["content"]["application/json"]["schema"].get("$ref", "")

    assert ok_ref("get", "/jobs").endswith("JobListResponse")
    assert ok_ref("get", "/jobs/{job_id}").endswith("JobOut")
    assert ok_ref("get", "/resumes/{resume_id}/profile").endswith("ProfileResponse")
    assert ok_ref("get", "/health").endswith("HealthResponse") and ok_ref("get", "/health", "503").endswith("HealthResponse")
    assert ok_ref("post", "/resumes/{resume_id}/jobs/{job_id}/match").endswith("SingleJobMatchResponse")
    assert ok_ref("post", "/resumes/{resume_id}/jobs/{job_id}/outreach").endswith("OutreachDraftOut")
    for path, req in [("/resumes/{resume_id}/jobs/{job_id}/match", "SingleJobMatchRequest"),
                      ("/resumes/{resume_id}/jobs/{job_id}/outreach", "OutreachRequest")]:
        body = spec["paths"][path]["post"]["requestBody"]["content"]["application/json"]["schema"]
        assert req in json.dumps(body)
    upload_body = spec["paths"]["/resumes/upload"]["post"]["requestBody"]["content"]
    assert "multipart/form-data" in upload_body
    profile_props = spec["components"]["schemas"]["ProfileResponse"]["properties"]
    assert profile_props["profile"]["$ref"].endswith("CandidateProfile")


def test_error_bodies_match_documented_schemas(client, db, seeded):
    rid = upload(client)["id"]
    assert client.get("/resumes").status_code == 401  # runtime still 401, not 422
    ErrorResponse.model_validate(client.get("/resumes").json())
    ErrorResponse.model_validate(client.get(f"/resumes/{rid}", headers=H2).json())  # 404
    ErrorResponse.model_validate(client.get(f"/resumes/{failed_resume(db)}/profile", headers=H1).json())  # 409
    cid = client.post("/agent/conversations", headers=H1).json()["id"]
    r = client.post(f"/agent/conversations/{cid}/messages", json={"message": "hi"}, headers=H1)  # no model -> 503
    assert r.status_code == 503 and ErrorResponse.model_validate(r.json()).detail.code == "llm_unavailable"
    rej = client.post("/resumes/upload", files={"file": ("a.pdf", b"not a pdf at all", "application/pdf")}, headers=H1)
    assert rej.status_code == 422 and ErrorResponse.model_validate(rej.json()).detail.code == "type_mismatch"
    val = client.post("/jobs/search", json={"page_size": 999})
    assert val.status_code == 422 and isinstance(val.json()["detail"], list)


def test_typed_list_and_profile_payloads(client, seeded):
    page = client.get("/jobs?limit=3").json()
    assert set(page) == {"total", "items"} and len(page["items"]) == 3 and page["total"] == 220
    rid = upload(client)["id"]
    prof = client.get(f"/resumes/{rid}/profile", headers=H1).json()
    assert set(prof) == {"resume_id", "extraction_method", "model", "warnings", "profile"}
    assert prof["extraction_method"] == "rule_based"
    TypeAdapter(dict).validate_python(prof["profile"])


# ====================================================================== G4: CORS
def origin() -> str:
    return get_settings().cors_origins[0]


def test_cors_exposes_request_id_to_allowed_origins(client, seeded):
    r = client.get("/jobs?limit=1", headers={"Origin": origin()})
    assert r.headers["access-control-allow-origin"] == origin()
    assert "x-request-id" in r.headers["access-control-expose-headers"].lower()
    assert len(r.headers["x-request-id"]) == 12


def test_cors_restrictions_unchanged(client):
    evil = client.get("/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in evil.headers
    pre = client.options("/agent/chat", headers={"Origin": origin(), "Access-Control-Request-Method": "POST",
                                                 "Access-Control-Request-Headers": "X-Session-ID, Content-Type"})
    assert pre.status_code == 200 and pre.headers["access-control-allow-origin"] == origin()
    put = client.options("/agent/chat", headers={"Origin": origin(), "Access-Control-Request-Method": "PUT"})
    assert put.status_code == 400  # method still not allowed
    hdr = client.options("/agent/chat", headers={"Origin": origin(), "Access-Control-Request-Method": "POST",
                                                 "Access-Control-Request-Headers": "Authorization"})
    assert hdr.status_code == 400  # header allow-list unchanged


def test_500_responses_are_readable_cross_origin(client, db, seeded, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("unexpected")

    monkeypatch.setattr("app.api.routes.jobs.job_out", boom)
    job_id = db.scalar(select(Job.id).limit(1))
    r = client.get(f"/jobs/{job_id}", headers={"Origin": origin()})
    assert r.status_code == 500
    assert r.headers["access-control-allow-origin"] == origin()  # previously missing on 500s
    body = InternalErrorResponse.model_validate(r.json())
    assert body.request_id == r.headers["x-request-id"]
    assert "unexpected" not in r.text  # no internal detail leaked


def test_request_ids_are_unique(client):
    ids = {client.get("/health").headers["x-request-id"] for _ in range(5)}
    assert len(ids) == 5 and all(uuid.UUID(int=int(i, 16)) for i in ids)
