# AI Platform Reference

A workspace knowledge assistant that answers questions from a team's documents with cited sources,
split into a Next.js app, a NestJS API, a Python AI service and an MCP server to show service
boundaries, auth between services, and failure handling around LLM providers.

[![CI](https://github.com/mint1508/ai-platform-reference/actions/workflows/ci.yml/badge.svg)](https://github.com/mint1508/ai-platform-reference/actions/workflows/ci.yml)
[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/mint1508/ai-platform-reference)

> My production work on systems like this is under NDA, so this is a from-scratch reference
> implementation of the same ideas. No client code or data. The sample documents describe a
> fictional company. Built with AI-assisted development; the design decisions are mine.

![The web app answering from the demo documents with numbered citations, in offline demo mode](docs/screenshot.png)

## Try it

```bash
docker compose up --build        # no API keys needed
```

Open http://127.0.0.1:3000 and sign in as **demo@example.com / demo1234** (the first build takes a
few minutes). Or click **Open in GitHub Codespaces**: it runs the same compose file and forwards
port 3000 (open it from the Ports tab once the build finishes). Without API keys, answers come
from [offline demo mode](#the-demo).

## How it fits together

```
          cookie        user JWT          internal JWT (60 s, user + workspace)
  browser ─────▶ apps/web ────▶ apps/api ───────▶ services/ai ────▶ OpenAI-compatible
                 Next.js BFF    NestJS: auth,     FastAPI: retrieval,  │ fallback on 429/5xx/timeout
                                workspaces, docs  grounded answers     ▼ (generation only)
                                    │                  │             Anthropic Messages
                                    ▼                  ▼
                        ┌────────────────────── PostgreSQL ──────────────────────┐
                        │ users, workspaces, docs │ ai_chunks (pgvector, HNSW)   │
                        └─────────────────────────┴──────────────────────────────┘
                                                       ▲
  Claude Desktop / Code ─stdio─▶ ai-mcp ───────────────┘
                                 search_knowledge, list_repo_files, read_repo_file
```

## Key decisions

- **[Separate AI service, tenancy from a signed token](#service-to-service-auth).** The AI service takes user and workspace only from a 60-second token the API signs per call.
- **[Provider retries in one layer, fallback for generation only](#retries-and-fallback).** OpenAI to Anthropic on retryable errors; never on a 400/401, never for embeddings.
- **[One deadline, passed down](#one-deadline-passed-down).** The API's 65 s budget travels as `x-timeout-ms`; no retry or fallback starts after it runs out.
- **[MCP serves committed blobs only](#mcp-committed-files-only).** Repository tools read git objects at `HEAD`, so `.env`, untracked files and symlinks are out of reach.

## The demo

The demo workspace is seeded with five documents from a fictional robotics company (on-call
handbook, deploy runbook, incident severities, an ADR, an expense policy). Try:

- "How long before a page escalates to the secondary?"
- "Can I deploy on a Friday?"
- "What is the daily meal allowance?"
- "What is the capital of France?" (nothing in the documents, so it says so)

**Offline demo mode** (no API keys): retrieval is real, but instead of a generated answer it
returns the best-matching sentence from each of up to three retrieved passages, with citations.
See [how it works](#offline-demo-mode).

**Real models:** create `.env` from `.env.example` with `OPENAI_API_KEY` and/or
`ANTHROPIC_API_KEY` and run `docker compose up -d` again. The API restarts with the AI service and
re-indexes the demo documents with the new embedder; documents you added yourself need
**Reindex**. With both keys set, OpenAI is primary and Anthropic is the fallback for answer
generation. Embeddings come from OpenAI only (with only `ANTHROPIC_API_KEY` set, the offline
embedder stays in use), so a full OpenAI outage fails questions with a clear 503 instead of
[falling back](#retries-and-fallback).

## Layout

| Path | What it is |
|---|---|
| `apps/web` | Next.js 16 (App Router). Login, document list/upload, assistant panel with sources. Route handlers act as a small BFF so the API token never reaches browser JavaScript. |
| `apps/api` | NestJS 11 + TypeORM. JWT login, workspace membership checks, document lifecycle, demo seed. The only backend the web app talks to. |
| `services/ai` | FastAPI. Provider adapters with retry and fallback, chunking, embeddings, pgvector store, grounded Q&A. Also ships the MCP server (`ai-mcp`). |
| `docker-compose.yml` | Postgres (pgvector) and the three services, with migrations and demo seed on start. |

## Running without Docker

Needs Node 24, pnpm 11, uv, and Postgres. The AI service can use `AI_STORE=memory` if you don't
have pgvector locally.

```bash
pnpm install
cp apps/api/.env.example apps/api/.env              # adjust DATABASE_URL
cp services/ai/.env.example services/ai/.env

(cd services/ai && uv sync && uv run uvicorn --factory ai_service.api:create_app --port 8000)
pnpm --filter @platform/api build && pnpm --filter @platform/api start   # migrates + seeds
pnpm --filter @platform/web dev                                          # http://localhost:3000
```

## API

All routes except `/auth/login` and `/healthz` need `Authorization: Bearer <token>`.

| Method | Path | |
|---|---|---|
| POST | `/auth/login` | `{email, password}` → `{accessToken, user}` |
| GET | `/auth/me` | the signed-in user |
| GET | `/workspaces` | workspaces the user belongs to |
| GET | `/workspaces/:id/documents` | documents with indexing status |
| POST | `/workspaces/:id/documents` | `{title, content}` → saved and indexed |
| POST | `/workspaces/:id/documents/:docId/reindex` | retry a failed indexing, or re-embed |
| DELETE | `/workspaces/:id/documents/:docId` | removes chunks, then the document |
| POST | `/workspaces/:id/assistant/ask` | `{question}` → `{answer, sources[{citation, …}], mode}` |

Non-members get `404` for a workspace, not `403`, so workspace ids can't be probed.

## MCP server

`ai-mcp` (in `services/ai`) exposes three tools over stdio to Claude Desktop or Claude Code:

- `search_knowledge(query, top_k)`: semantic search in one workspace's documents
- `list_repo_files(prefix)`: files committed at `HEAD` in the configured repository
- `read_repo_file(path)`: read one of those files, as committed

Client setup, configuration and how to find the workspace id: [docs/mcp.md](docs/mcp.md).

## Design notes

### Why three services

The web app, the API and the AI service change for different reasons and at different speeds.
Prompting, retrieval and provider code live in Python, where the tooling is, and can be deployed
and scaled on their own (model calls are slow and bursty, CRUD is not). The API owns users,
permissions and documents, and is the only public backend. The AI service never sees end-user
credentials; it knows a user only as the ids in its token.

### Service-to-service auth

For every call, the API signs a 60-second HS256 token with `sub` (user), `wid` (workspace),
`aud=ai-service` and `iss=platform-api`, using a secret separate from the user-token secret
(startup fails if they're equal). The AI service takes the workspace only from the verified
claims, never from the body, and filters every query by it. So even an API bug that sends the
wrong body can't read another workspace's chunks; it would need to mint a token for that
workspace. On Azure I'd replace the shared secret with managed identity tokens.

### Retries and fallback

Only the AI service retries provider calls: 408, 409, 429, 500, 502–504 and 529 responses,
timeouts and connection errors, with exponential backoff. The API does *not* retry AI service
responses or timeouts: stacking retries at two layers multiplies load exactly when a provider is
struggling. It retries (twice) only failures where the request was never sent (DNS, refused or
timed-out connect, e.g. the service restarting); a reset after sending is reported, not retried.

Fallback to the secondary provider happens only on retryable errors, and only for generation. A
401 or 400 from the primary means our key or request is wrong; sending the same request to
another vendor would hide that until both bills arrive. Embeddings have no fallback: vectors from
different models can't be compared, and Anthropic has no embeddings API. When the embedder is
down the question can't be searched, so it fails as `embeddings_unavailable` before it reaches
the generation fallback.

### One deadline, passed down

Each AI call gets a 65-second budget in the API (`AI_TIMEOUT_MS`), and the API sends what's left
of it, minus a second, as `x-timeout-ms`. The AI service caps every provider attempt at the
remaining time and doesn't start a retry, a backoff or the fallback once it's spent, embeddings
included. So a slow outage comes back as a 503 the API can explain, instead of a 504 while the
AI service keeps working on an answer nobody will read.

### Provider adapters

One small interface, `complete(system, messages)`. The OpenAI-compatible adapter covers OpenAI,
vLLM, llama.cpp and gateways in front of Azure OpenAI. The Anthropic adapter handles the
differences that matter (top-level `system`, content blocks, `x-api-key`). No SDKs: two HTTP calls
are easier to test with `httpx.MockTransport` than two SDKs.

### pgvector in the same Postgres

No extra datastore to run, back up or secure; Azure Database for PostgreSQL supports the
extension. The `ai_chunks` table belongs to the AI service only. The API never queries it, so the
two can still be split into separate databases later. Each row records which embedder produced
it and search only matches the current one, so switching from the offline demo to OpenAI
embeddings can't silently compare incompatible vectors. The API stores the embedder per document
too: on start the seed re-indexes demo documents embedded by a different one, and any document
can be re-indexed from the UI.

### Grounding

The system prompt holds only instructions. Sources and the question go in the user message, each
source in a numbered element whose tag name is random per request (`<source-3f9a… id="2">`) and
with an escaped title, so document text can't close it and pose as instructions or another
source; the prompt also says their content is data. If retrieval finds nothing above the score
threshold, the model is not called at all. The response lists the sources the answer actually
cited, each with its original number, so `[4]` in the answer is `[4]` in the list; if it cited
none, all retrieved ones.

### Offline demo mode

So anyone can run the project with one command. Same retrieval path, with a hashed bag-of-words
embedder (stopwords removed, crude stemming) and an extractive answer instead of a model call.
It's labelled in the response (`mode: "offline"`) and in the UI. With keys set, `auto` mode
switches generation to the real providers, and embeddings to OpenAI when the OpenAI key is set.

### Synchronous indexing

Documents here are small and users want to ask about them right away, so `POST /documents`
indexes inline. The row is saved first; if indexing fails it stays `failed` with the error, the
client still gets the mapped 5xx, and it can be retried. Deleting marks the row `deleting`,
removes chunks, then the row, so an outage can't leave orphaned chunks that still show up in
answers. Every indexing run and every delete bumps a `version` column, and a run records its
outcome only if the version is still its own: a slow run can't resurrect a deleted document (it
removes the chunks it wrote instead) or overwrite a newer run's result.

### BFF instead of calling the API from the browser

The login route handler stores the API token in an httpOnly, SameSite=Lax cookie, and
`/api/backend/*` forwards requests with it. No token in browser JavaScript, no CORS setup, and in
Codespaces only one port needs forwarding. SameSite=Lax still lets same-site pages post, so
state-changing routes also check `Sec-Fetch-Site` (or `Origin` against the host, the rules of
Go's `CrossOriginProtection`), and POSTs must be JSON, which a form or a no-preflight `fetch`
can't send cross-origin.

### Login and secrets

Passwords are hashed with scrypt at OWASP's recommended minimum cost (N=2^17, r=8, p=1), stored as
`scrypt$N$r$p$salt$key` so the cost can be raised later; older hashes are upgraded on the next
login. Unknown emails are checked against a dummy hash, so the response time doesn't reveal which
accounts exist. The API refuses to start with the secrets committed for the demo unless
`ALLOW_DEV_SECRETS=true`, which only the compose demo and `apps/api/.env.example` set. Compose
publishes only the web app (`127.0.0.1:3000`) and Postgres (`127.0.0.1:5433`, for the MCP
server); the API and the AI service are reachable only inside the compose network.

### NestJS 11, not 12

Nest 12 is ESM-only, and Jest + decorator metadata on ESM is still fiddly. 11 is supported and
what most production Nest code runs today.

### MCP: committed files only

The repository tools serve files as committed at `HEAD`, read from git's object store
(`git ls-tree`, `git cat-file`), never from the working tree. Untracked or staged-only files
(`.env`, local credentials), uncommitted edits and build output are out of reach, and nothing
follows a symlink: committed symlinks (say `config.txt -> .env`) and submodules are left out, and
a path must match a committed regular file exactly. Files over 200 KB or binary are refused. The
server is scoped to one workspace from config and is meant for a developer machine or a trusted
network, not end users.

## Error handling

Each layer turns failures into something the next one can act on:

| What happened | AI service returns | API returns |
|---|---|---|
| Providers rate-limited / down after retries + fallback, or out of time | 503 `provider_unavailable`, `Retry-After` | 503 with the detail |
| Embedding provider down (no fallback for embeddings) | 503 `embeddings_unavailable`, `Retry-After` | 503 with the detail |
| Provider rejected the request (400, bad key) | 502 `provider_error`, no fallback | 502 |
| AI service unreachable (DNS, refused, reset; pre-send failures retried twice) | | 503 "AI service is unreachable" |
| AI service too slow | | 504 |
| AI service rejects the internal token | 401 | 500 (our misconfiguration, logged) |

## Tests

Everything runs offline, without API keys.

```bash
cd services/ai && uv run ruff check . && uv run pytest     # providers, retry/fallback, deadline,
                                                            # auth, chunking, Q&A, MCP path safety
pnpm format:check && pnpm lint && pnpm typecheck
pnpm --filter @platform/api test                            # unit tests
TEST_DATABASE_URL=postgresql://localhost/throwaway pnpm --filter @platform/api test   # + e2e
pnpm --filter @platform/web build
```

- The API e2e suite runs the real Nest app, migrations included, against Postgres and a fake AI
  service. It **drops the `public` schema** of the database you give it, so use a throwaway one.
  Without `TEST_DATABASE_URL` it is skipped.
- `services/ai/tests/test_pgvector.py` needs Postgres with pgvector (`AI_TEST_DATABASE_URL`) and
  is skipped otherwise.
- CI runs all of the above with Postgres service containers, then a `compose-smoke` job that
  brings up the whole stack with `docker compose up --wait`, logs in through the web app, asks a
  question (checking the citation numbers) and checks that a cross-site POST is refused.

## Not done (yet)

- Indexing runs in the request. For large files it should go to a queue (Azure Service Bus or a
  Postgres-backed job table) with status polling.
- No streaming answers (SSE from the AI service through the API).
- Single-turn Q&A. The sibling `rag-support-assistant` repo covers multi-turn memory and context
  budgeting.
- No roles inside a workspace (viewer vs editor), user management, login rate limiting or refresh
  tokens.
- No PDF/DOCX extraction; text and markdown only.
- Shared-secret service auth; on Azure this would be managed identity + Key Vault.
- Azure OpenAI's `api-key` header and deployment-style URLs aren't handled directly; the
  OpenAI-compatible adapter assumes bearer auth (fine behind APIM or a gateway).
- No retrieval evaluation set, tracing, or token/cost metrics per call.
- No retrieval fallback when the embedding provider is down (e.g. Postgres full-text search over
  the same chunks); today that's a clear 503.
- Only the seeded documents are re-embedded automatically after an embedder change; others show
  as indexed until someone clicks Reindex. A background job would cover every workspace.
- Filtered HNSW search can return fewer than `top_k` rows for a small workspace in a large table;
  pgvector's iterative scans would fix that once it matters.
