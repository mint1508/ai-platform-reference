import hashlib
import re
from typing import Protocol

import httpx
import numpy as np

from .providers.base import ProviderError, post_with_retries


class Embedder(Protocol):
    id: str
    dim: int

    def embed(self, texts: list[str], deadline: float | None = None) -> np.ndarray:
        """Return an (n, dim) float32 array of L2-normalized vectors."""
        ...


STOPWORDS = frozenset(
    "the and for are but not you your with this that from have has had was were will would can "
    "could should what when where which who how why does did into than then them they their "
    "there about after before over under any all our out its it's may must need".split()
)


def terms(text: str) -> list[str]:
    """Lowercased words minus stopwords, with a crude plural/tense strip ("deploys" -> "deploy")."""
    out = []
    for w in re.findall(r"[a-z0-9]+", text.lower()):
        if len(w) < 3 or w in STOPWORDS:
            continue
        for suffix in ("ing", "ed", "es", "s"):
            if w.endswith(suffix) and len(w) - len(suffix) >= 4:
                w = w[: -len(suffix)]
                break
        out.append(w)
    return out


def _normalize(m: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(m, axis=1, keepdims=True)
    return (m / np.where(norms == 0, 1, norms)).astype(np.float32)


class OpenAIEmbedder:
    def __init__(self, base_url: str, api_key: str, model: str, dim: int,
                 timeout_s: float = 30.0, max_retries: int = 2,
                 client: httpx.Client | None = None):
        self.id = f"openai:{model}"
        self.dim = dim
        self._model = model
        self._max_retries = max_retries
        self._client = client or httpx.Client(base_url=base_url, timeout=timeout_s)
        self._client.headers["Authorization"] = f"Bearer {api_key}"

    def embed(self, texts: list[str], deadline: float | None = None) -> np.ndarray:
        out: list[list[float]] = []
        for i in range(0, len(texts), 64):
            body = post_with_retries(self._client, "embeddings", "/embeddings",
                                     {"model": self._model, "input": texts[i : i + 64]},
                                     self._max_retries, 0.5, deadline)
            out.extend(d["embedding"] for d in sorted(body["data"], key=lambda d: d["index"]))
        m = np.asarray(out, dtype=np.float32)
        if m.shape[1] != self.dim:
            raise ProviderError("embeddings", f"expected dim {self.dim}, got {m.shape[1]}",
                                retryable=False)
        return _normalize(m)


class HashEmbedder:
    """Feature-hashed bag of words. No semantics beyond word overlap, but deterministic and
    offline, which is what tests and a no-API-key demo need."""

    def __init__(self, dim: int = 1536):
        self.id = f"hash:{dim}"
        self.dim = dim

    def embed(self, texts: list[str], deadline: float | None = None) -> np.ndarray:
        m = np.zeros((len(texts), self.dim), dtype=np.float32)
        for row, text in enumerate(texts):
            for token in terms(text):
                h = int.from_bytes(hashlib.blake2b(token.encode(), digest_size=8).digest(), "big")
                m[row, h % self.dim] += 1.0
        return _normalize(m)
