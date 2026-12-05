"""MCP server exposing workspace knowledge search and read-only access to one git repository.

Runs over stdio for Claude Desktop / Claude Code. It talks to the vector store directly and is
scoped to a single workspace from configuration, so it is meant to run on a developer machine
or inside the trusted network, not exposed to end users.
"""

import subprocess
from pathlib import Path, PurePosixPath

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from .api import build_embedder, build_service, build_store
from .config import Settings
from .providers import build_chat_provider
from .qa import KnowledgeService
from .store import PgVectorStore

MAX_FILE_BYTES = 200_000


class RepoFiles:
    """Read-only view of the files git tracks in one repository.

    Restricting to tracked files means untracked secrets (.env, local credentials) and build
    output are never readable, and the resolved-path check stops ../ and symlink escapes.
    """

    def __init__(self, root: str | Path):
        self.root = Path(root).resolve()
        if not (self.root / ".git").exists():
            raise ValueError(f"{self.root} is not a git repository")

    def list(self, prefix: str = "") -> list[str]:
        out = subprocess.run(["git", "-C", str(self.root), "ls-files", "-z"],
                             capture_output=True, check=True).stdout
        files = sorted(p for p in out.decode().split("\0") if p)
        return [f for f in files if f.startswith(prefix)] if prefix else files

    def read(self, path: str) -> str:
        rel = PurePosixPath(path)
        if rel.is_absolute() or ".." in rel.parts:
            raise ToolError("path must be a relative path inside the repository")
        target = (self.root / rel).resolve()
        if not target.is_relative_to(self.root):
            raise ToolError("path escapes the repository root")
        if str(rel) not in set(self.list()):
            raise ToolError(f"{path} is not a tracked file")
        data = target.read_bytes()
        if len(data) > MAX_FILE_BYTES:
            raise ToolError(f"{path} is larger than {MAX_FILE_BYTES} bytes")
        if b"\0" in data[:8000]:
            raise ToolError(f"{path} looks like a binary file")
        return data.decode("utf-8", errors="replace")


def build_server(service: KnowledgeService | None, workspace_id: str | None,
                 repo: RepoFiles | None) -> MCPServer:
    server = MCPServer("ai-platform", instructions=(
        "Search the team's knowledge base and read files from the configured repository."
    ))

    if service and workspace_id:
        @server.tool()
        def search_knowledge(query: str, top_k: int = 5) -> list[dict]:
            """Semantic search over the workspace documents. Returns matching passages."""
            hits = service.search(workspace_id, query, min(max(top_k, 1), 20))
            return [{"title": h.title, "document_id": h.document_id,
                     "score": round(h.score, 3), "text": h.text} for h in hits]

    if repo:
        @server.tool()
        def list_repo_files(prefix: str = "") -> list[str]:
            """List files tracked by git in the repository, optionally under a path prefix."""
            return repo.list(prefix)

        @server.tool()
        def read_repo_file(path: str) -> str:
            """Read a text file from the repository. `path` is relative to the repository root."""
            return repo.read(path)

    return server


def main() -> None:
    settings = Settings()
    service = None
    if settings.mcp_workspace_id:
        embedder = build_embedder(settings)
        store = build_store(settings, embedder)
        if isinstance(store, PgVectorStore):
            store.open()
        service = build_service(settings, build_chat_provider(settings), embedder, store)
    repo = RepoFiles(settings.mcp_repo_root) if settings.mcp_repo_root else None
    if not service and not repo:
        raise SystemExit("Set AI_MCP_WORKSPACE_ID and/or AI_MCP_REPO_ROOT")
    build_server(service, settings.mcp_workspace_id, repo).run("stdio")


if __name__ == "__main__":
    main()
