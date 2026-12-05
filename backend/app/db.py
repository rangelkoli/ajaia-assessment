from collections.abc import Iterator

from fastapi import Request
from sqlalchemy import Engine, inspect, text
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine


def make_engine(url: str) -> Engine:
    if url.startswith("sqlite"):
        kwargs: dict = {"connect_args": {"check_same_thread": False}}
        if url == "sqlite://":
            kwargs["poolclass"] = StaticPool  # one shared in-memory DB across threads
        return create_engine(url, **kwargs)
    # pre_ping: Neon closes idle connections, so check before reuse.
    return create_engine(url, pool_pre_ping=True)


def add_document_content_column(engine: Engine) -> None:
    if engine.dialect.name == "postgresql":
        with engine.begin() as connection:
            connection.execute(text("ALTER TABLE document ADD COLUMN IF NOT EXISTS content JSON"))
        return
    if "content" not in {column["name"] for column in inspect(engine).get_columns("document")}:
        with engine.begin() as connection:
            connection.execute(text("ALTER TABLE document ADD COLUMN content JSON"))


def get_session(request: Request) -> Iterator[Session]:
    with Session(request.app.state.engine) as session:
        yield session
