import json

import httpx
import pytest

from ai_service.providers import ChatMessage, ProviderError
from ai_service.providers.anthropic import AnthropicProvider
from ai_service.providers.fake import FakeProvider
from ai_service.providers.fallback import FallbackProvider
from ai_service.providers.openai_compat import OpenAICompatibleProvider

MSGS = [ChatMessage("user", "hello")]


def _client(handler, base_url="https://llm.test") -> tuple[httpx.Client, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def wrapped(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request, len(seen))

    return httpx.Client(base_url=base_url, transport=httpx.MockTransport(wrapped)), seen


def _openai(handler, max_retries=2):
    client, seen = _client(handler)
    return OpenAICompatibleProvider("", "", "m", max_retries=max_retries, backoff_s=0,
                                    client=client), seen


def test_openai_sends_system_as_first_message():
    p, seen = _openai(lambda r, n: httpx.Response(
        200, json={"choices": [{"message": {"content": "hi"}}]}))
    assert p.complete("be brief", MSGS) == "hi"
    body = json.loads(seen[0].read())
    assert seen[0].url.path == "/chat/completions"
    assert body["messages"][0] == {"role": "system", "content": "be brief"}


def test_anthropic_uses_top_level_system_and_joins_text_blocks():
    client, seen = _client(lambda r, n: httpx.Response(200, json={"content": [
        {"type": "text", "text": "a"}, {"type": "tool_use"}, {"type": "text", "text": "b"}]}))
    p = AnthropicProvider("", "k", "m", backoff_s=0, client=client)

    assert p.complete("be brief", MSGS) == "ab"
    body = json.loads(seen[0].read())
    assert seen[0].url.path == "/v1/messages"
    assert seen[0].headers["x-api-key"] == "k"
    assert body["system"] == "be brief"
    assert body["messages"] == [{"role": "user", "content": "hello"}]


def test_retries_5xx_then_succeeds():
    p, seen = _openai(lambda r, n: httpx.Response(503) if n < 3 else httpx.Response(
        200, json={"choices": [{"message": {"content": "ok"}}]}))
    assert p.complete("s", MSGS) == "ok"
    assert len(seen) == 3


def test_client_errors_fail_fast_and_are_not_retryable():
    p, seen = _openai(lambda r, n: httpx.Response(401, text="bad key"))
    with pytest.raises(ProviderError) as e:
        p.complete("s", MSGS)
    assert not e.value.retryable
    assert len(seen) == 1


def test_transport_errors_exhaust_retries_as_retryable():
    def boom(r, n):
        raise httpx.ConnectError("refused")

    p, seen = _openai(boom, max_retries=1)
    with pytest.raises(ProviderError) as e:
        p.complete("s", MSGS)
    assert e.value.retryable
    assert len(seen) == 2


def test_unexpected_response_shape_is_not_retryable():
    p, _ = _openai(lambda r, n: httpx.Response(200, json={"choices": []}))
    with pytest.raises(ProviderError) as e:
        p.complete("s", MSGS)
    assert not e.value.retryable


def test_fallback_on_retryable_failure():
    primary = FakeProvider(fail=ProviderError("openai", "503", retryable=True))
    secondary = FakeProvider(reply="from secondary")
    assert FallbackProvider(primary, secondary).complete("s", MSGS) == "from secondary"
    assert len(primary.calls) == 1 and len(secondary.calls) == 1


def test_no_fallback_on_non_retryable_failure():
    primary = FakeProvider(fail=ProviderError("openai", "400", retryable=False))
    secondary = FakeProvider()
    with pytest.raises(ProviderError):
        FallbackProvider(primary, secondary).complete("s", MSGS)
    assert secondary.calls == []
