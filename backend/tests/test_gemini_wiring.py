"""Settings -> client wiring, and pacing on every retry attempt. No network: dummy key,
stubbed transport, no-op sleeps."""

from types import SimpleNamespace

import pytest
from google.genai import errors as genai_errors

from app.core.config import get_settings
from app.services import embedding_service, gemini_retry, llm_service
from app.services.embedding_service import GeminiEmbedder
from app.services.gemini_retry import RetryPolicy, TextRatePacer
from tests.conftest import DIM


@pytest.fixture
def configured(monkeypatch):
    """Settings that look configured. The dummy key is never sent anywhere: these tests only
    construct clients and never call them."""
    s = get_settings()
    for name, value in {"gemini_api_key": "test-key-not-used", "embedding_max_attempts": 7,
                        "llm_max_attempts": 5, "gemini_max_retry_wait_s": 33.0, "gemini_max_504_retries": 2,
                        "embedding_max_texts_per_minute": 40, "embedding_batch_size": 50}.items():
        monkeypatch.setattr(s, name, value)
    monkeypatch.setattr(embedding_service, "_embedder", None)
    monkeypatch.setattr(llm_service, "_llm", None)
    return s


def test_get_embedder_wires_retry_policy_and_pacer(configured):
    emb = embedding_service.get_embedder()
    assert isinstance(emb, GeminiEmbedder)
    assert emb.policy == RetryPolicy(max_attempts=7, max_wait_s=33.0, max_504_retries=2)
    assert isinstance(emb.pacer, TextRatePacer) and emb.pacer.max_per_minute == 40
    assert emb.batch_size == 40  # batches capped at the per-minute budget
    assert emb.model_name == configured.gemini_embedding_model and emb.dim == configured.embedding_dim
    assert embedding_service.get_embedder() is emb  # one shared instance -> one shared pacer


def test_get_llm_wires_retry_policy(configured):
    llm = llm_service.get_llm()
    assert isinstance(llm, llm_service.GeminiLLM)
    assert llm.policy == RetryPolicy(max_attempts=5, max_wait_s=33.0, max_504_retries=2)
    assert llm.model_name == configured.gemini_chat_model
    assert llm_service.get_llm() is llm


def test_clients_are_none_without_key(monkeypatch):
    monkeypatch.setattr(get_settings(), "gemini_api_key", None)
    assert embedding_service.get_embedder() is None and llm_service.get_llm() is None


class RecordingPacer(TextRatePacer):
    def __init__(self):
        super().__init__(90)
        self.acquired: list[int] = []

    def acquire(self, n: int) -> float:
        self.acquired.append(n)
        return 0.0


def test_pacing_is_applied_before_every_retry_attempt(monkeypatch):
    monkeypatch.setattr(gemini_retry.time, "sleep", lambda s: None)
    err = genai_errors.APIError(503, {"error": {"code": 503, "message": "overloaded", "status": "UNAVAILABLE"}})
    calls = {"n": 0}

    def embed_content(*, model, contents, config):
        calls["n"] += 1
        if calls["n"] < 3:
            raise err
        return SimpleNamespace(embeddings=[SimpleNamespace(values=[1.0] + [0.0] * (DIM - 1)) for _ in contents])

    pacer = RecordingPacer()
    emb = GeminiEmbedder("test-key-not-used", "gemini-embedding-001", DIM, batch_size=3, timeout_s=5,
                         policy=RetryPolicy(max_attempts=3), pacer=pacer)
    emb._client = SimpleNamespace(models=SimpleNamespace(embed_content=embed_content))
    emb.embed_documents(["a", "b", "c"])
    assert calls["n"] == 3
    assert pacer.acquired == [3, 3, 3]  # initial request + both retries each counted, by texts
