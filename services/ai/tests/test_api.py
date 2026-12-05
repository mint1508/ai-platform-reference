import time

import httpx
from conftest import auth
from fastapi.testclient import TestClient

from ai_service.api import create_app
from ai_service.embeddings import OpenAIEmbedder
from ai_service.providers import ProviderError
from ai_service.providers.fake import FakeProvider
from ai_service.store import MemoryStore

RUNBOOK = (
    "Rotating the ingest worker credentials\n\n"
    "Credentials for the ingest worker rotate every 90 days. Run the rotation job from the ops "
    "console, then restart the ingest workers one at a time so the queue keeps draining."
)
EXPENSES = "Travel expenses must be filed within 30 days with receipts attached."


def _ingest(client, doc_id, title, content, workspace="ws-1"):
    resp = client.put(f"/v1/documents/{doc_id}", json={"title": title, "content": content},
                      headers=auth(workspace))
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_healthz_needs_no_token(client):
    assert client.get("/healthz").json() == {"status": "ok", "mode": "llm", "embedder": "hash:512"}


def test_requests_without_valid_internal_token_are_rejected(client):
    body = {"question": "anything"}
    assert client.post("/v1/answers", json=body).status_code == 401
    assert client.post("/v1/answers", json=body,
                       headers=auth(secret="some-other-secret-32-bytes-long!!")).status_code == 401
    assert client.post("/v1/answers", json=body, headers=auth(ttl=-5)).status_code == 401
    assert client.post("/v1/answers", json=body,
                       headers=auth(audience="someone-else")).status_code == 401


def test_answer_is_grounded_and_returns_cited_sources(client, provider):
    _ingest(client, "doc-runbook", "Ingest worker runbook", RUNBOOK)
    _ingest(client, "doc-expenses", "Expense policy", EXPENSES)

    resp = client.post("/v1/answers", json={"question": "How often do ingest worker credentials"
                                            " rotate?"}, headers=auth())

    assert resp.status_code == 200
    body = resp.json()
    assert body["answer"] == "Offline answer based on [1]."
    assert [(s["citation"], s["document_id"]) for s in body["sources"]] == [(1, "doc-runbook")]
    system, messages = provider.calls[0]
    assert "rotate every 90 days" not in system
    assert "rotate every 90 days" in messages[0].content
    assert "Travel expenses" not in messages[0].content


def test_workspaces_are_isolated(client, provider):
    _ingest(client, "doc-runbook", "Ingest worker runbook", RUNBOOK, workspace="ws-1")

    resp = client.post("/v1/answers", json={"question": "ingest worker credentials rotation"},
                       headers=auth("ws-2"))

    assert resp.json()["sources"] == []
    assert "couldn't find" in resp.json()["answer"]
    assert provider.calls == []


def test_reingest_replaces_and_delete_removes(client):
    assert _ingest(client, "d1", "Runbook", RUNBOOK) == {"document_id": "d1", "chunks": 1,
                                                         "embedder": "hash:512"}
    _ingest(client, "d1", "Expenses", EXPENSES)
    q = {"question": "ingest worker credentials"}
    assert client.post("/v1/answers", json=q, headers=auth()).json()["sources"] == []

    _ingest(client, "d1", "Runbook", RUNBOOK)
    assert client.delete("/v1/documents/d1", headers=auth()).status_code == 204
    assert client.post("/v1/answers", json=q, headers=auth()).json()["sources"] == []


def test_provider_outage_maps_to_503_with_retry_after(client, provider):
    _ingest(client, "d1", "Runbook", RUNBOOK)
    provider.fail = ProviderError("openai", "failed after 3 attempts", retryable=True)

    resp = client.post("/v1/answers", json={"question": "ingest credentials"}, headers=auth())

    assert resp.status_code == 503
    assert resp.headers["retry-after"] == "10"
    assert resp.json()["error"] == "provider_unavailable"


def test_provider_rejection_maps_to_502(client, provider):
    _ingest(client, "d1", "Runbook", RUNBOOK)
    provider.fail = ProviderError("openai", "HTTP 400", retryable=False)

    resp = client.post("/v1/answers", json={"question": "ingest credentials"}, headers=auth())

    assert resp.status_code == 502
    assert resp.json()["error"] == "provider_error"


def test_embedding_outage_fails_clearly_before_any_generation_fallback(settings):
    down = httpx.Client(base_url="https://llm.test",
                        transport=httpx.MockTransport(lambda r: httpx.Response(503)))
    provider = FakeProvider()
    app = create_app(settings, provider=provider, store=MemoryStore(),
                     embedder=OpenAIEmbedder("", "k", "m", 512, max_retries=0, client=down))
    with TestClient(app) as c:
        resp = c.post("/v1/answers", json={"question": "ingest credentials"}, headers=auth())

    assert resp.status_code == 503
    assert resp.json()["error"] == "embeddings_unavailable"
    assert provider.calls == []


def test_callers_budget_becomes_the_deadline(client, provider):
    _ingest(client, "d1", "Runbook", RUNBOOK)
    client.post("/v1/answers", json={"question": "ingest credentials"},
                headers=auth() | {"x-timeout-ms": "5000"})

    assert 4 < provider.deadlines[0] - time.monotonic() <= 5


def test_empty_question_is_rejected(client):
    assert client.post("/v1/answers", json={"question": ""}, headers=auth()).status_code == 422


def test_offline_mode_answers_extractively_without_a_provider(settings):
    settings.llm_provider = "offline"
    with TestClient(create_app(settings)) as offline:
        _ingest(offline, "doc-runbook", "Ingest worker runbook", RUNBOOK)
        body = offline.post("/v1/answers", json={"question": "How often do credentials rotate?"},
                            headers=auth()).json()

    assert body["mode"] == "offline"
    assert body["answer"].startswith("Offline demo mode")
    assert "rotate every 90 days. [1]" in body["answer"]
    assert (body["sources"][0]["citation"], body["sources"][0]["document_id"]) == \
        (1, "doc-runbook")
