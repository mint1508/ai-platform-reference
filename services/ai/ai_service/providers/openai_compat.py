import httpx

from .base import ChatMessage, ProviderError, post_with_retries


class OpenAICompatibleProvider:
    """/chat/completions: OpenAI, Azure OpenAI behind a gateway, vLLM, llama.cpp server."""

    name = "openai"

    def __init__(self, base_url: str, api_key: str, model: str, timeout_s: float = 30.0,
                 max_retries: int = 2, backoff_s: float = 0.5,
                 client: httpx.Client | None = None):
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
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
            "messages": [{"role": "system", "content": system}]
            + [{"role": m.role, "content": m.content} for m in messages],
        }
        body = post_with_retries(self._client, self.name, "/chat/completions", payload,
                                 self._max_retries, self._backoff_s, deadline)
        try:
            return body["choices"][0]["message"]["content"] or ""
        except (KeyError, IndexError, TypeError) as e:
            raise ProviderError(self.name, f"unexpected response shape: {e}",
                                retryable=False) from e
