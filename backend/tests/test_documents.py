from dataclasses import replace
from datetime import datetime

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.main import create_app
from app.models import DocumentShare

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


def auth(client, email, password):
    response = client.post("/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['token']}"}


@pytest.fixture
def alice(client, settings):
    return auth(client, "alice@ajaia.test", settings.demo_password)


@pytest.fixture
def bob(client, settings):
    return auth(client, "bob@ajaia.test", settings.demo_password)


def create(client, headers, **body):
    response = client.post("/documents", json=body or None, headers=headers)
    assert response.status_code == 201
    return response.json()


def assert_utc(timestamp):
    assert datetime.fromisoformat(timestamp).utcoffset().total_seconds() == 0


def test_requires_token(client):
    assert client.get("/documents").status_code == 401
    assert client.post("/documents").status_code == 401
    assert client.get("/documents/1").status_code == 401
    assert client.put("/documents/1", json={"title": "x", "content": CONTENT}).status_code == 401


def test_create_then_list_as_owned(client, alice):
    doc = create(client, alice)
    assert doc["title"] == "Untitled document"
    assert doc["content"] == {"type": "doc", "content": []}
    assert_utc(doc["updated_at"])
    newer = create(client, alice, title="  Notes  ")
    assert newer["title"] == "Notes"

    listing = client.get("/documents", headers=alice).json()
    owned_ids = [item["id"] for item in listing["owned"]]
    assert owned_ids[:2] == [newer["id"], doc["id"]]
    assert listing["owned"][0] == {"id": newer["id"], "title": "Notes", "updated_at": newer["updated_at"]}
    assert listing["shared"] == []


def test_save_round_trip(client, alice):
    doc = create(client, alice)
    saved = client.put(f"/documents/{doc['id']}", json={"title": " Plan ", "content": CONTENT}, headers=alice)
    assert saved.status_code == 200
    assert saved.json()["title"] == "Plan"
    assert datetime.fromisoformat(saved.json()["updated_at"]) > datetime.fromisoformat(doc["updated_at"])
    assert_utc(saved.json()["updated_at"])

    loaded = client.get(f"/documents/{doc['id']}", headers=alice).json()
    assert loaded == saved.json()
    assert loaded["content"] == CONTENT
    assert client.get("/documents", headers=alice).json()["owned"][0]["id"] == doc["id"]


def test_seeded_document_without_content_reads_as_empty_doc(client, alice):
    seeded = client.get("/documents", headers=alice).json()["owned"][0]
    doc = client.get(f"/documents/{seeded['id']}", headers=alice).json()
    assert doc["content"] == {"type": "doc", "content": []}


def test_other_users_get_404(client, alice, bob):
    doc = create(client, alice)
    assert client.get(f"/documents/{doc['id']}", headers=bob).status_code == 404
    put = client.put(f"/documents/{doc['id']}", json={"title": "Mine", "content": CONTENT}, headers=bob)
    assert put.status_code == 404
    assert client.get(f"/documents/{doc['id']}", headers=alice).json()["title"] == "Untitled document"
    for missing in (987654, 2**40):
        assert client.get(f"/documents/{missing}", headers=alice).status_code == 404


def test_share_grants_read_and_write(client, alice, bob):
    doc = create(client, alice, title="Shared plan")
    with Session(client.app.state.engine) as session:
        bob_id = client.get("/me", headers=bob).json()["id"]
        session.add(DocumentShare(document_id=doc["id"], user_id=bob_id))
        session.commit()

    assert client.get(f"/documents/{doc['id']}", headers=bob).status_code == 200
    put = client.put(f"/documents/{doc['id']}", json={"title": "Bob edit", "content": CONTENT}, headers=bob)
    assert put.status_code == 200
    assert client.get(f"/documents/{doc['id']}", headers=alice).json()["content"] == CONTENT

    shared = client.get("/documents", headers=bob).json()["shared"]
    assert {"id": doc["id"], "title": "Bob edit", "updated_at": put.json()["updated_at"]} in shared
    assert doc["id"] not in [item["id"] for item in client.get("/documents", headers=bob).json()["owned"]]


@pytest.mark.parametrize(
    "body",
    [
        {"title": "   ", "content": CONTENT},
        {"title": "x" * 201, "content": CONTENT},
        {"title": "bad\x00title", "content": CONTENT},
        {"title": "Plan", "content": {"type": "paragraph"}},
        {"title": "Plan", "content": ["not", "an", "object"]},
        {"title": "Plan"},
        {"content": CONTENT},
    ],
)
def test_invalid_update(client, alice, body):
    doc = create(client, alice)
    assert client.put(f"/documents/{doc['id']}", json=body, headers=alice).status_code == 422


def test_invalid_create_title(client, alice):
    assert client.post("/documents", json={"title": " "}, headers=alice).status_code == 422


def test_documents_persist_across_restarts(tmp_path, settings):
    file_settings = replace(settings, database_url=f"sqlite:///{tmp_path / 'docs.db'}")
    with TestClient(create_app(file_settings)) as first:
        headers = auth(first, "alice@ajaia.test", settings.demo_password)
        doc = create(first, headers)
        saved = first.put(f"/documents/{doc['id']}", json={"title": "Kept", "content": CONTENT}, headers=headers)

    with TestClient(create_app(file_settings)) as second:
        headers = auth(second, "alice@ajaia.test", settings.demo_password)
        assert second.get(f"/documents/{doc['id']}", headers=headers).json() == saved.json()
