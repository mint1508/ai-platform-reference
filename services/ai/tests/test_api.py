from conftest import auth

from ai_service.providers import ProviderError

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
    assert client.get("/healthz").json() == {"status": "ok", "mode": "llm"}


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
    assert [s["document_id"] for s in body["sources"]] == ["doc-runbook"]
    system_prompt = provider.calls[0][0]
    assert "rotate every 90 days" in system_prompt
    assert "Travel expenses" not in system_prompt


def test_workspaces_are_isolated(client, provider):
    _ingest(client, "doc-runbook", "Ingest worker runbook", RUNBOOK, workspace="ws-1")

    resp = client.post("/v1/answers", json={"question": "ingest worker credentials rotation"},
                       headers=auth("ws-2"))

    assert resp.json()["sources"] == []
    assert "couldn't find" in resp.json()["answer"]
    assert provider.calls == []


def test_reingest_replaces_and_delete_removes(client):
    assert _ingest(client, "d1", "Runbook", RUNBOOK)["chunks"] == 1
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


def test_empty_question_is_rejected(client):
    assert client.post("/v1/answers", json={"question": ""}, headers=auth()).status_code == 422


def test_offline_mode_answers_extractively_without_a_provider(settings):
    from fastapi.testclient import TestClient

    from ai_service.api import create_app

    settings.llm_provider = "offline"
    with TestClient(create_app(settings)) as offline:
        _ingest(offline, "doc-runbook", "Ingest worker runbook", RUNBOOK)
        body = offline.post("/v1/answers", json={"question": "How often do credentials rotate?"},
                            headers=auth()).json()

    assert body["mode"] == "offline"
    assert body["answer"].startswith("Offline demo mode")
    assert "rotate every 90 days. [1]" in body["answer"]
    assert body["sources"][0]["document_id"] == "doc-runbook"
