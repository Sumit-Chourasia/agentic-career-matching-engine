"""Test fixtures.

Tests run against a REAL PostgreSQL + pgvector database (career_test), dropped and recreated
from Alembic migrations once per session -- so every run also proves the migrations work on
a clean database. Rows are truncated between tests.

The only test double is the embedder: ``HashingEmbedder`` is a deterministic feature-hashing
bag-of-words model. It is injected via FastAPI dependency overrides / function arguments,
never wired into production code.
"""

import hashlib
import math
import os
import re

# Must be set before any app module creates the engine.
from app.core.config import get_settings

_settings = get_settings()
os.environ["DATABASE_URL"] = _settings.test_database_url
get_settings.cache_clear()

import pytest  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402

from app.db.session import SessionLocal, engine  # noqa: E402
from app.services.embedding_service import EmbeddingError, get_embedder  # noqa: E402
from app.services.llm_service import LLMError, StructuredResult, Usage, chat_result, get_llm  # noqa: E402

DIM = 768
_TOKEN = re.compile(r"[a-z0-9+#.]+")


class HashingEmbedder:
    """Deterministic test embedder: hashed token counts, L2-normalised."""

    model_name = "test-hashing-embedder"

    def __init__(self) -> None:
        self.calls = 0
        self.texts_embedded = 0

    def _vec(self, text_: str) -> list[float]:
        v = [0.0] * DIM
        for tok in _TOKEN.findall(text_.lower()):
            h = int.from_bytes(hashlib.md5(tok.encode()).digest()[:4], "little")
            v[h % DIM] += 1.0 if (h >> 31) & 1 else -1.0
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        return [x / n for x in v]

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self.calls += 1
        self.texts_embedded += len(texts)
        return [self._vec(t) for t in texts]

    def embed_query(self, text_: str) -> list[float]:
        self.calls += 1
        return self._vec(text_)


class FailingEmbedder(HashingEmbedder):
    model_name = "test-failing-embedder"

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        raise EmbeddingError("simulated provider outage")

    def embed_query(self, text_: str) -> list[float]:
        raise EmbeddingError("simulated provider outage")


def _recreate_test_database(url: str) -> None:
    u = make_url(url)
    admin = create_engine(u.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.execute(text(f'DROP DATABASE IF EXISTS "{u.database}" WITH (FORCE)'))
        conn.execute(text(f'CREATE DATABASE "{u.database}"'))
    admin.dispose()


@pytest.fixture(scope="session", autouse=True)
def _database():
    url = get_settings().database_url
    assert url.endswith("_test"), f"refusing to run tests against non-test database: {url}"
    engine.dispose()
    _recreate_test_database(url)
    cfg = Config(os.path.join(os.path.dirname(__file__), "..", "alembic.ini"))
    cfg.set_main_option("script_location", os.path.join(os.path.dirname(__file__), "..", "alembic"))
    cfg.cmd_opts = type("o", (), {"x": [f"db_url={url}"]})()
    command.upgrade(cfg, "head")
    yield
    engine.dispose()


@pytest.fixture(autouse=True)
def _no_gemini_outside_live_tests(request, monkeypatch):
    """Deterministic tests must never reach Gemini, even when ../.env holds a real key: blank the
    key and drop any cached real clients for every test not marked `live`. Tests that need a
    configured-looking client set a dummy key themselves (no network calls are made)."""
    if request.node.get_closest_marker("live"):
        yield
        return
    from app.services import embedding_service, llm_service

    monkeypatch.setattr(get_settings(), "gemini_api_key", None)
    monkeypatch.setattr(embedding_service, "_embedder", None)
    monkeypatch.setattr(llm_service, "_llm", None)
    yield


@pytest.fixture(autouse=True)
def _clean_tables():
    yield
    with engine.begin() as conn:
        conn.execute(text("TRUNCATE jobs, resumes, resume_matches, conversations, messages, search_sessions RESTART IDENTITY CASCADE"))


@pytest.fixture
def db():
    with SessionLocal() as session:
        yield session


@pytest.fixture
def embedder() -> HashingEmbedder:
    return HashingEmbedder()


class FakeLLM:
    """Deterministic scripted LLM for tests (never used by the app itself).

    `responses` maps a schema class name to either a dict/model or a callable(prompt) -> dict.
    `fail_with` makes every call raise LLMError (simulates outage / exhausted retries).
    Every prompt is recorded so tests can assert what the model was shown."""

    model_name = "fake-llm"

    def __init__(self, responses: dict | None = None, fail_with: str | None = None, chat_script: list | None = None):
        self.responses = responses or {}
        self.fail_with = fail_with
        self.prompts: list[str] = []
        self.systems: list[str] = []
        # chat(): each entry is a types.Content (model turn), a callable(system, contents) ->
        # Content, or an Exception to raise. Every request is recorded for assertions.
        self.chat_script = list(chat_script or [])
        self.chat_calls: list[dict] = []

    def chat(self, *, system, contents, tools, allow_tools=True):
        self.chat_calls.append({"system": system, "contents": [c.model_copy(deep=True) for c in contents],
                                "allow_tools": allow_tools, "tools": tools})
        if self.fail_with:
            raise LLMError(self.fail_with)
        if not self.chat_script:
            raise AssertionError("FakeLLM chat script exhausted")
        step = self.chat_script.pop(0)
        if callable(step):
            step = step(system, contents)
        if isinstance(step, Exception):
            raise step
        usage = Usage(prompt_tokens=800, completion_tokens=60, thinking_tokens=20, total_tokens=880, calls=1, latency_ms=7.0)
        return chat_result(step, usage, "STOP")

    def generate_structured(self, *, system, prompt, schema, temperature=0.1):
        self.systems.append(system)
        self.prompts.append(prompt)
        if self.fail_with:
            raise LLMError(self.fail_with)
        spec = self.responses[schema.__name__]
        data = spec(prompt) if callable(spec) else spec
        value = schema.model_validate(data)
        usage = Usage(prompt_tokens=1200, completion_tokens=300, thinking_tokens=50, total_tokens=1550, calls=1, latency_ms=12.0)
        return StructuredResult(value=value, usage=usage, model=self.model_name, attempts=1)


class Holder:
    """Mutable slot so a test can swap the injected LLM/embedder after the client exists."""

    def __init__(self, value=None):
        self.value = value


@pytest.fixture
def llm_holder() -> Holder:
    return Holder(None)  # default: no LLM configured (production behaviour without a key)


@pytest.fixture
def embedder_holder(embedder) -> Holder:
    return Holder(embedder)


@pytest.fixture
def client(embedder_holder, llm_holder):
    from app.main import app

    app.dependency_overrides[get_embedder] = lambda: embedder_holder.value
    app.dependency_overrides[get_llm] = lambda: llm_holder.value
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()
