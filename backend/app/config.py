import os
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str
    secret_key: str
    cors_origin: str
    demo_password: str


def _normalize_db_url(url: str) -> str:
    # Neon and Render hand out postgres:// URLs; SQLAlchemy needs the psycopg 3 driver named.
    return re.sub(r"^postgres(ql)?://", "postgresql+psycopg://", url)


def load_settings() -> Settings:
    secret_key = os.environ.get("SECRET_KEY")
    if not secret_key:
        raise RuntimeError("SECRET_KEY is required")
    if len(secret_key.encode("utf-8")) < 32:
        raise RuntimeError("SECRET_KEY must be at least 32 bytes")
    return Settings(
        database_url=_normalize_db_url(os.environ.get("DATABASE_URL", "sqlite:///./dev.db")),
        secret_key=secret_key,
        cors_origin=os.environ.get("CORS_ORIGIN", "http://localhost:3000"),
        demo_password=os.environ.get("DEMO_PASSWORD", "ajaia-demo-2026"),
    )
