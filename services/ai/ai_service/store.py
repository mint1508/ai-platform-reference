from dataclasses import dataclass
from typing import Protocol

import numpy as np
import psycopg
from pgvector.psycopg import register_vector
from psycopg_pool import ConnectionPool


@dataclass(frozen=True)
class Hit:
    document_id: str
    title: str
    ordinal: int
    text: str
    score: float


class VectorStore(Protocol):
    def replace_document(self, workspace_id: str, document_id: str, title: str,
                         chunks: list[str], vectors: np.ndarray) -> None: ...

    def delete_document(self, workspace_id: str, document_id: str) -> None: ...

    def search(self, workspace_id: str, vector: np.ndarray, top_k: int,
               min_score: float) -> list[Hit]: ...


class MemoryStore:
    """Exact cosine search over an in-process dict. Tests and single-process demos only."""

    def __init__(self):
        self._docs: dict[tuple[str, str], tuple[str, list[str], np.ndarray]] = {}

    def replace_document(self, workspace_id, document_id, title, chunks, vectors):
        self._docs[(workspace_id, document_id)] = (title, chunks, vectors)

    def delete_document(self, workspace_id, document_id):
        self._docs.pop((workspace_id, document_id), None)

    def search(self, workspace_id, vector, top_k, min_score):
        hits = []
        for (ws, doc_id), (title, chunks, vectors) in self._docs.items():
            if ws != workspace_id:
                continue
            for i, score in enumerate(vectors @ vector):
                if score >= min_score:
                    hits.append(Hit(doc_id, title, i, chunks[i], float(score)))
        return sorted(hits, key=lambda h: h.score, reverse=True)[:top_k]


SCHEMA = """
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS ai_chunks (
    workspace_id text NOT NULL,
    document_id  text NOT NULL,
    ordinal      int  NOT NULL,
    embedder     text NOT NULL,
    title        text NOT NULL,
    content      text NOT NULL,
    embedding    vector({dim}) NOT NULL,
    PRIMARY KEY (workspace_id, document_id, ordinal)
);
CREATE INDEX IF NOT EXISTS ai_chunks_embedding_idx
    ON ai_chunks USING hnsw (embedding vector_cosine_ops);
"""


class PgVectorStore:
    """Chunks live next to the API's tables in the same Postgres, but in a table only this
    service reads or writes. Every query is filtered by workspace_id.

    Rows record which embedder produced them and search only matches the current one, so
    switching embedders (e.g. adding an API key to the offline demo) never compares vectors
    from different models; documents just need re-indexing.
    """

    def __init__(self, database_url: str, dim: int, embedder_id: str, min_size: int = 1,
                 max_size: int = 5):
        self._database_url = database_url
        self._pool = ConnectionPool(database_url, min_size=min_size, max_size=max_size,
                                    configure=register_vector, open=False)
        self._dim = dim
        self._embedder_id = embedder_id

    def open(self) -> None:
        # Pool connections register the vector type on connect, which fails until the
        # extension exists, so create the schema over a plain connection first.
        with psycopg.connect(self._database_url, autocommit=True) as conn:
            conn.execute(SCHEMA.format(dim=int(self._dim)))
        self._pool.open(wait=True)

    def close(self) -> None:
        self._pool.close()

    def replace_document(self, workspace_id, document_id, title, chunks, vectors):
        with self._pool.connection() as conn, conn.transaction():
            conn.execute("DELETE FROM ai_chunks WHERE workspace_id = %s AND document_id = %s",
                         (workspace_id, document_id))
            with conn.cursor() as cur:
                cur.executemany(
                    "INSERT INTO ai_chunks (workspace_id, document_id, ordinal, embedder, title,"
                    " content, embedding) VALUES (%s, %s, %s, %s, %s, %s, %s)",
                    [(workspace_id, document_id, i, self._embedder_id, title, text, vectors[i])
                     for i, text in enumerate(chunks)],
                )

    def delete_document(self, workspace_id, document_id):
        with self._pool.connection() as conn:
            conn.execute("DELETE FROM ai_chunks WHERE workspace_id = %s AND document_id = %s",
                         (workspace_id, document_id))

    def search(self, workspace_id, vector, top_k, min_score):
        with self._pool.connection() as conn:
            rows = conn.execute(
                "SELECT document_id, title, ordinal, content, 1 - (embedding <=> %s) AS score"
                " FROM ai_chunks WHERE workspace_id = %s AND embedder = %s"
                " ORDER BY embedding <=> %s LIMIT %s",
                (vector, workspace_id, self._embedder_id, vector, top_k),
            ).fetchall()
        return [Hit(*row[:4], float(row[4])) for row in rows if row[4] >= min_score]
