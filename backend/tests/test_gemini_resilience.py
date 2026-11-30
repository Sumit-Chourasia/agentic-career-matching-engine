"""Retry delays, pacing, partial embedding batches, the live embedding cache and the live skip
policy. Deterministic: stubbed transports, fake clocks, no network."""

import json
import math
import random
from email.utils import format_datetime
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import httpx
import pytest
from google.genai import errors as genai_errors
from sqlalchemy import func, select

from app.models.job import Job
from app.services import gemini_retry
from app.services.embedding_service import EmbeddingError, GeminiEmbedder
from app.services.gemini_retry import (
    GeminiError,
    RetryPolicy,
    TextRatePacer,
    backoff_delay,
    call_with_retries,
    server_retry_delay,
)
from app.services.ingestion_service import ingest_jobs
from app.services.llm_service import LLMError
from tests.conftest import DIM, FakeLLM, HashingEmbedder
from tests.live_support import CachingEmbedder, EmbeddingCache, skip_if_transient, skip_reason, text_key
from tests.test_ingestion import make_job


def api_error(code: int, retry_delay: str | None = None, headers: dict | None = None) -> genai_errors.APIError:
    details = [{"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": retry_delay}] if retry_delay else []
    body = {"error": {"code": code, "message": f"http {code}", "status": "X", "details": details}}
    response = SimpleNamespace(headers=httpx.Headers(headers or {}))
    return genai_errors.APIError(code, body, response)


class Script:
    def __init__(self, steps):
        self.steps = list(steps)
        self.calls = 0

    def __call__(self):
        self.calls += 1
        step = self.steps.pop(0)
        if isinstance(step, BaseException):
            raise step
        return step


def run(steps, **policy):
    sleeps: list[float] = []
    fn = Script(steps)
    try:
        out = call_with_retries(fn, policy=RetryPolicy(**policy), error_cls=LLMError, op="test", sleep=sleeps.append)
        return out, fn.calls, sleeps, None
    except LLMError as exc:
        return None, fn.calls, sleeps, exc


# ------------------------------------------------------------------ retry-delay parsing
def test_server_retry_delay_from_retryinfo_and_headers():
    assert server_retry_delay(api_error(429, "37s")) == 37.0
    assert server_retry_delay(api_error(429, "1.5s")) == 1.5
    assert server_retry_delay(api_error(429, headers={"Retry-After": "12"})) == 12.0
    future = format_datetime(datetime.now(UTC) + timedelta(seconds=30), usegmt=True)
    assert 25 <= server_retry_delay(api_error(503, headers={"Retry-After": future})) <= 31
    assert server_retry_delay(api_error(503)) is None
    assert server_retry_delay(api_error(429, "soon")) is None  # malformed -> ignored, backoff used


def test_backoff_has_bounded_jitter():
    p = RetryPolicy(base_delay_s=1, max_backoff_s=8, jitter=0.25)
    rng = random.Random(0)
    for attempt, base in [(1, 1), (2, 2), (3, 4), (4, 8), (6, 8)]:
        d = backoff_delay(attempt, p, rng)
        assert base <= d <= base * 1.25


# ------------------------------------------------------------------ retry behaviour
def test_server_delay_is_honoured():
    out, calls, sleeps, err = run([api_error(429, "7s"), "ok"], max_attempts=3)
    assert out == "ok" and calls == 2 and sleeps == [7.0]


def test_server_delay_above_cap_fails_fast():
    out, calls, sleeps, err = run([api_error(429, "300s"), "never"], max_attempts=4, max_wait_s=60)
    assert calls == 1 and sleeps == [] and err.transient and err.code == 429 and err.retry_after == 300.0


def test_exhausted_transient_retries_are_marked_transient():
    out, calls, sleeps, err = run([api_error(503)] * 3, max_attempts=3)
    assert calls == 3 and len(sleeps) == 2 and err.transient and err.code == 503


def test_504_retried_at_most_once():
    out, calls, sleeps, err = run([api_error(504)] * 5, max_attempts=5, max_504_retries=1)
    assert calls == 2 and err.code == 504 and err.transient


@pytest.mark.parametrize("code", [400, 401, 403, 404])
def test_permanent_errors_are_not_retried(code):
    out, calls, sleeps, err = run([api_error(code), "never"], max_attempts=4)
    assert calls == 1 and sleeps == [] and err.code == code and err.transient is False


def test_network_timeouts_are_transient():
    out, calls, sleeps, err = run([httpx.ReadTimeout("slow"), httpx.ConnectError("down"), "ok"], max_attempts=3)
    assert out == "ok" and calls == 3
    out, calls, sleeps, err = run([httpx.ReadTimeout("slow")] * 2, max_attempts=2)
    assert err.transient and err.code is None


def test_unexpected_exceptions_fail_immediately():
    out, calls, sleeps, err = run([ValueError("bad arg"), "never"], max_attempts=4)
    assert calls == 1 and err.transient is False and "ValueError" in str(err)


# ------------------------------------------------------------------ pacing
class FakeClock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.t += s


def test_pacer_sliding_window():
    clock = FakeClock()
    pacer = TextRatePacer(90, clock=clock, sleep=clock.sleep)
    assert pacer.acquire(50) == 0
    clock.t += 10
    assert pacer.acquire(40) == 0  # 90 in window
    waited = pacer.acquire(50)  # must wait until the first 50 leave the window (t0 + 60)
    assert 49.9 <= waited <= 50.1
    assert pacer.acquire(1) > 0  # 40 + 50 still in window
    with pytest.raises(ValueError):
        pacer.acquire(91)
    assert TextRatePacer(0).acquire(10_000) == 0  # disabled


def test_embedder_batches_never_exceed_pacing_budget():
    emb = GeminiEmbedder("k", "m", DIM, batch_size=100, timeout_s=5, pacer=TextRatePacer(30))
    assert emb.batch_size == 30


# ------------------------------------------------------------------ partial embedding batches
def unit_vec(i: int) -> list[float]:
    v = [0.0] * DIM
    v[i % DIM] = 1.0
    return v


class StubEmbedModels:
    """embed_content stub: succeeds for the first `ok_batches` calls, then raises `error`."""

    def __init__(self, ok_batches: int, error: Exception):
        self.ok, self.error, self.calls = ok_batches, error, 0

    def embed_content(self, *, model, contents, config):
        self.calls += 1
        if self.calls > self.ok:
            raise self.error
        return SimpleNamespace(embeddings=[SimpleNamespace(values=unit_vec(i)) for i, _ in enumerate(contents)])


def stub_embedder(ok_batches: int, error: Exception, batch_size: int = 2) -> GeminiEmbedder:
    emb = GeminiEmbedder("k", "gemini-embedding-001", DIM, batch_size=batch_size, timeout_s=5,
                         policy=RetryPolicy(max_attempts=1))
    emb._client = SimpleNamespace(models=StubEmbedModels(ok_batches, error))
    return emb


def test_failed_batch_returns_completed_vectors():
    emb = stub_embedder(ok_batches=2, error=api_error(429))
    with pytest.raises(EmbeddingError) as exc:
        emb.embed_documents([f"t{i}" for i in range(7)])
    assert len(exc.value.completed) == 4 and exc.value.code == 429 and exc.value.transient


def test_ingest_persists_successful_batches_and_resumes_only_pending(db):
    jobs = [make_job(f"p{i}", description=f"Role number {i} building Python APIs with FastAPI.") for i in range(5)]
    stats = ingest_jobs(db, jobs, stub_embedder(ok_batches=1, error=api_error(429)))  # batch 1 of 3 succeeds
    assert (stats.inserted, stats.embedded, stats.embedding_pending) == (5, 2, 3)
    assert "429" in stats.embedding_error
    embedded = dict(db.execute(select(Job.external_id, Job.embedding_model).where(Job.embedding.is_not(None))).all())
    assert set(embedded) == {"p0", "p1"}  # the paid-for batch was kept
    before = {e: list(v) for e, v in db.execute(select(Job.external_id, Job.embedding).where(Job.embedding.is_not(None)))}

    resume = HashingEmbedder()
    resume.model_name = "gemini-embedding-001"  # same model -> existing vectors stay valid
    again = ingest_jobs(db, jobs, resume)
    assert again.unchanged == 5 and again.embedded == 3 and resume.texts_embedded == 3  # only the pending ones
    db.expire_all()
    after = {e: list(v) for e, v in db.execute(select(Job.external_id, Job.embedding).where(Job.external_id.in_(["p0", "p1"])))}
    assert after == before  # successful vectors untouched
    assert db.scalar(select(func.count()).where(Job.embedding.is_(None))) == 0


def test_seed_stops_calling_the_api_after_an_embedding_failure(monkeypatch):
    from scripts import seed

    failing = stub_embedder(ok_batches=0, error=api_error(429))
    monkeypatch.setattr(seed, "get_embedder", lambda: failing)
    assert seed.main(batch_size=100) == 0
    assert failing._client.models.calls == 1  # one failed request, then no more API calls
    from app.db.session import SessionLocal

    with SessionLocal() as s:
        assert s.scalar(select(func.count()).select_from(Job)) == 220  # all jobs still stored


# ------------------------------------------------------------------ embedding cache
def tvec(seed: int) -> list[float]:
    rng = random.Random(seed)
    v = [rng.gauss(0, 1) for _ in range(DIM)]
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


class CountingInner:
    model_name, dim = "gemini-embedding-001", DIM

    def __init__(self, fail_after: int | None = None):
        self.texts, self.queries, self.fail_after = 0, 0, fail_after

    def embed_documents(self, texts):
        out = []
        for t in texts:
            if self.fail_after is not None and self.texts >= self.fail_after:
                raise EmbeddingError("Gemini embedding failed (429): quota", completed=out, code=429, transient=True)
            self.texts += 1
            out.append(tvec(hash(t) % 10_000))
        return out

    def embed_query(self, text):
        self.queries += 1
        return tvec(1)


JOB_TEXTS = [f"Title: Job {i}\nCompany: Acme\nBuild things {i}" for i in range(4)]


def test_cache_hits_misses_and_round_trip(tmp_path):
    path = tmp_path / "c.json"
    inner = CountingInner()
    c1 = CachingEmbedder(inner, EmbeddingCache.load(path, DIM))
    v1 = c1.embed_documents(JOB_TEXTS)
    assert (c1.cache_hits, c1.gemini_texts, inner.texts) == (0, 4, 4)
    c2 = CachingEmbedder(inner, EmbeddingCache.load(path, DIM))  # new process reading the file
    assert c2.embed_documents(JOB_TEXTS) == v1 and (c2.cache_hits, c2.gemini_texts, inner.texts) == (4, 0, 4)
    assert c2.source_report()["from_cache"] == 4
    assert not list(tmp_path.glob(".tmp-*"))  # atomic write left no temp files


def test_cache_key_includes_model_and_dims(tmp_path):
    k = text_key("gemini-embedding-001", 768, "Title: x")
    assert k != text_key("gemini-embedding-2", 768, "Title: x") != text_key("gemini-embedding-001", 1536, "Title: x")
    path = tmp_path / "c.json"
    CachingEmbedder(CountingInner(), EmbeddingCache.load(path, DIM)).embed_documents(JOB_TEXTS[:1])
    other = CountingInner()
    other.model_name = "gemini-embedding-2"
    c = CachingEmbedder(other, EmbeddingCache.load(path, DIM))
    c.embed_documents(JOB_TEXTS[:1])
    assert c.cache_hits == 0 and other.texts == 1  # a different model never reuses vectors


def test_invalid_cache_entries_are_dropped_on_load(tmp_path):
    path = tmp_path / "c.json"
    good = tvec(5)
    path.write_text(json.dumps({"version": 1, "entries": {
        text_key("m", DIM, "Title: good"): good,
        text_key("m", DIM, "Title: short"): good[:10],
        text_key("m", DIM, "Title: nan"): [float("nan")] * DIM,
        text_key("m", DIM, "Title: unnormalised"): [1.0] * DIM,
        "garbage-key": good,
    }}), encoding="utf-8")
    cache = EmbeddingCache.load(path, DIM)
    assert list(cache.entries) == [text_key("m", DIM, "Title: good")] and cache.invalid_dropped == 4


@pytest.mark.parametrize("content", ["{not json", '{"version": 99, "entries": {}}', '["a list"]'])
def test_corrupted_cache_is_moved_aside_and_rebuilt(tmp_path, content):
    path = tmp_path / "c.json"
    path.write_text(content, encoding="utf-8")
    cache = EmbeddingCache.load(path, DIM)
    assert cache.recovered_from_corruption and cache.entries == {} and not path.exists()
    assert len(list(tmp_path.glob("c.json.corrupt-*"))) == 1
    CachingEmbedder(CountingInner(), cache).embed_documents(JOB_TEXTS[:1])
    assert EmbeddingCache.load(path, DIM).entries  # a valid file was written again


def test_refresh_ignores_cache_once_per_session(tmp_path, monkeypatch):
    from tests import live_support

    monkeypatch.setattr(live_support, "_FRESH_THIS_SESSION", set())
    path = tmp_path / "c.json"
    CachingEmbedder(CountingInner(), EmbeddingCache.load(path, DIM)).embed_documents(JOB_TEXTS)
    inner = CountingInner()
    live_support._FRESH_THIS_SESSION.clear()  # simulate a new pytest session
    fresh = CachingEmbedder(inner, EmbeddingCache.load(path, DIM), refresh=True)
    fresh.embed_documents(JOB_TEXTS)
    assert inner.texts == 4 and fresh.cache_hits == 0  # re-fetched despite cached entries
    again = CachingEmbedder(inner, EmbeddingCache.load(path, DIM), refresh=True)
    again.embed_documents(JOB_TEXTS)
    assert inner.texts == 4 and again.cache_hits == 4  # same session: fresh vectors reused


def test_cache_keeps_partial_progress_and_reraises(tmp_path):
    path = tmp_path / "c.json"
    c = CachingEmbedder(CountingInner(fail_after=2), EmbeddingCache.load(path, DIM))
    with pytest.raises(EmbeddingError) as exc:
        c.embed_documents(JOB_TEXTS)
    assert len(exc.value.completed) == 2 and exc.value.code == 429 and exc.value.transient
    assert len(EmbeddingCache.load(path, DIM).entries) == 2  # successful vectors persisted


def test_cache_refuses_non_job_text_and_never_caches_queries(tmp_path):
    inner = CountingInner()
    c = CachingEmbedder(inner, EmbeddingCache.load(tmp_path / "c.json", DIM))
    with pytest.raises(ValueError):
        c.embed_documents(["Jordan Avery, jordan@example.com, Python developer"])  # resume-like text
    c.embed_query("python jobs")
    c.embed_query("python jobs")
    assert inner.queries == 2 and not (tmp_path / "c.json").exists()


# ------------------------------------------------------------------ live skip policy
@pytest.mark.parametrize(("code", "reason"), [
    (429, "NOT VERIFIED: Gemini embedding quota exceeded (429)"),
    (503, "NOT VERIFIED: Gemini embedding temporarily unavailable (503)"),
    (504, "NOT VERIFIED: Gemini embedding deadline exceeded (504)"),
    (None, "NOT VERIFIED: Gemini embedding network timeout"),
])
def test_transient_failures_skip_with_explicit_reason(code, reason):
    exc = EmbeddingError("x", code=code, transient=True)
    assert skip_reason(exc, "embedding") == reason
    with pytest.raises(pytest.skip.Exception, match="NOT VERIFIED"):
        with skip_if_transient("embedding"):
            raise exc


@pytest.mark.parametrize("exc", [
    LLMError("bad key", code=400, transient=False), LLMError("no such model", code=404, transient=False),
    LLMError("server bug", code=500, transient=True), LLMError("schema validation failed"),
    ValueError("application bug"), KeyError("unexpected"),
])
def test_everything_else_fails(exc):
    assert skip_reason(exc, "x") is None
    with pytest.raises(type(exc)):
        with skip_if_transient("x"):
            raise exc


# ------------------------------------------------------------------ error details reach callers
def test_extraction_failure_records_code_and_transience(client, db, llm_holder):
    llm_holder.value = FakeLLM()
    llm_holder.value.fail_with = None
    llm_holder.value.generate_structured = lambda **kw: (_ for _ in ()).throw(
        LLMError("Gemini request failed (503): overloaded", code=503, transient=True))
    body = client.post("/resumes/upload", files={"file": ("cv.txt", b"Python developer with FastAPI and PostgreSQL experience " * 3, "text/plain")},
                       headers={"X-Session-ID": "resil-session-aaaaaaaaaa"}).json()
    assert body["extraction_status"] == "failed"  # no silent rule-based fallback
    from app.models.resume import Resume

    meta = db.get(Resume, __import__("uuid").UUID(body["id"])).extraction_meta
    assert meta["error_code"] == 503 and meta["error_transient"] is True


def test_agent_reply_exposes_model_error_details(client, llm_holder):
    llm_holder.value = FakeLLM(chat_script=[LLMError("Gemini request failed (429): quota", code=429, transient=True)])
    cid = client.post("/agent/conversations", headers={"X-Session-ID": "resil-session-bbbbbbbbbb"}).json()["id"]
    r = client.post(f"/agent/conversations/{cid}/messages", json={"message": "hi"},
                    headers={"X-Session-ID": "resil-session-bbbbbbbbbb"}).json()
    assert r["stopped_reason"] == "model_error" and r["model_error"] == {"code": 429, "transient": True}


def test_gemini_error_hierarchy():
    assert issubclass(LLMError, GeminiError) and issubclass(EmbeddingError, GeminiError)
    assert gemini_retry.TRANSIENT_CODES == {429, 500, 502, 503, 504}
