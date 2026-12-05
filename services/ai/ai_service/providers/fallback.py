import logging

from .base import ChatMessage, ChatProvider, ProviderError

log = logging.getLogger(__name__)


class FallbackProvider:
    """Tries the primary, then the secondary - but only when the primary failure is retryable.

    A 400/401 from the primary means our request or config is wrong; sending the same request
    to another vendor would hide that, so those errors are raised as-is.
    """

    def __init__(self, primary: ChatProvider, secondary: ChatProvider):
        self._primary = primary
        self._secondary = secondary
        self.name = f"{primary.name}->{secondary.name}"

    def complete(self, system: str, messages: list[ChatMessage], max_tokens: int = 800,
                 deadline: float | None = None) -> str:
        try:
            return self._primary.complete(system, messages, max_tokens, deadline)
        except ProviderError as e:
            if not e.retryable:
                raise
            log.warning("primary provider unavailable (%s), falling back to %s",
                        e, self._secondary.name)
        return self._secondary.complete(system, messages, max_tokens, deadline)
