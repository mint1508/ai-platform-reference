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
`ANTHROPIC_API_KEY` and run `docker compose up -d` again. The API restarts with the AI service
and re-indexes the demo documents with the new embedder; documents you added yourself need
**Reindex**. With both keys set, OpenAI is primary and Anthropic is the fallback for answer
generation. Embeddings come from OpenAI only (Anthropic has no embeddings API), so a full OpenAI
outage fails questions with a clear 503 instead of falling back.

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
| POST | `/workspaces/:id/documents/:docId/reindex` | retry a failed indexing, or re-embed |
| DELETE | `/workspaces/:id/documents/:docId` | removes chunks, then the document |
| POST | `/workspaces/:id/assistant/ask` | `{question}` → `{answer, sources[{citation, …}], mode}` |

Non-members get `404` for a workspace, not `403`, so workspace ids can't be probed.

## MCP server

`ai-mcp` exposes three tools over stdio:

- `search_knowledge(query, top_k)`: semantic search in one workspace's documents
- `list_repo_files(prefix)`: files committed at `HEAD` in the configured repository
- `read_repo_file(path)`: read one of those files, as committed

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
exactly when a provider is struggling. It only retries failures where the request was never
sent (DNS, refused or timed-out connect, e.g. the service restarting); a reset after sending is
reported, not retried.

**One deadline, passed down.** Each AI call gets a 65s budget in the API, and the API sends
what's left of it, minus a second, as `x-timeout-ms`. The AI service caps every provider attempt
at the remaining time and doesn't start a retry, a backoff or the fallback once it's spent,
embeddings included. So a slow outage comes back as a 503 the API can explain, instead of a 504
while the AI service keeps working on an answer nobody will read.

**Error mapping.** Each layer turns failures into something the next one can act on:

| What happened | AI service returns | API returns |
|---|---|---|
| Providers rate-limited / down after retries + fallback, or out of time | 503 `provider_unavailable`, `Retry-After` | 503 with the detail |
| Embedding provider down (no fallback for embeddings) | 503 `embeddings_unavailable`, `Retry-After` | 503 with the detail |
| Provider rejected the request (400, bad key) | 502 `provider_error`, no fallback | 502 |
| AI service unreachable (DNS, refused, reset; pre-send failures retried twice) | | 503 "AI service is unreachable" |
| AI service too slow | | 504 |
| AI service rejects the internal token | 401 | 500 (our misconfiguration, logged) |

**Fallback only on retryable errors, and only for generation.** A 401 or 400 from the primary
means our key or request is wrong; sending the same request to another vendor would hide that
until both bills arrive. Embeddings have no fallback: vectors from different models can't be
compared, and Anthropic has no embeddings API. When the embedder is down the question can't be
searched, so it fails as `embeddings_unavailable` rather than reaching the generation fallback.

**Provider adapters.** One small interface, `complete(system, messages)`. The OpenAI-compatible
adapter covers OpenAI, vLLM, llama.cpp and gateways in front of Azure OpenAI. The Anthropic
adapter handles the differences that matter (top-level `system`, content blocks, `x-api-key`).
No SDKs: two HTTP calls are easier to test with `httpx.MockTransport` than two SDKs.

**pgvector in the same Postgres.** No extra datastore to run, back up, or secure; Azure Database
for PostgreSQL supports the extension. The `ai_chunks` table belongs to the AI service only. The
API never queries it, so the two can still be split into separate databases later. Each row
records which embedder produced it and search only matches the current one, so switching from
the offline demo to OpenAI embeddings can't silently compare incompatible vectors. The API
stores the embedder per document too: on start the seed re-indexes demo documents embedded by a
different one, and any document can be re-indexed from the UI.

**Grounding.** The system prompt holds only instructions. Sources and the question go in the
user message, each source in a numbered element whose tag name is random per request
(`<source-3f9a… id="2">`) and with an escaped title, so document text can't close it and pose as
instructions or another source; the prompt also says their content is data. If retrieval finds
nothing above the score threshold the model is not called at all. The response lists the
sources the answer actually cited, each with its original number, so `[4]` in the answer is
`[4]` in the list; if it cited none, all retrieved ones.

**Offline demo mode.** So the project can be run by anyone in one command. It uses the same
retrieval path with a hashed bag-of-words embedder (stopwords removed, crude stemming), then picks
the best-matching sentence per hit. It's clearly labelled in the response (`mode: "offline"`)
and the UI. With keys set, `auto` mode switches to real providers, and to OpenAI embeddings
when the OpenAI key is set.

**Synchronous indexing.** Documents here are small and users want to ask about them right
away, so `POST /documents` indexes inline. The row is saved first; if indexing fails it stays
`failed` with the error, the client still gets the mapped 5xx, and it can be retried. Deleting
marks the row `deleting`, removes chunks, then the row, so an outage can't leave orphaned chunks
that still show up in answers. Every indexing run and every delete bumps a `version` column, and
a run records its outcome only if the version is still its own: a slow run can't resurrect a
deleted document (it removes the chunks it wrote instead) or overwrite a newer run's result.

**BFF instead of calling the API from the browser.** The login route handler stores the API
token in an httpOnly, SameSite=Lax cookie, and `/api/backend/*` forwards requests with it. No
token in browser JavaScript, no CORS setup, and in Codespaces only one port needs forwarding.
SameSite=Lax still lets same-site pages post, so state-changing routes also check
`Sec-Fetch-Site` (or `Origin` against the host, the rules of Go's `CrossOriginProtection`) and
require a JSON body, which a form or a no-preflight `fetch` can't send cross-origin.

**Login and secrets.** Passwords are hashed with scrypt at OWASP's recommended cost (N=2^17,
r=8, p=1), stored as `scrypt$N$r$p$salt$key` so the cost can be raised later; older hashes are
upgraded on the next login. Unknown emails are checked against a dummy hash, so the response time
doesn't reveal which accounts exist. The API refuses to start with the secrets committed for
the demo unless `ALLOW_DEV_SECRETS=true`, which only the compose demo and
`apps/api/.env.example` set, and compose publishes only the web app, on `127.0.0.1`.

**NestJS 11, not 12.** Nest 12 is ESM-only, and Jest + decorator metadata on ESM is still
fiddly. 11 is supported and what most production Nest code runs today.

**MCP security.** The repository tools serve files as committed at `HEAD`, read from git's
object store (`git ls-tree`, `git cat-file`), never from the working tree. Untracked or
staged-only files (`.env`, local credentials), uncommitted edits and build output are out of
reach, and nothing follows a symlink: committed symlinks (say `config.txt -> .env`) and
submodules are left out, and a path must match a committed regular file exactly. Files over
200 KB or binary are refused. The server is scoped to one workspace from config and is meant
for a developer machine or a trusted network, not end users.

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
- No retrieval fallback when the embedding provider is down (e.g. Postgres full-text search over
  the same chunks); today that's a clear 503.
- Only the seeded documents are re-embedded automatically after an embedder change; others show
  as indexed until someone clicks Reindex. A background job would cover every workspace.
- Filtered HNSW search can return fewer than `top_k` rows for a small workspace in a large table;
  pgvector's iterative scans would fix that once it matters.
