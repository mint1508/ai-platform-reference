"""MCP server exposing workspace knowledge search and read-only access to one git repository.

Runs over stdio for Claude Desktop / Claude Code. It talks to the vector store directly and is
scoped to a single workspace from configuration, so it is meant to run on a developer machine
or inside the trusted network, not exposed to end users.
"""

import subprocess
from pathlib import Path

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from .api import build_embedder, build_service, build_store
from .config import Settings
from .providers import build_chat_provider
from .qa import KnowledgeService
from .store import PgVectorStore

MAX_FILE_BYTES = 200_000


class RepoFiles:
    """Read-only view of the files committed at HEAD in one git repository.

    Content comes from git's object store (`ls-tree`, `cat-file`), never from the working tree,
    so untracked or staged-only files (.env, local credentials), uncommitted edits and build
    output are out of reach, and no symlink is ever followed: committed symlinks and
    submodules are left out entirely.
    """

    def __init__(self, root: str | Path):
        self.root = Path(root).resolve()
        if not (self.root / ".git").exists():
            raise ValueError(f"{self.root} is not a git repository")

    def _git(self, *args: str) -> bytes:
        return subprocess.run(["git", "-C", str(self.root), *args],
                              capture_output=True, check=True).stdout

    def _tree(self) -> dict[str, tuple[str, int]]:
        """Regular files at HEAD: path -> (blob id, size)."""
        files = {}
        out = self._git("ls-tree", "-r", "-l", "-z", "HEAD").decode(errors="replace")
        for entry in filter(None, out.split("\0")):
            meta, path = entry.split("\t", 1)
            mode, kind, blob, size = meta.split()
            if kind == "blob" and mode in ("100644", "100755"):
                files[path] = (blob, int(size))
        return files

    def list(self, prefix: str = "") -> list[str]:
        return sorted(p for p in self._tree() if p.startswith(prefix))

    def read(self, path: str) -> str:
        entry = self._tree().get(path)
        if entry is None:
            raise ToolError(f"{path} is not a file committed in the repository")
        blob, size = entry
        if size > MAX_FILE_BYTES:
            raise ToolError(f"{path} is larger than {MAX_FILE_BYTES} bytes")
        data = self._git("cat-file", "blob", blob)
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
            """List files committed in the repository, optionally under a path prefix."""
            return repo.list(prefix)

        @server.tool()
        def read_repo_file(path: str) -> str:
            """Read a text file as committed at HEAD. `path` is relative to the repository root."""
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
