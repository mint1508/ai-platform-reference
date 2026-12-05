from ..config import ProviderName, Settings
from .anthropic import AnthropicProvider
from .base import ChatProvider
from .fallback import FallbackProvider
from .openai_compat import OpenAICompatibleProvider


def _build_one(name: ProviderName, s: Settings) -> ChatProvider:
    if name == "openai":
        return OpenAICompatibleProvider(s.openai_base_url, s.openai_api_key.get_secret_value(),
                                        s.openai_model, s.llm_timeout_s, s.llm_max_retries)
    return AnthropicProvider(s.anthropic_base_url, s.anthropic_api_key.get_secret_value(),
                             s.anthropic_model, s.llm_timeout_s, s.llm_max_retries)


def resolve_providers(s: Settings) -> tuple[ProviderName | None, ProviderName | None]:
    """Return (primary, fallback). A primary of None means offline demo mode."""
    if s.llm_provider == "offline":
        return None, None
    if s.llm_provider != "auto":
        fallback = s.fallback_provider if s.fallback_provider != s.llm_provider else None
        return s.llm_provider, fallback
    available: list[ProviderName] = []
    if s.openai_api_key.get_secret_value():
        available.append("openai")
    if s.anthropic_api_key.get_secret_value():
        available.append("anthropic")
    if not available:
        return None, None
    return available[0], available[1] if len(available) > 1 else None


def build_chat_provider(s: Settings) -> ChatProvider | None:
    primary, fallback = resolve_providers(s)
    if primary is None:
        return None
    if fallback:
        return FallbackProvider(_build_one(primary, s), _build_one(fallback, s))
    return _build_one(primary, s)
