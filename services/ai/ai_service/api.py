import logging
import time
from contextlib import asynccontextmanager
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .auth import AuthError, Caller, verify_internal_token
from .config import Settings
from .embeddings import Embedder, HashEmbedder, OpenAIEmbedder
from .providers import ChatProvider, ProviderError, build_chat_provider
from .qa import KnowledgeService
from .store import MemoryStore, PgVectorStore, VectorStore

log = logging.getLogger(__name__)


class DocumentIn(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    content: str = Field(max_length=500_000)


class DocumentOut(BaseModel):
    document_id: str
    chunks: int
    embedder: str


class QuestionIn(BaseModel):
    question: str = Field(min_length=1, max_length=2000)


class SourceOut(BaseModel):
    citation: int
    document_id: str
    title: str
    snippet: str
    score: float


class AnswerOut(BaseModel):
    answer: str
    sources: list[SourceOut]
    mode: Literal["llm", "offline"]


def build_embedder(s: Settings) -> Embedder:
    backend = s.embedding_backend
    if backend == "auto":
        backend = "openai" if s.openai_api_key.get_secret_value() else "hash"
    if backend == "hash":
        return HashEmbedder(s.embedding_dim)
    return OpenAIEmbedder(s.openai_base_url, s.openai_api_key.get_secret_value(),
                          s.embedding_model, s.embedding_dim, s.llm_timeout_s, s.llm_max_retries)


def build_store(s: Settings, embedder: Embedder) -> VectorStore:
    if s.store == "memory":
        return MemoryStore()
    return PgVectorStore(s.database_url, s.embedding_dim, embedder.id)


def build_service(s: Settings, provider: ChatProvider | None,
                  embedder: Embedder, store: VectorStore) -> KnowledgeService:
    min_score = s.min_score
    if min_score is None:
        min_score = 0.1 if isinstance(embedder, HashEmbedder) else 0.3
    return KnowledgeService(provider, embedder, store, s.chunk_size, s.chunk_overlap, s.top_k,
                            min_score)


def create_app(settings: Settings | None = None, provider: ChatProvider | None = None,
               embedder: Embedder | None = None, store: VectorStore | None = None) -> FastAPI:
    settings = settings or Settings()
    if settings.internal_jwt_secret is None:
        raise RuntimeError("AI_INTERNAL_JWT_SECRET must be set")
    secret = settings.internal_jwt_secret.get_secret_value()
    embedder = embedder or build_embedder(settings)
    store = store or build_store(settings, embedder)
    if provider is None:
        provider = build_chat_provider(settings)
    service = build_service(settings, provider, embedder, store)
    log.info("answer mode: %s, embedder: %s", service.mode, embedder.id)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if isinstance(store, PgVectorStore):
            store.open()
        yield
        if isinstance(store, PgVectorStore):
            store.close()

    app = FastAPI(title="AI service", lifespan=lifespan)

    def caller(authorization: Annotated[str | None, Header()] = None) -> Caller:
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(401, "missing internal token")
        try:
            return verify_internal_token(authorization.removeprefix("Bearer "), secret,
                                         settings.internal_jwt_audience,
                                         settings.internal_jwt_issuer)
        except AuthError as e:
            log.warning("rejected internal token: %s", e)
            raise HTTPException(401, "invalid internal token") from e

    CallerDep = Annotated[Caller, Depends(caller)]

    def deadline(x_timeout_ms: Annotated[int | None, Header(gt=0)] = None) -> float | None:
        # The API's remaining budget for this call. Provider attempts, retries and fallback
        # stop when it runs out, so the API gets an error back instead of timing out.
        return None if x_timeout_ms is None else time.monotonic() + x_timeout_ms / 1000

    DeadlineDep = Annotated[float | None, Depends(deadline)]

    @app.exception_handler(ProviderError)
    async def provider_error(_: Request, e: ProviderError) -> JSONResponse:
        log.error("provider error: %s", e)
        if not e.retryable:
            return JSONResponse({"error": "provider_error",
                                 "detail": "The model provider rejected the request."},
                                status_code=502)
        if e.provider == "embeddings":
            # Embeddings have no fallback provider, and without them nothing can be searched.
            body = {"error": "embeddings_unavailable",
                    "detail": "The embedding provider is unavailable, so documents can't be "
                              "indexed or searched right now. Try again shortly."}
        else:
            body = {"error": "provider_unavailable",
                    "detail": "The model provider is unavailable. Try again shortly."}
        return JSONResponse(body, status_code=503, headers={"Retry-After": "10"})

    @app.get("/healthz")
    def healthz() -> dict:
        return {"status": "ok", "mode": service.mode, "embedder": embedder.id}

    # Sync handlers: FastAPI runs them in a threadpool, so blocking HTTP/DB calls are fine.
    @app.put("/v1/documents/{document_id}")
    def put_document(document_id: str, body: DocumentIn, who: CallerDep,
                     until: DeadlineDep) -> DocumentOut:
        n = service.ingest(who.workspace_id, document_id, body.title, body.content, until)
        return DocumentOut(document_id=document_id, chunks=n, embedder=embedder.id)

    @app.delete("/v1/documents/{document_id}", status_code=204)
    def delete_document(document_id: str, who: CallerDep) -> None:
        service.delete(who.workspace_id, document_id)

    @app.post("/v1/answers")
    def answer(body: QuestionIn, who: CallerDep, until: DeadlineDep) -> AnswerOut:
        result = service.answer(who.workspace_id, body.question, until)
        return AnswerOut(
            answer=result.text,
            mode=result.mode,
            sources=[SourceOut(citation=n, document_id=h.document_id, title=h.title,
                               snippet=h.text[:300], score=round(h.score, 3))
                     for n, h in result.sources],
        )

    return app
