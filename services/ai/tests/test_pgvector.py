"""Runs against a real Postgres with pgvector (CI service container). Skipped otherwise."""

import os
import uuid

import pytest

from ai_service.embeddings import HashEmbedder
from ai_service.store import PgVectorStore

DATABASE_URL = os.environ.get("AI_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="AI_TEST_DATABASE_URL not set")


@pytest.fixture
def store():
    s = PgVectorStore(DATABASE_URL, dim=256, embedder_id="hash:256")
    s.open()
    yield s
    s.close()


def test_replace_search_delete_scoped_by_workspace(store):
    emb = HashEmbedder(256)
    ws, other = f"ws-{uuid.uuid4()}", f"ws-{uuid.uuid4()}"
    chunks = ["database failover procedure", "holiday calendar for the office"]
    store.replace_document(ws, "d1", "Ops", chunks, emb.embed(chunks))
    store.replace_document(other, "d1", "Ops", chunks, emb.embed(chunks))

    hits = store.search(ws, emb.embed(["failover the database"])[0], top_k=1, min_score=0.1)
    assert [(h.document_id, h.ordinal) for h in hits] == [("d1", 0)]

    store.replace_document(ws, "d1", "Ops", chunks[1:], emb.embed(chunks[1:]))
    assert store.search(ws, emb.embed(["failover the database"])[0], 5, 0.1) == []

    store.delete_document(ws, "d1")
    assert store.search(ws, emb.embed(["holiday calendar"])[0], 5, 0.1) == []
    assert store.search(other, emb.embed(["holiday calendar"])[0], 5, 0.1) != []
