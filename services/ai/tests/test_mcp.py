import os
import subprocess

import pytest
from mcp.server.mcpserver.exceptions import ToolError

from ai_service.embeddings import HashEmbedder
from ai_service.mcp_server import RepoFiles, build_server
from ai_service.providers.fake import FakeProvider
from ai_service.qa import KnowledgeService
from ai_service.store import MemoryStore


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "repo"
    (root / "docs").mkdir(parents=True)
    (root / "README.md").write_text("# Demo repo\n")
    (root / "docs" / "adr-001.md").write_text("Use Postgres for everything.\n")
    (root / ".env").write_text("SECRET=do-not-read\n")
    (tmp_path / "outside.txt").write_text("outside the repo\n")
    os.symlink(tmp_path / "outside.txt", root / "escape.txt")
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    subprocess.run(["git", "-C", str(root), "add", "README.md", "docs", "escape.txt"], check=True)
    return RepoFiles(root)


def test_lists_only_tracked_files(repo):
    assert repo.list() == ["README.md", "docs/adr-001.md", "escape.txt"]
    assert repo.list("docs/") == ["docs/adr-001.md"]


def test_reads_tracked_file(repo):
    assert repo.read("docs/adr-001.md").startswith("Use Postgres")


@pytest.mark.parametrize("path", ["../outside.txt", "docs/../../outside.txt", "/etc/hosts",
                                  "escape.txt", ".env", "missing.md"])
def test_rejects_paths_outside_tracked_files(repo, path):
    with pytest.raises(ToolError):
        repo.read(path)


def test_requires_a_git_repository(tmp_path):
    with pytest.raises(ValueError):
        RepoFiles(tmp_path)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.anyio
async def test_tools_are_exposed_and_search_is_workspace_scoped(repo):
    service = KnowledgeService(FakeProvider(), HashEmbedder(256), MemoryStore(), 500, 50, 3, 0.1)
    service.ingest("ws-1", "d1", "On-call handbook", "Page the secondary after 15 minutes.")
    service.ingest("ws-2", "d2", "Other team", "Page the secondary after 5 minutes.")
    server = build_server(service, "ws-1", repo)

    names = {t.name for t in await server.list_tools()}
    assert names == {"search_knowledge", "list_repo_files", "read_repo_file"}

    result = await server.call_tool("search_knowledge", {"query": "when to page the secondary"})
    assert "15 minutes" in str(result.structured_content)
    assert "5 minutes" not in str(result.structured_content).replace("15 minutes", "")

    with pytest.raises(ToolError):
        await server.call_tool("read_repo_file", {"path": "../outside.txt"})
