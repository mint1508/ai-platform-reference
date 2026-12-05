from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

ProviderName = Literal["openai", "anthropic"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="AI_", env_file=".env", extra="ignore")

    # Shared with apps/api. Every request must carry a token signed with it.
    internal_jwt_secret: SecretStr | None = None
    internal_jwt_audience: str = "ai-service"
    internal_jwt_issuer: str = "platform-api"

    store: Literal["pgvector", "memory"] = "pgvector"
    database_url: str = "postgresql://platform:platform@localhost:5432/platform"

    # "auto": OpenAI if its key is set, else Anthropic, else offline demo mode (extractive
    # answers, no model call). With both keys, the other one becomes the fallback.
    llm_provider: ProviderName | Literal["auto", "offline"] = "auto"
    fallback_provider: ProviderName | None = None

    openai_base_url: str = "https://api.openai.com/v1"
    openai_api_key: SecretStr = SecretStr("")
    openai_model: str = "gpt-4o-mini"

    anthropic_base_url: str = "https://api.anthropic.com"
    anthropic_api_key: SecretStr = SecretStr("")
    anthropic_model: str = "claude-haiku-4-5"

    # "auto": OpenAI embeddings if the OpenAI key is set, else the offline hash embedder.
    embedding_backend: Literal["auto", "openai", "hash"] = "auto"
    embedding_model: str = "text-embedding-3-small"
    embedding_dim: int = 1536

    # Per attempt. Calls from the API also carry its remaining budget (x-timeout-ms), which caps
    # every attempt and stops retries and fallback in time, embeddings included.
    llm_timeout_s: float = 15.0
    llm_max_retries: int = 1

    chunk_size: int = 700
    chunk_overlap: int = 120
    top_k: int = 5
    # Cosine floor for a chunk to count as relevant. Unset: 0.3 for model embeddings, 0.1 for
    # the hash embedder, whose scores only reflect word overlap and run lower.
    min_score: float | None = None

    # MCP server only
    mcp_workspace_id: str | None = None
    mcp_repo_root: str | None = None
