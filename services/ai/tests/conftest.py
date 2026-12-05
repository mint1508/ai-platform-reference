import time

import jwt
import pytest
from fastapi.testclient import TestClient

from ai_service.api import create_app
from ai_service.config import Settings
from ai_service.embeddings import HashEmbedder
from ai_service.providers.fake import FakeProvider
from ai_service.store import MemoryStore

SECRET = "test-internal-secret-at-least-32-bytes"


def make_token(workspace_id: str = "ws-1", user_id: str = "user-1", secret: str = SECRET,
               audience: str = "ai-service", ttl: int = 60) -> str:
    now = int(time.time())
    claims = {"sub": user_id, "wid": workspace_id, "iss": "platform-api", "aud": audience,
              "iat": now, "exp": now + ttl}
    return jwt.encode(claims, secret, algorithm="HS256")


def auth(workspace_id: str = "ws-1", **kw) -> dict:
    return {"Authorization": f"Bearer {make_token(workspace_id, **kw)}"}


@pytest.fixture
def settings() -> Settings:
    return Settings(_env_file=None, internal_jwt_secret=SECRET, store="memory",
                    llm_provider="offline", embedding_backend="hash", embedding_dim=512,
                    min_score=0.1)


@pytest.fixture
def provider() -> FakeProvider:
    return FakeProvider()


@pytest.fixture
def client(settings, provider):
    app = create_app(settings, provider=provider, embedder=HashEmbedder(512), store=MemoryStore())
    with TestClient(app) as c:
        yield c
