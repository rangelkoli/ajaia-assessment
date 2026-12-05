from datetime import datetime, timezone

from sqlalchemy import JSON, Column
from sqlmodel import Field, SQLModel

CURSOR_COLORS = ("#2563eb", "#9333ea", "#db2777", "#dc2626", "#c2410c", "#15803d", "#0e7490", "#4338ca")


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    email: str = Field(unique=True, index=True)
    name: str
    color: str
    password_hash: str
    created_at: datetime = Field(default_factory=utcnow)


class Document(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    owner_id: int = Field(foreign_key="user.id", index=True)
    title: str
    content: dict | None = Field(default=None, sa_column=Column(JSON))
    ydoc_state: bytes | None = None
    seed_html: str | None = None
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class DocumentShare(SQLModel, table=True):
    document_id: int = Field(foreign_key="document.id", primary_key=True)
    user_id: int = Field(foreign_key="user.id", primary_key=True, index=True)
    created_at: datetime = Field(default_factory=utcnow)
