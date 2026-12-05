from contextlib import asynccontextmanager

import anyio
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlmodel import Session, SQLModel

from app.collab import CollabHub
from app.config import Settings, load_settings
from app.db import add_document_content_column, make_engine
from app.routes.auth import router as auth_router
from app.routes.collab import router as collab_router
from app.routes.documents import router as documents_router
from app.routes.shares import router as shares_router
from app.security import LoginRateLimiter
from app.seed import seed


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        engine = make_engine(settings.database_url)
        # ponytail: create_all plus one hand-rolled column add; switch to Alembic at the next schema change
        try:
            SQLModel.metadata.create_all(engine)
            add_document_content_column(engine)
            with Session(engine) as session:
                seed(session, settings.demo_password)
            app.state.settings = settings
            app.state.engine = engine
            app.state.login_limiter = LoginRateLimiter()
            async with anyio.create_task_group() as task_group:
                app.state.collab = CollabHub(engine, task_group)
                yield
                await app.state.collab.close()
                task_group.cancel_scope.cancel()
        finally:
            engine.dispose()

    app = FastAPI(title="Ajaia Docs API", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[settings.cors_origin],
        allow_methods=["*"],
        allow_headers=["Authorization", "Content-Type"],
    )
    app.include_router(auth_router)
    app.include_router(collab_router)
    app.include_router(documents_router)
    app.include_router(shares_router)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_request: Request, error: RequestValidationError) -> JSONResponse:
        detail = [
            {key: item[key] for key in ("loc", "msg", "type")}
            for item in error.errors()
        ]
        return JSONResponse(status_code=422, content={"detail": detail})

    @app.get("/health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    return app
