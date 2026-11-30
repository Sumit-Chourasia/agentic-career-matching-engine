from app.core.config import get_settings
from tests.test_ingestion import make_job


def test_health_reports_db_and_pgvector(client):
    r = client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["database"]["ok"] is True
    assert body["database"]["pgvector"]
    assert "X-Request-ID" in r.headers


def test_ingest_endpoint_and_read_back(client):
    r = client.post("/jobs/ingest", json={"jobs": [make_job("x1"), make_job("x2", remote_type="weird")]})
    assert r.status_code == 200, r.text
    stats = r.json()
    assert stats["inserted"] == 1 and stats["invalid"] == 1
    listing = client.get("/jobs").json()
    assert listing["total"] == 1
    job_id = listing["items"][0]["id"]
    job = client.get(f"/jobs/{job_id}").json()
    assert job["has_embedding"] is True and "embedding" not in job
    assert client.get("/jobs/999999").status_code == 404


def test_ingest_requires_admin_token_when_configured(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "admin_token", "s3cret")
    body = {"jobs": [make_job()]}
    assert client.post("/jobs/ingest", json=body).status_code == 401
    assert client.post("/jobs/ingest", json=body, headers={"X-Admin-Token": "wrong"}).status_code == 401
    assert client.post("/jobs/ingest", json=body, headers={"X-Admin-Token": "s3cret"}).status_code == 200


def test_ingest_disabled_in_production_without_token(client, monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "admin_token", None)
    monkeypatch.setattr(s, "environment", "production")
    assert client.post("/jobs/ingest", json={"jobs": [make_job()]}).status_code == 403


def test_ingest_batch_size_limit(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "ingest_max_batch", 2)
    r = client.post("/jobs/ingest", json={"jobs": [make_job(f"j{i}") for i in range(3)]})
    assert r.status_code == 413
    assert client.post("/jobs/ingest", json={"jobs": []}).status_code == 422
