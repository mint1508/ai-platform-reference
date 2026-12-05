# ADR-004: Use Postgres for vector search

Status: accepted.

Context: the knowledge assistant needs semantic search over a few thousand internal documents
per team. We already run managed Postgres for the product database and have backups, access
control and monitoring in place for it.

Decision: store document chunks and their embeddings in Postgres with the pgvector extension,
in a table owned by the AI service. Every query filters by workspace. We use an HNSW index with
cosine distance.

Consequences: no new datastore to operate, and deleting a workspace's data is one SQL statement.
Filtered approximate search can return fewer results than requested when a workspace is small
relative to the table, which we will revisit if any single team passes roughly a million chunks.
A dedicated vector database stays an option if search latency becomes a problem.
