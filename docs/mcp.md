# MCP server setup

`ai-mcp` (in `services/ai`) runs over stdio for Claude Desktop or Claude Code. What it exposes and
why the repository tools only see committed files: [README](../README.md#mcp-server) and
[MCP: committed files only](../README.md#mcp-committed-files-only).

## Configuration

Environment variables, with the AI service's `AI_` prefix (`services/ai/.env` is read too):

| Variable | |
|---|---|
| `AI_DATABASE_URL` | Postgres with the `ai_chunks` table |
| `AI_MCP_WORKSPACE_ID` | enables `search_knowledge` for this workspace |
| `AI_MCP_REPO_ROOT` | enables `list_repo_files` and `read_repo_file` for this git repository |

Either of the last two can be left out to expose only the knowledge tool or only the repository
tools.

The server reads the same `ai_chunks` table as the AI service, so it must use the same embedder:
run it with the same API keys (or none) as the stack. If the stack has an OpenAI key, pass it as
`AI_OPENAI_API_KEY`. Search only matches chunks from the current embedder, so a mismatch returns
nothing rather than wrong results.

With compose running, Postgres is on `127.0.0.1:5433`. Get the demo workspace id with:

```bash
docker compose exec postgres psql -U platform -tc "select id from workspaces"
```

## Claude Code

```bash
claude mcp add ai-platform \
  -e AI_DATABASE_URL=postgresql://platform:platform@localhost:5433/platform \
  -e AI_MCP_WORKSPACE_ID=<workspace-id> \
  -e AI_MCP_REPO_ROOT=/path/to/some/git/repo \
  -- uv --directory /path/to/ai-platform-reference/services/ai run ai-mcp
```

## Claude Desktop

In `claude_desktop_config.json`:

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
