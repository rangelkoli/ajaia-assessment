from dataclasses import replace

import pytest
from fastapi.testclient import TestClient
from pycrdt import Doc
from sqlmodel import Session
from starlette.websockets import WebSocketDisconnect

from app.main import create_app
from app.models import Document
from tests.conftest import auth, body_text, collab, read_text, receive_one, sync, write, write_text

pytestmark = pytest.mark.timeout(15)


def create_doc(client, headers, title="Live doc"):
    response = client.post("/documents", json={"title": title}, headers=headers)
    assert response.status_code == 201
    return response.json()["id"]


def share(client, doc_id, owner, email):
    assert client.post(f"/documents/{doc_id}/shares", json={"email": email}, headers=owner).status_code == 201


def assert_closed(client, path, subprotocols, code):
    with client.websocket_connect(path, subprotocols=subprotocols) as ws:
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_bytes()
    assert closed.value.code == code


def test_missing_or_bad_token_closes_4401(client, alice):
    doc_id = create_doc(client, alice)
    path = f"/ws/collab/{doc_id}"
    assert_closed(client, path, ["ajaia.collab"], 4401)
    assert_closed(client, path, ["ajaia.collab", "not-a-jwt"], 4401)
    assert_closed(client, path, [], 4401)


def test_accepts_with_collab_subprotocol(client, alice):
    with collab(client, create_doc(client, alice), alice) as ws:
        assert ws.accepted_subprotocol == "ajaia.collab"


def test_stranger_and_missing_document_close_4403(client, alice, carol):
    token = carol["Authorization"].removeprefix("Bearer ")
    assert_closed(client, f"/ws/collab/{create_doc(client, alice)}", ["ajaia.collab", token], 4403)
    for missing in (987654, 0, 2**40):
        assert_closed(client, f"/ws/collab/{missing}", ["ajaia.collab", token], 4403)


def test_owner_and_shared_user_converge(client, alice, bob):
    doc_id = create_doc(client, alice)
    share(client, doc_id, alice, "bob@ajaia.test")
    with collab(client, doc_id, alice) as alice_ws, collab(client, doc_id, bob) as bob_ws:
        alice_doc, bob_doc = Doc(), Doc()
        sync(alice_ws, alice_doc)
        sync(bob_ws, bob_doc)

        write(alice_ws, alice_doc, "from alice")
        while "from alice" not in body_text(bob_doc):
            receive_one(bob_ws, bob_doc)

        write(bob_ws, bob_doc, "from bob")
        while "from bob" not in body_text(alice_doc):
            receive_one(alice_ws, alice_doc)

    assert body_text(alice_doc) == body_text(bob_doc)
    assert "<paragraph>from alice</paragraph>" in body_text(bob_doc)


def test_content_persists_after_room_closes(tmp_path, settings):
    file_settings = replace(settings, database_url=f"sqlite:///{tmp_path / 'collab.db'}")
    with TestClient(create_app(file_settings)) as first:
        alice = auth(first, "alice@ajaia.test", settings.demo_password)
        doc_id = create_doc(first, alice)
        before = first.get(f"/documents/{doc_id}", headers=alice).json()["updated_at"]
        written = write_text(first, doc_id, alice, "kept")
        assert written == "<paragraph>kept</paragraph>"

        with Session(first.app.state.engine) as session:
            assert session.get(Document, doc_id).ydoc_state
        assert first.get(f"/documents/{doc_id}", headers=alice).json()["updated_at"] > before
        assert read_text(first, doc_id, alice) == written

    with TestClient(create_app(file_settings)) as second:
        alice = auth(second, "alice@ajaia.test", settings.demo_password)
        assert read_text(second, doc_id, alice) == written


def test_viewing_without_edits_does_not_bump_updated_at(client, alice):
    doc_id = create_doc(client, alice)
    before = client.get(f"/documents/{doc_id}", headers=alice).json()["updated_at"]
    assert read_text(client, doc_id, alice) == ""
    assert client.get(f"/documents/{doc_id}", headers=alice).json()["updated_at"] == before


def test_removing_share_closes_open_socket_with_4403(client, alice, bob):
    bob_id = client.get("/me", headers=bob).json()["id"]
    doc_id = create_doc(client, alice)
    share(client, doc_id, alice, "bob@ajaia.test")

    with collab(client, doc_id, alice) as alice_ws, collab(client, doc_id, bob) as bob_ws:
        alice_doc, bob_doc = Doc(), Doc()
        sync(alice_ws, alice_doc)
        sync(bob_ws, bob_doc)
        assert client.delete(f"/documents/{doc_id}/shares/{bob_id}", headers=alice).status_code == 204
        with pytest.raises(WebSocketDisconnect) as kicked:
            while True:
                receive_one(bob_ws, bob_doc)
        assert kicked.value.code == 4403

        write(alice_ws, alice_doc, "still open")

    with collab(client, doc_id, bob) as ws:
        with pytest.raises(WebSocketDisconnect) as rejected:
            ws.receive_bytes()
    assert rejected.value.code == 4403
