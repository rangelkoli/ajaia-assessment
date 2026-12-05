import pytest
from sqlalchemy import inspect

from app.config import load_settings


def test_health(client):
    assert client.get("/health").json() == {"ok": True}


def test_tables_created(client):
    tables = set(inspect(client.app.state.engine).get_table_names())
    assert {"user", "document", "documentshare"} <= tables


def test_missing_secret_key_fails(monkeypatch):
    monkeypatch.delenv("SECRET_KEY", raising=False)
    with pytest.raises(RuntimeError, match="SECRET_KEY is required"):
        load_settings()


def test_short_secret_key_fails(monkeypatch):
    monkeypatch.setenv("SECRET_KEY", "change-me")
    with pytest.raises(RuntimeError, match="SECRET_KEY must be at least 32 bytes"):
        load_settings()


@pytest.mark.parametrize("raw", ["postgresql://u:p@h/db", "postgres://u:p@h/db"])
def test_postgres_url_normalized(monkeypatch, raw):
    monkeypatch.setenv("SECRET_KEY", "test-signing-key-at-least-32-bytes")
    monkeypatch.setenv("DATABASE_URL", raw)
    assert load_settings().database_url == "postgresql+psycopg://u:p@h/db"
