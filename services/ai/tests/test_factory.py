import pytest

from ai_service.config import Settings
from ai_service.providers.anthropic import AnthropicProvider
from ai_service.providers.factory import build_chat_provider, resolve_providers
from ai_service.providers.fallback import FallbackProvider


def _settings(**kw) -> Settings:
    base = {"openai_api_key": "", "anthropic_api_key": ""}
    return Settings(_env_file=None, **(base | kw))


@pytest.mark.parametrize(("kw", "expected"), [
    ({}, (None, None)),
    ({"anthropic_api_key": "a"}, ("anthropic", None)),
    ({"openai_api_key": "o", "anthropic_api_key": "a"}, ("openai", "anthropic")),
    ({"llm_provider": "offline", "openai_api_key": "o"}, (None, None)),
    ({"llm_provider": "anthropic", "fallback_provider": "openai"}, ("anthropic", "openai")),
    ({"llm_provider": "openai", "fallback_provider": "openai"}, ("openai", None)),
])
def test_resolve_providers(kw, expected):
    assert resolve_providers(_settings(**kw)) == expected


def test_builds_fallback_chain_when_both_keys_present():
    assert isinstance(build_chat_provider(_settings(openai_api_key="o", anthropic_api_key="a")),
                      FallbackProvider)
    assert isinstance(build_chat_provider(_settings(anthropic_api_key="a")), AnthropicProvider)
    assert build_chat_provider(_settings()) is None
