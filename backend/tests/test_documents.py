from dataclasses import replace
from datetime import datetime

import sqlite3

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.main import create_app
from app.models import Document, DocumentShare
from tests.conftest import auth

EMPTY = {"type": "doc", "content": [{"type": "paragraph"}]}
CONTENT = {
    "type": "doc",
    "content": [
        {"type": "heading", "attrs": {"level": 1}, "content": [{"type": "text", "text": "Plan"}]},
        {"type": "paragraph", "content": [
            {"type": "text", "marks": [{"type": "bold"}], "text": "Bold"},
            {"type": "text", "text": " and plain"},
        ]},
        {"type": "bulletList", "content": [
            {"type": "listItem", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "one"}]}]},
        ]},
    ],
}


def create(client, headers, **body):
    response = client.post("/documents", json=body or None, headers=headers)
    assert response.status_code == 201
    return response.json()


def share_with_bob(client, doc, bob):
    with Session(client.app.state.engine) as session:
        session.add(DocumentShare(document_id=doc["id"], user_id=client.get("/me", headers=bob).json()["id"]))
        session.commit()


def assert_utc(timestamp):
    assert datetime.fromisoformat(timestamp).utcoffset().total_seconds() == 0


def test_requires_token(client):
    assert client.get("/documents").status_code == 401
    assert client.post("/documents").status_code == 401
    assert client.get("/documents/1").status_code == 401
    assert client.patch("/documents/1", json={"title": "x"}).status_code == 401
    assert client.put("/documents/1/content", json={"content": CONTENT}).status_code == 401


def test_create_then_list_as_owned(client, alice):
    alice_me = client.get("/me", headers=alice).json()
    doc = create(client, alice)
    assert doc["title"] == "Untitled document"
    assert doc["content"] == EMPTY
    assert doc["seed_html"] is None
    assert doc["owner"] == alice_me
    assert doc["share_count"] == 0
    assert_utc(doc["updated_at"])
    newer = create(client, alice, title="  Notes  ")
    assert newer["title"] == "Notes"

    listing = client.get("/documents", headers=alice).json()
    owned_ids = [item["id"] for item in listing["owned"]]
    assert owned_ids[:2] == [newer["id"], doc["id"]]
    assert listing["owned"][0] == {
        "id": newer["id"],
        "title": "Notes",
        "owner": alice_me,
        "share_count": 0,
        "updated_at": newer["updated_at"],
    }
    assert listing["shared"] == []


def test_save_round_trip(client, alice):
    doc = create(client, alice)
    renamed = client.patch(f"/documents/{doc['id']}", json={"title": " Plan "}, headers=alice)
    assert renamed.status_code == 200
    assert renamed.json()["title"] == "Plan"
    assert renamed.json()["content"] == EMPTY
    assert datetime.fromisoformat(renamed.json()["updated_at"]) > datetime.fromisoformat(doc["updated_at"])
    saved = client.put(f"/documents/{doc['id']}/content", json={"content": CONTENT}, headers=alice)
    assert saved.status_code == 200
    assert saved.json()["title"] == "Plan"
    assert datetime.fromisoformat(saved.json()["updated_at"]) > datetime.fromisoformat(renamed.json()["updated_at"])
    assert_utc(saved.json()["updated_at"])

    loaded = client.get(f"/documents/{doc['id']}", headers=alice).json()
    assert loaded == saved.json()
    assert loaded["content"] == CONTENT
    assert client.get("/documents", headers=alice).json()["owned"][0]["id"] == doc["id"]


def test_seeded_document_returns_seed_html_until_content_saved(client, alice):
    alice_me = client.get("/me", headers=alice).json()
    seeded = client.get("/documents", headers=alice).json()["owned"][0]
    assert seeded["owner"] == alice_me
    assert seeded["share_count"] == 1
    doc = client.get(f"/documents/{seeded['id']}", headers=alice).json()
    assert doc["owner"] == alice_me
    assert doc["share_count"] == 1
    assert doc["content"] == EMPTY
    assert doc["seed_html"].startswith("<p>This document is shared with Bob.")

    renamed = client.patch(f"/documents/{doc['id']}", json={"title": "Renamed"}, headers=alice).json()
    assert renamed["seed_html"] == doc["seed_html"]
    saved = client.put(f"/documents/{doc['id']}/content", json={"content": CONTENT}, headers=alice).json()
    assert saved["seed_html"] is None
    assert client.get(f"/documents/{doc['id']}", headers=alice).json()["seed_html"] is None


def test_saved_content_wins_over_legacy_seed_html(client, alice):
    doc = create(client, alice)
    with Session(client.app.state.engine) as session:
        row = session.get(Document, doc["id"])
        row.content = CONTENT
        row.seed_html = "<p>legacy</p>"
        session.add(row)
        session.commit()

    loaded = client.get(f"/documents/{doc['id']}", headers=alice).json()
    assert loaded["content"] == CONTENT
    assert loaded["seed_html"] is None


def test_other_users_get_404(client, alice, bob):
    doc = create(client, alice)
    assert client.get(f"/documents/{doc['id']}", headers=bob).status_code == 404
    assert client.patch(f"/documents/{doc['id']}", json={"title": "Mine"}, headers=bob).status_code == 404
    assert client.put(f"/documents/{doc['id']}/content", json={"content": CONTENT}, headers=bob).status_code == 404
    assert client.get(f"/documents/{doc['id']}", headers=alice).json() == doc
    for missing in (987654, 2**40):
        assert client.get(f"/documents/{missing}", headers=alice).status_code == 404


def test_share_grants_content_write_but_not_rename(client, alice, bob):
    alice_me = client.get("/me", headers=alice).json()
    doc = create(client, alice, title="Shared plan")
    share_with_bob(client, doc, bob)

    assert client.get(f"/documents/{doc['id']}", headers=bob).status_code == 200
    put = client.put(f"/documents/{doc['id']}/content", json={"content": CONTENT}, headers=bob)
    assert put.status_code == 200
    assert put.json()["owner"] == alice_me
    assert put.json()["share_count"] == 1
    assert client.patch(f"/documents/{doc['id']}", json={"title": "Bob edit"}, headers=bob).status_code == 403
    loaded = client.get(f"/documents/{doc['id']}", headers=alice).json()
    assert loaded["content"] == CONTENT
    assert loaded["title"] == "Shared plan"
    assert loaded["owner"] == alice_me
    assert loaded["share_count"] == 1

    shared = client.get("/documents", headers=bob).json()["shared"]
    assert {
        "id": doc["id"],
        "title": "Shared plan",
        "owner": alice_me,
        "share_count": 1,
        "updated_at": put.json()["updated_at"],
    } in shared
    assert doc["id"] not in [item["id"] for item in client.get("/documents", headers=bob).json()["owned"]]


@pytest.mark.parametrize("body", [{"title": "   "}, {"title": "x" * 201}, {"title": "bad\x00title"}, {}])
def test_invalid_rename(client, alice, body):
    doc = create(client, alice)
    assert client.patch(f"/documents/{doc['id']}", json=body, headers=alice).status_code == 422


@pytest.mark.parametrize(
    "body", [{"content": {"type": "paragraph"}}, {"content": ["not", "an", "object"]}, {"title": "Plan"}],
)
def test_invalid_content(client, alice, body):
    doc = create(client, alice)
    assert client.put(f"/documents/{doc['id']}/content", json=body, headers=alice).status_code == 422


def test_invalid_create_title(client, alice):
    assert client.post("/documents", json={"title": " "}, headers=alice).status_code == 422


def test_documents_persist_across_restarts(tmp_path, settings):
    file_settings = replace(settings, database_url=f"sqlite:///{tmp_path / 'docs.db'}")
    with TestClient(create_app(file_settings)) as first:
        headers = auth(first, "alice@ajaia.test", settings.demo_password)
        doc = create(first, headers)
        assert first.patch(f"/documents/{doc['id']}", json={"title": "Kept"}, headers=headers).status_code == 200
        saved = first.put(f"/documents/{doc['id']}/content", json={"content": CONTENT}, headers=headers)
        assert saved.status_code == 200

    with TestClient(create_app(file_settings)) as second:
        headers = auth(second, "alice@ajaia.test", settings.demo_password)
        loaded = second.get(f"/documents/{doc['id']}", headers=headers).json()
        assert loaded["title"] == "Kept"
        assert loaded["content"] == CONTENT
        assert loaded == saved.json()


def test_startup_adds_content_column_to_existing_database(tmp_path, settings):
    path = tmp_path / "legacy.db"
    file_settings = replace(settings, database_url=f"sqlite:///{path}")
    with TestClient(create_app(file_settings)):
        pass
    with sqlite3.connect(path) as legacy:
        legacy.execute("ALTER TABLE document DROP COLUMN content")
        assert legacy.execute("SELECT count(*) FROM document").fetchone()[0] == 1

    with TestClient(create_app(file_settings)) as client:
        headers = auth(client, "alice@ajaia.test", settings.demo_password)
        doc_id = client.get("/documents", headers=headers).json()["owned"][0]["id"]
        assert client.get(f"/documents/{doc_id}", headers=headers).json()["content"] == EMPTY
        put = client.put(f"/documents/{doc_id}/content", json={"content": CONTENT}, headers=headers)
        assert put.status_code == 200
        assert client.get(f"/documents/{doc_id}", headers=headers).json()["content"] == CONTENT
