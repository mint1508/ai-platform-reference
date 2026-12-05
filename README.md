# AI Platform Reference

[![CI](https://github.com/mint1508/ai-platform-reference/actions/workflows/ci.yml/badge.svg)](https://github.com/mint1508/ai-platform-reference/actions/workflows/ci.yml)
[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/mint1508/ai-platform-reference)

A workspace knowledge assistant: teams add documents, ask questions, and get answers grounded in
those documents with cited sources. Split into a Next.js app, a NestJS API and a Python AI
service, plus an MCP server that gives Claude Desktop / Claude Code the same knowledge base and
read-only access to a code repository.

> My production work on systems like this is under NDA, so this is a from-scratch reference
> implementation of the same ideas. No client code or data. The sample documents describe a
> fictional company. Built with AI-assisted development; the design decisions are mine.

## Try it (one command, no API keys)

```bash
docker compose up --build
```

Open http://localhost:3000 and sign in as **demo@example.com / demo1234**. The first build
takes a few minutes; after that it starts in seconds.

Or click **Open in GitHub Codespaces** above: the dev container runs the same
`docker compose up` and forwards port 3000. Open it from the Ports tab once the build finishes.

The demo workspace is seeded with five documents from a fictional robotics company (on-call
handbook, deploy runbook, incident severities, an ADR, an expense policy). Try:

- "How long before a page escalates to the secondary?"
- "Can I deploy on a Friday?"
- "What is the daily meal allowance?"
- "What is the capital of France?" (nothing in the documents, so it says so)

Without API keys the AI service runs in **offline demo mode**: retrieval is real, but instead of
a generated answer it returns the most relevant sentence from each matching document, with
citations. To use real models, create `.env` from `.env.example` with `OPENAI_API_KEY` and/or
`ANTHROPIC_API_KEY` and restart. With both keys set, OpenAI is primary and Anthropic is the
fallback.

## How it fits together

```
                  httpOnly cookie          user JWT                internal JWT (60s, user+workspace)
  browser ──────▶ apps/web ──────────────▶ apps/api ─────────────▶ services/ai ──────▶ OpenAI-compatible
                  Next.js                  NestJS                  FastAPI              │  fallback on
                  pages + BFF proxy        auth, workspaces,       chunk, embed,        ▼  429/5xx/timeout
                                           documents, error        retrieve, answer    Anthropic Messages
                                           mapping                 with citations
                                               │                       │
                                               ▼                       ▼
                                           ┌────────────── PostgreSQL ──────────────┐
                                           │ users, workspaces,  │ ai_chunks         │
                                           │ memberships, docs   │ (pgvector, HNSW)  │
                                           └─────────────────────┴───────────────────┘
                                                                       ▲
  Claude Desktop / Claude Code ──stdio──▶ ai-mcp ──────────────────────┘
                                          search_knowledge, list_repo_files, read_repo_file
```

| Path | What it is |
|---|---|
| `apps/web` | Next.js 16 (App Router). Login, document list/upload, assistant panel with sources. Route handlers act as a small BFF so the API token never reaches browser JavaScript. |
| `apps/api` | NestJS 11 + TypeORM. JWT login, workspace membership checks, document lifecycle, demo seed. The only thing the web app talks to. |
| `services/ai` | FastAPI. Provider adapters with retry and fallback, chunking, embeddings, pgvector store, grounded Q&A. Also ships the MCP server (`ai-mcp`). |
| `docker-compose.yml` | Postgres (pgvector) + the three services, with migrations and demo seed on start. |

## Running parts without Docker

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

## Tests

Everything runs offline, without API keys.

```bash
cd services/ai && uv run ruff check . && uv run pytest     # providers, retry/fallback, auth,
                                                            # chunking, Q&A, MCP path safety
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
  brings up the whole stack with `docker compose up --wait`, logs in through the web app and
  asks a question.

## API

All routes except `/auth/login` and `/healthz` need `Authorization: Bearer <token>`.

| Method | Path | |
|---|---|---|
| POST | `/auth/login` | `{email, password}` → `{accessToken, user}` |
| GET | `/workspaces` | workspaces the user belongs to |
| GET | `/workspaces/:id/documents` | documents with indexing status |
| POST | `/workspaces/:id/documents` | `{title, content}` → saved and indexed |
| POST | `/workspaces/:id/documents/:docId/reindex` | retry a failed indexing |
| DELETE | `/workspaces/:id/documents/:docId` | removes chunks, then the document |
| POST | `/workspaces/:id/assistant/ask` | `{question}` → `{answer, sources[], mode}` |

Non-members get `404` for a workspace, not `403`, so workspace ids can't be probed.

## MCP server

`ai-mcp` exposes three tools over stdio:

- `search_knowledge(query, top_k)`: semantic search in one workspace's documents
- `list_repo_files(prefix)`: files tracked by git in the configured repository
- `read_repo_file(path)`: read one of those files

It reads the same `ai_chunks` table as the AI service, so it must use the same embedder: run it
with the same API keys (or none) as the stack. With compose running, Postgres is on
`localhost:5433`. Get the demo workspace id with
`docker compose exec postgres psql -U platform -tc "select id from workspaces"`.

Claude Code:

```bash
claude mcp add ai-platform \
  -e AI_DATABASE_URL=postgresql://platform:platform@localhost:5433/platform \
  -e AI_MCP_WORKSPACE_ID=<workspace-id> \
  -e AI_MCP_REPO_ROOT=/path/to/some/git/repo \
  -- uv --directory /path/to/ai-platform-reference/services/ai run ai-mcp
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "ai-platform": {
      "command": "uv",
      "args": ["--directory", "/path/to/ai-platform-reference/services/ai", "run", "ai-mcp"],
      "env": {
        "AI_DATABASE_URL": "postgresql://platform:platform@localhost:5433/platform",
        "AI_MCP_WORKSPACE_ID": "<workspace-id>",
        "AI_MCP_REPO_ROOT": "/path/to/some/git/repo"
      }
    }
  }
}
```

Either variable can be left out to expose only the knowledge tool or only the repository tools.

## Design notes

**Why three services.** The web app, the API and the AI service change for different reasons
and at different speeds. Prompting, retrieval and provider code live in Python, where the
tooling is, and can be deployed and scaled on their own (model calls are slow and
bursty, CRUD is not). The API owns users, permissions and documents, and is the only public
backend. The AI service never sees end-user credentials and has no idea what a "user account"
is beyond the ids in its token.

**Service-to-service auth.** For every call, the API signs a 60-second HS256 token with `sub`
(user), `wid` (workspace), `aud=ai-service` and `iss=platform-api`, using a secret separate from
the user-token secret (startup fails if they're equal). The AI service takes the workspace only
from the verified claims, never from the body, and filters every query by it. So even a bug in
the API that passes the wrong body can't read another workspace's chunks; it would need to mint
a token for that workspace. On Azure I'd replace the shared secret with managed identity tokens.

**Retries live in one place.** The AI service retries provider calls (429, 5xx, timeouts,
connection errors, exponential backoff) and falls back to the secondary provider. The API does
*not* retry AI service responses or timeouts: stacking retries at two layers multiplies load
exactly when a provider is struggling. It only retries when the connection itself failed
(service restarting), where the request never arrived. The API's timeout (65s) is above the AI
service's worst case (2 providers × 2 attempts × 15s) so it doesn't abandon work that will
succeed.

**Error mapping.** Each layer turns failures into something the next one can act on:

| What happened | AI service returns | API returns |
|---|---|---|
| Providers rate-limited / down after retries + fallback | 503 `provider_unavailable`, `Retry-After` | 503 with the detail |
| Provider rejected the request (400, bad key) | 502 `provider_error`, no fallback | 502 |
| AI service unreachable after connect retries | | 503 "AI service is unreachable" |
| AI service too slow | | 504 |
| AI service rejects the internal token | 401 | 500 (our misconfiguration, logged) |

**Fallback only on retryable errors.** A 401 or 400 from the primary means our key or request is
wrong; sending the same request to another vendor would hide that until both bills arrive.

**Provider adapters.** One small interface, `complete(system, messages)`. The OpenAI-compatible
adapter covers OpenAI, vLLM, llama.cpp and gateways in front of Azure OpenAI. The Anthropic
adapter handles the differences that matter (top-level `system`, content blocks, `x-api-key`).
No SDKs: two HTTP calls are easier to test with `httpx.MockTransport` than two SDKs.

**pgvector in the same Postgres.** No extra datastore to run, back up, or secure; Azure Database
for PostgreSQL supports the extension. The `ai_chunks` table belongs to the AI service only. The
API never queries it, so the two can still be split into separate databases later. Each row
records which embedder produced it and search only matches the current one, so switching from
the offline demo to OpenAI embeddings can't silently compare incompatible vectors; documents
just need re-indexing.

**Grounding.** Sources go into the system prompt as numbered `<source>` blocks, marked as data,
not instructions. If retrieval finds nothing above the score threshold the model is not called at
all. The response lists the sources the answer actually cited (`[n]`); if it cited none, all
retrieved ones.

**Offline demo mode.** So the project can be run by anyone in one command. It uses the same
retrieval path with a hashed bag-of-words embedder (stopwords removed, crude stemming), then picks
the best-matching sentence per hit. It's clearly labelled in the response (`mode: "offline"`)
and the UI. With keys set, `auto` mode switches to real providers and embeddings.

**Synchronous indexing.** Documents here are small and users want to ask about them right
away, so `POST /documents` indexes inline. The row is saved first; if indexing fails it stays
`failed` with the error, the client still gets the mapped 5xx, and it can be retried. Deleting
removes chunks *before* the row, so an outage can't leave orphaned chunks that still show up in
answers.

**BFF instead of calling the API from the browser.** The login route handler stores the API
token in an httpOnly, SameSite=Lax cookie, and `/api/backend/*` forwards requests with it. No
token in browser JavaScript, no CORS setup, and in Codespaces only one port needs forwarding.

**NestJS 11, not 12.** Nest 12 is ESM-only, and Jest + decorator metadata on ESM is still
fiddly. 11 is supported and what most production Nest code runs today.

**MCP security.** The repository tools only serve files that git tracks, which keeps untracked
`.env` files, local credentials and build output out of reach. Paths are checked for `..`,
absolute paths, and symlinks that resolve outside the root. Files over 200 KB or binary are
refused. The server is scoped to one workspace from config and is meant for a developer machine
or a trusted network, not end users.

## Not done (yet)

- Indexing runs in the request. For large files it should go to a queue (Azure Service Bus or a
  Postgres-backed job table) with status polling.
- No streaming answers (SSE from the AI service through the API).
- Single-turn Q&A. The sibling `rag-support-assistant` repo covers multi-turn memory and
  context budgeting.
- Roles inside a workspace (viewer vs editor), user management, login rate limiting, refresh
  tokens.
- No PDF/DOCX extraction; text and markdown only.
- Shared-secret service auth; on Azure this would be managed identity + Key Vault.
- Azure OpenAI's `api-key` header and deployment-style URLs aren't handled directly; the
  OpenAI-compatible adapter assumes bearer auth (fine behind APIM or a gateway).
- No retrieval evaluation set, tracing, or token/cost metrics per call.
- Filtered HNSW search can return fewer than `top_k` rows for a small workspace in a large table;
  pgvector's iterative scans would fix that once it matters.
