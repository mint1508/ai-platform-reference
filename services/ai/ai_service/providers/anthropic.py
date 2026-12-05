import httpx

from .base import ChatMessage, ProviderError, post_with_retries

API_VERSION = "2023-06-01"


class AnthropicProvider:
    """Anthropic Messages API. System prompt is a top-level field, not a message."""

    name = "anthropic"

    def __init__(self, base_url: str, api_key: str, model: str, timeout_s: float = 30.0,
                 max_retries: int = 2, backoff_s: float = 0.5,
                 client: httpx.Client | None = None):
        headers = {"x-api-key": api_key, "anthropic-version": API_VERSION}
        self._client = client or httpx.Client(base_url=base_url, timeout=timeout_s)
        self._client.headers.update(headers)
        self._model = model
        self._max_retries = max_retries
        self._backoff_s = backoff_s

    def complete(self, system: str, messages: list[ChatMessage], max_tokens: int = 800,
                 deadline: float | None = None) -> str:
        payload = {
            "model": self._model,
            "max_tokens": max_tokens,
            "temperature": 0.2,
            "system": system,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
        }
        body = post_with_retries(self._client, self.name, "/v1/messages", payload,
                                 self._max_retries, self._backoff_s, deadline)
        try:
            return "".join(b["text"] for b in body["content"] if b.get("type") == "text")
        except (KeyError, TypeError) as e:
            raise ProviderError(self.name, f"unexpected response shape: {e}",
                                retryable=False) from e
