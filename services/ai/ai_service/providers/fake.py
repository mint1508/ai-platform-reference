from .base import ChatMessage, ProviderError


class FakeProvider:
    """Deterministic provider for tests and offline runs. Cites the first source it was given."""

    name = "fake"

    def __init__(self, reply: str | None = None, fail: ProviderError | None = None):
        self.reply = reply
        self.fail = fail
        self.calls: list[tuple[str, list[ChatMessage]]] = []
        self.deadlines: list[float | None] = []

    def complete(self, system: str, messages: list[ChatMessage], max_tokens: int = 800,
                 deadline: float | None = None) -> str:
        self.calls.append((system, messages))
        self.deadlines.append(deadline)
        if self.fail:
            raise self.fail
        return self.reply if self.reply is not None else "Offline answer based on [1]."
