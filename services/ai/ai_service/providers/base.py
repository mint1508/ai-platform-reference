import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal, Protocol

import httpx

log = logging.getLogger(__name__)

RETRYABLE_STATUS = {408, 409, 429, 500, 502, 503, 504, 529}


@dataclass(frozen=True)
class ChatMessage:
    role: Literal["user", "assistant"]
    content: str


class ProviderError(Exception):
    def __init__(self, provider: str, message: str, retryable: bool):
        super().__init__(f"{provider}: {message}")
        self.provider = provider
        self.retryable = retryable


class ChatProvider(Protocol):
    name: str

    def complete(self, system: str, messages: list[ChatMessage], max_tokens: int = 800) -> str: ...


def post_with_retries(
    client: httpx.Client,
    provider: str,
    path: str,
    payload: dict,
    max_retries: int,
    backoff_s: float,
    sleep: Callable[[float], None] = time.sleep,
) -> dict:
    """POST and return the JSON body. Retries 429/5xx and transport errors; other 4xx fail fast."""
    error = ""
    for attempt in range(max_retries + 1):
        try:
            resp = client.post(path, json=payload)
        except httpx.TransportError as e:
            error = f"transport error: {e.__class__.__name__}"
        else:
            if resp.status_code == 200:
                return resp.json()
            if resp.status_code not in RETRYABLE_STATUS:
                raise ProviderError(provider, f"HTTP {resp.status_code}: {resp.text[:300]}",
                                    retryable=False)
            error = f"HTTP {resp.status_code}"

        if attempt < max_retries:
            delay = backoff_s * 2**attempt
            log.warning("%s call failed (%s), retry %d in %.1fs",
                        provider, error, attempt + 1, delay)
            sleep(delay)

    raise ProviderError(provider, f"failed after {max_retries + 1} attempts: {error}",
                        retryable=True)
