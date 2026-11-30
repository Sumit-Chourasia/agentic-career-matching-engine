"""POST /agent/chat must never leave an empty conversation behind when a request fails."""

import pytest
from sqlalchemy import func, select

from app.models.conversation import Conversation, Message
from app.models.resume import Resume
from app.services import agent_service
from app.services.llm_service import LLMError
from tests.agent_utils import say
from tests.conftest import FakeLLM

S1, S2 = "chat-endpoint-session-aaaa", "chat-endpoint-session-bbbb"
H1, H2 = {"X-Session-ID": S1}, {"X-Session-ID": S2}


def counts(db) -> tuple[int, int]:
    db.expire_all()
    return (db.scalar(select(func.count()).select_from(Conversation)),
            db.scalar(select(func.count()).select_from(Message)))


@pytest.fixture
def resume_id(db) -> str:
    r = Resume(session_id=S1, filename="cv.txt", extracted_text="Python developer",
               structured_profile={"programming_languages": [{"name": "Python", "evidence": "Python", "evidence_type": "explicitly_stated"}]},
               extraction_status="succeeded", embedding_status="pending")
    db.add(r)
    db.commit()
    return str(r.id)


def chat(client, headers=H1, **body):
    return client.post("/agent/chat", json=body, headers=headers)


# ------------------------------------------------------------------ failures leave nothing
def test_no_model_configured_creates_no_conversation(client, db, resume_id):
    r = chat(client, message="hi", resume_id=resume_id)  # llm_holder defaults to None
    assert r.status_code == 503 and r.json()["detail"]["code"] == "llm_unavailable"
    assert counts(db) == (0, 0)


def test_foreign_resume_creates_no_conversation(client, db, resume_id, llm_holder):
    llm_holder.value = fake = FakeLLM(chat_script=[say("never")])
    r = chat(client, headers=H2, message="hi", resume_id=resume_id)
    assert r.status_code == 404
    assert counts(db) == (0, 0) and fake.chat_calls == []


def test_invalid_message_creates_no_conversation(client, db, llm_holder):
    llm_holder.value = FakeLLM(chat_script=[say("never")])
    assert chat(client, message="x" * 4001).status_code == 422
    assert chat(client, message="   ").status_code == 422
    assert counts(db) == (0, 0)


def test_turn_conflict_after_creation_is_cleaned_up(client, db, llm_holder, monkeypatch):
    monkeypatch.setattr(agent_service, "acquire_turn_lease", lambda *a, **k: False)
    llm_holder.value = FakeLLM(chat_script=[say("never")])
    r = chat(client, message="hi")
    assert r.status_code == 409 and r.json()["detail"]["code"] == "turn_in_progress"
    assert counts(db) == (0, 0)


def test_internal_error_mid_turn_is_cleaned_up(client, db, llm_holder, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("history unavailable")

    monkeypatch.setattr(agent_service, "history_contents", boom)  # fails after the user row is saved
    llm_holder.value = FakeLLM(chat_script=[say("never")])
    r = chat(client, message="hi")
    assert r.status_code == 500
    assert counts(db) == (0, 0)  # the conversation and its partial user message are both gone


# ------------------------------------------------------------------ success paths unchanged
def test_successful_chat_persists_conversation(client, db, resume_id, llm_holder):
    llm_holder.value = FakeLLM(chat_script=[say("Hello!"), say("Again.")])
    first = chat(client, message="hi", resume_id=resume_id)
    assert first.status_code == 200 and first.json()["assistant_message"] == "Hello!"
    cid = first.json()["conversation_id"]
    assert counts(db) == (1, 2)
    conv = db.get(Conversation, __import__("uuid").UUID(cid))
    assert str(conv.resume_id) == resume_id and conv.session_id == S1
    again = chat(client, message="more", conversation_id=cid)
    assert again.status_code == 200 and again.json()["conversation_id"] == cid
    assert counts(db) == (1, 4)


def test_failure_on_existing_conversation_never_deletes_it(client, db, llm_holder):
    llm_holder.value = FakeLLM(chat_script=[say("Hello!")])
    cid = chat(client, message="hi").json()["conversation_id"]
    llm_holder.value = None  # model becomes unavailable
    assert chat(client, message="still there?", conversation_id=cid).status_code == 503
    assert counts(db) == (1, 2)


def test_model_error_reply_keeps_new_conversation(client, db, llm_holder):
    """A model outage is a handled 200 reply with a persisted notice, not a failed request."""
    llm_holder.value = FakeLLM(chat_script=[LLMError("Gemini request failed (503): overloaded", code=503, transient=True)])
    r = chat(client, message="hi")
    assert r.status_code == 200 and r.json()["stopped_reason"] == "model_error"
    assert counts(db) == (1, 2)  # user message + model-error notice
