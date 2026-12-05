from dataclasses import replace
from datetime import datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from app.main import create_app
from tests.conftest import auth

CONTENT = {
    "type": "doc",
    "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Shared note"}]}],
}


def create_doc(client, headers, title="Sharing test"):
    response = client.post("/documents", json={"title": title}, headers=headers)
    assert response.status_code == 201
    return response.json()


def assert_utc(timestamp):
    assert datetime.fromisoformat(timestamp).utcoffset().total_seconds() == 0


def test_shares_require_token(client):
    assert client.get("/documents/1/shares").status_code == 401
    assert client.post("/documents/1/shares", json={"email": "carol@ajaia.test"}).status_code == 401
    assert client.delete("/documents/1/shares/2").status_code == 401


def test_share_lifecycle(client, alice, bob, carol):
    alice_me = client.get("/me", headers=alice).json()
    bob_me = client.get("/me", headers=bob).json()
    carol_me = client.get("/me", headers=carol).json()

    seeded = client.get("/documents", headers=alice).json()["owned"][0]
    doc_id = seeded["id"]
    assert seeded["share_count"] == 1
    assert seeded["owner"] == alice_me
    assert [item["user"] for item in client.get(f"/documents/{doc_id}/shares", headers=alice).json()] == [bob_me]

    created = client.post(
        f"/documents/{doc_id}/shares",
        json={"email": "  CAROL@Ajaia.test "},
        headers=alice,
    )
    assert created.status_code == 201
    created_data = created.json()
    assert created_data["user"] == carol_me
    assert_utc(created_data["shared_at"])

    shares = client.get(f"/documents/{doc_id}/shares", headers=alice).json()
    assert [item["user"] for item in shares] == [carol_me, bob_me]
    for item in shares:
        assert_utc(item["shared_at"])

    assert client.get("/documents", headers=alice).json()["owned"][0]["share_count"] == 2
    assert client.get(f"/documents/{doc_id}", headers=alice).json()["share_count"] == 2

    carol_listing = client.get("/documents", headers=carol).json()
    assert carol_listing["owned"] == []
    assert len(carol_listing["shared"]) == 1
    assert carol_listing["shared"][0]["id"] == doc_id
    assert carol_listing["shared"][0]["owner"] == alice_me
    assert carol_listing["shared"][0]["share_count"] == 2

    loaded = client.get(f"/documents/{doc_id}", headers=carol)
    assert loaded.status_code == 200
    assert loaded.json()["owner"] == alice_me
    assert loaded.json()["share_count"] == 2

    saved = client.put(f"/documents/{doc_id}/content", json={"content": CONTENT}, headers=carol)
    assert saved.status_code == 200
    assert saved.json()["content"] == CONTENT
    assert saved.json()["owner"] == alice_me
    assert saved.json()["share_count"] == 2

    assert client.patch(f"/documents/{doc_id}", json={"title": "Carol title"}, headers=carol).status_code == 403

    revoked = client.delete(f"/documents/{doc_id}/shares/{carol_me['id']}", headers=alice)
    assert revoked.status_code == 204
    assert revoked.content == b""

    assert client.get(f"/documents/{doc_id}", headers=carol).status_code == 404
    assert client.put(f"/documents/{doc_id}/content", json={"content": CONTENT}, headers=carol).status_code == 404
    assert client.get("/documents", headers=carol).json()["shared"] == []

    assert client.get("/documents", headers=alice).json()["owned"][0]["share_count"] == 1
    assert client.get(f"/documents/{doc_id}", headers=alice).json()["share_count"] == 1
    assert [item["user"] for item in client.get(f"/documents/{doc_id}/shares", headers=alice).json()] == [bob_me]


def test_share_rejections(client, alice, bob, carol):
    alice_id = client.get("/me", headers=alice).json()["id"]
    bob_id = client.get("/me", headers=bob).json()["id"]
    carol_id = client.get("/me", headers=carol).json()["id"]
    doc = create_doc(client, alice)
    doc_id = doc["id"]

    unknown = client.post(f"/documents/{doc_id}/shares", json={"email": "nobody@ajaia.test"}, headers=alice)
    assert unknown.status_code == 404
    assert unknown.json() == {"detail": "No account found for that email"}

    self_share = client.post(f"/documents/{doc_id}/shares", json={"email": " ALICE@AJAIA.TEST "}, headers=alice)
    assert self_share.status_code == 422
    assert self_share.json() == {"detail": "You already own this document"}

    assert client.post(f"/documents/{doc_id}/shares", json={"email": "carol@ajaia.test"}, headers=alice).status_code == 201
    dup = client.post(f"/documents/{doc_id}/shares", json={"email": "CAROL@ajaia.test"}, headers=alice)
    assert dup.status_code == 409
    assert dup.json() == {"detail": "Already shared with this user"}

    for missing_user_id in (bob_id, alice_id, 987654, 0, -1, 2**40):
        resp = client.delete(f"/documents/{doc_id}/shares/{missing_user_id}", headers=alice)
        assert resp.status_code == 404
        assert resp.json() == {"detail": "Share not found"}

    assert client.delete(f"/documents/{doc_id}/shares/{carol_id}", headers=alice).status_code == 204
    assert client.delete(f"/documents/{doc_id}/shares/{carol_id}", headers=alice).status_code == 404


@pytest.mark.parametrize(
    "bad_email",
    [
        "",
        "   ",
        "not-an-email",
        "@ajaia.test",
        "carol@ajaia",
        "carol @ajaia.test",
        "carol\x00@ajaia.test",
        "carol@ajaia.test\x00",
        "a" * 245 + "@ajaia.test",
    ],
)
def test_share_invalid_email_rejected(client, alice, bad_email):
    doc = create_doc(client, alice)
    response = client.post(f"/documents/{doc['id']}/shares", json={"email": bad_email}, headers=alice)
    assert response.status_code == 422


def test_share_authorization_boundaries(client, alice, bob, carol):
    bob_id = client.get("/me", headers=bob).json()["id"]
    carol_id = client.get("/me", headers=carol).json()["id"]
    doc = create_doc(client, alice, title="Team doc")
    doc_id = doc["id"]
    assert client.post(f"/documents/{doc_id}/shares", json={"email": "bob@ajaia.test"}, headers=alice).status_code == 201

    assert client.get(f"/documents/{doc_id}/shares", headers=bob).status_code == 403
    assert (
        client.post(f"/documents/{doc_id}/shares", json={"email": "carol@ajaia.test"}, headers=bob).status_code
        == 403
    )
    assert client.delete(f"/documents/{doc_id}/shares/{bob_id}", headers=bob).status_code == 403
    assert client.delete(f"/documents/{doc_id}/shares/{carol_id}", headers=bob).status_code == 403

    assert client.get(f"/documents/{doc_id}/shares", headers=carol).status_code == 404
    assert (
        client.post(f"/documents/{doc_id}/shares", json={"email": "carol@ajaia.test"}, headers=carol).status_code
        == 404
    )
    assert client.delete(f"/documents/{doc_id}/shares/{bob_id}", headers=carol).status_code == 404

    for missing_doc_id in (987654, 0, -1, 2**40):
        assert client.get(f"/documents/{missing_doc_id}/shares", headers=alice).status_code == 404
        assert (
            client.post(f"/documents/{missing_doc_id}/shares", json={"email": "carol@ajaia.test"}, headers=alice)
            .status_code
            == 404
        )
        assert client.delete(f"/documents/{missing_doc_id}/shares/{bob_id}", headers=alice).status_code == 404


def test_list_documents_avoids_n_plus_one_queries(client, alice, bob, carol):
    for index in range(5):
        doc = create_doc(client, alice, title=f"Doc {index}")
        assert (
            client.post(f"/documents/{doc['id']}/shares", json={"email": "bob@ajaia.test"}, headers=alice).status_code
            == 201
        )
        if index % 2 == 0:
            assert (
                client.post(
                    f"/documents/{doc['id']}/shares", json={"email": "carol@ajaia.test"}, headers=alice
                ).status_code
                == 201
            )

    queries: list[str] = []

    def count_query(_conn, _cursor, statement, _parameters, _context, _executemany):
        queries.append(statement)

    event.listen(client.app.state.engine, "before_cursor_execute", count_query)
    try:
        alice_listing = client.get("/documents", headers=alice)
        bob_listing = client.get("/documents", headers=bob)
    finally:
        event.remove(client.app.state.engine, "before_cursor_execute", count_query)

    assert alice_listing.status_code == 200
    assert bob_listing.status_code == 200
    assert len(alice_listing.json()["owned"]) >= 6
    assert len(bob_listing.json()["shared"]) >= 6
    assert len(queries) == 6


def test_shares_persist_across_restarts(tmp_path, settings):
    file_settings = replace(settings, database_url=f"sqlite:///{tmp_path / 'shares.db'}")
    with TestClient(create_app(file_settings)) as first:
        alice_headers = auth(first, "alice@ajaia.test", settings.demo_password)
        carol_headers = auth(first, "carol@ajaia.test", settings.demo_password)
        alice_me = first.get("/me", headers=alice_headers).json()
        carol_me = first.get("/me", headers=carol_headers).json()

        doc = create_doc(first, alice_headers, title="Persisted Share")
        created = first.post(
            f"/documents/{doc['id']}/shares",
            json={"email": "carol@ajaia.test"},
            headers=alice_headers,
        )
        assert created.status_code == 201
        initial_shares = first.get(f"/documents/{doc['id']}/shares", headers=alice_headers).json()
        assert len(initial_shares) == 1

    with TestClient(create_app(file_settings)) as second:
        alice_headers = auth(second, "alice@ajaia.test", settings.demo_password)
        carol_headers = auth(second, "carol@ajaia.test", settings.demo_password)

        assert second.get(f"/documents/{doc['id']}/shares", headers=alice_headers).json() == initial_shares
        assert second.get(f"/documents/{doc['id']}", headers=alice_headers).json()["share_count"] == 1

        carol_shared = second.get("/documents", headers=carol_headers).json()["shared"]
        assert len(carol_shared) == 1
        assert carol_shared[0]["id"] == doc["id"]
        assert carol_shared[0]["owner"] == alice_me
        assert carol_shared[0]["share_count"] == 1

        saved = second.put(f"/documents/{doc['id']}/content", json={"content": CONTENT}, headers=carol_headers)
        assert saved.status_code == 200
        assert second.delete(f"/documents/{doc['id']}/shares/{carol_me['id']}", headers=alice_headers).status_code == 204

    with TestClient(create_app(file_settings)) as third:
        alice_headers = auth(third, "alice@ajaia.test", settings.demo_password)
        carol_headers = auth(third, "carol@ajaia.test", settings.demo_password)

        assert third.get(f"/documents/{doc['id']}", headers=carol_headers).status_code == 404
        assert third.get("/documents", headers=carol_headers).json()["shared"] == []
        assert third.get(f"/documents/{doc['id']}/shares", headers=alice_headers).json() == []
        loaded = third.get(f"/documents/{doc['id']}", headers=alice_headers).json()
        assert loaded["share_count"] == 0
        assert loaded["content"] == CONTENT
