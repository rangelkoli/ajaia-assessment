import json
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient
from pycrdt import Doc, Encoder, YMessageType, create_awareness_message, handle_sync_message, read_message
from sqlmodel import Session
from starlette.websockets import WebSocketDisconnect

from app.collab import read_awareness, stamp_awareness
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


def identity(client, headers):
    me = client.get("/me", headers=headers).json()
    return {key: me[key] for key in ("id", "name", "color")}


def announce(ws, client_id, clock, state):
    encoder = Encoder()
    encoder.write_var_uint(1)
    encoder.write_var_uint(client_id)
    encoder.write_var_uint(clock)
    encoder.write_var_string(json.dumps(state))
    ws.send_bytes(create_awareness_message(encoder.to_bytes()))


def awaited_state(ws, doc, client_id):
    while True:
        message = ws.receive_bytes()
        if message[0] == YMessageType.AWARENESS:
            for entry_id, _clock, state in read_awareness(read_message(message[1:])):
                if entry_id == client_id:
                    return state
        elif (reply := handle_sync_message(message[1:], doc)) is not None:
            ws.send_bytes(reply)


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


def test_stamp_awareness_overwrites_user_and_keeps_removals():
    user = {"id": 7, "name": "Zoë", "color": "#123456"}
    update = stamp_awareness([(1, 3, {"user": {"name": "Mallory"}, "cursor": None}), (2, 5, None)], user)
    assert read_awareness(update) == [(1, 3, {"user": user, "cursor": None}), (2, 5, None)]
    with pytest.raises(ValueError):
        read_awareness(b"\x01\x01\x01\x02[]")


def test_awareness_carries_the_server_identity(client, alice, bob):
    doc_id = create_doc(client, alice)
    share(client, doc_id, alice, "bob@ajaia.test")
    with collab(client, doc_id, alice) as alice_ws, collab(client, doc_id, bob) as bob_ws:
        alice_doc, bob_doc = Doc(), Doc()
        sync(alice_ws, alice_doc)
        sync(bob_ws, bob_doc)
        announce(bob_ws, bob_doc.client_id, 1, {"user": {"id": 1, "name": "Mallory", "color": "#000"}, "editing": 1})
        state = awaited_state(alice_ws, alice_doc, bob_doc.client_id)
    assert state == {"user": identity(client, bob), "editing": 1}


def test_removing_share_removes_awareness(client, alice, bob):
    bob_id = client.get("/me", headers=bob).json()["id"]
    doc_id = create_doc(client, alice)
    share(client, doc_id, alice, "bob@ajaia.test")
    with collab(client, doc_id, alice) as alice_ws, collab(client, doc_id, bob) as bob_ws:
        alice_doc, bob_doc = Doc(), Doc()
        sync(alice_ws, alice_doc)
        sync(bob_ws, bob_doc)
        announce(bob_ws, bob_doc.client_id, 1, {})
        assert awaited_state(alice_ws, alice_doc, bob_doc.client_id) is not None
        assert client.delete(f"/documents/{doc_id}/shares/{bob_id}", headers=alice).status_code == 204
        assert awaited_state(alice_ws, alice_doc, bob_doc.client_id) is None


def test_dropped_socket_removes_awareness(client, alice, bob):
    doc_id = create_doc(client, alice)
    share(client, doc_id, alice, "bob@ajaia.test")
    with collab(client, doc_id, alice) as alice_ws:
        alice_doc, bob_doc = Doc(), Doc()
        sync(alice_ws, alice_doc)
        with collab(client, doc_id, bob) as bob_ws:
            sync(bob_ws, bob_doc)
            announce(bob_ws, bob_doc.client_id, 1, {})
            assert awaited_state(alice_ws, alice_doc, bob_doc.client_id) is not None
        assert awaited_state(alice_ws, alice_doc, bob_doc.client_id) is None


def test_relayed_awareness_stays_with_its_owner(client, alice):
    doc_id = create_doc(client, alice)
    with collab(client, doc_id, alice) as first_ws:
        first_doc, second_doc = Doc(), Doc()
        sync(first_ws, first_doc)
        with collab(client, doc_id, alice) as second_ws:
            sync(second_ws, second_doc)
            announce(first_ws, first_doc.client_id, 1, {"tab": 1})
            relayed = awaited_state(second_ws, second_doc, first_doc.client_id)
            announce(second_ws, first_doc.client_id, 1, relayed)
            sync(second_ws, second_doc)
        awareness = client.app.state.collab._rooms[doc_id].yroom.awareness
        assert awareness.states[first_doc.client_id] == {"tab": 1, "user": identity(client, alice)}


def test_newcomer_receives_current_awareness(client, alice, bob):
    doc_id = create_doc(client, alice)
    share(client, doc_id, alice, "bob@ajaia.test")
    with collab(client, doc_id, alice) as alice_ws:
        alice_doc, bob_doc = Doc(), Doc()
        sync(alice_ws, alice_doc)
        announce(alice_ws, alice_doc.client_id, 1, {})
        assert awaited_state(alice_ws, alice_doc, alice_doc.client_id) is not None
        with collab(client, doc_id, bob) as bob_ws:
            assert awaited_state(bob_ws, bob_doc, alice_doc.client_id) == {"user": identity(client, alice)}


def test_deleting_document_closes_every_socket_with_4404(client, alice, bob):
    doc_id = create_doc(client, alice)
    share(client, doc_id, alice, "bob@ajaia.test")

    with collab(client, doc_id, alice) as alice_ws, collab(client, doc_id, bob) as bob_ws:
        alice_doc, bob_doc = Doc(), Doc()
        sync(alice_ws, alice_doc)
        sync(bob_ws, bob_doc)
        write(alice_ws, alice_doc, "unsaved")
        assert client.delete(f"/documents/{doc_id}", headers=alice).status_code == 204
        for ws, ydoc in ((alice_ws, alice_doc), (bob_ws, bob_doc)):
            with pytest.raises(WebSocketDisconnect) as closed:
                while True:
                    receive_one(ws, ydoc)
            assert closed.value.code == 4404

    assert_closed(client, f"/ws/collab/{doc_id}", ["ajaia.collab", alice["Authorization"].removeprefix("Bearer ")], 4403)


def test_instances_share_edits_and_revocations_through_the_database(tmp_path, settings, monkeypatch):
    # Vercel can put two collaborators on different function instances; the shared DB row links them.
    monkeypatch.setattr("app.collab.SAVE_INTERVAL", 0.05)
    shared = replace(settings, database_url=f"sqlite:///{tmp_path / 'shared.db'}")
    with TestClient(create_app(shared)) as one, TestClient(create_app(shared)) as two:
        alice = auth(one, "alice@ajaia.test", settings.demo_password)
        bob = auth(two, "bob@ajaia.test", settings.demo_password)
        bob_id = two.get("/me", headers=bob).json()["id"]
        doc_id = create_doc(one, alice)
        share(one, doc_id, alice, "bob@ajaia.test")

        with collab(one, doc_id, alice) as alice_ws, collab(two, doc_id, bob) as bob_ws:
            alice_doc, bob_doc = Doc(), Doc()
            sync(alice_ws, alice_doc)
            sync(bob_ws, bob_doc)

            write(alice_ws, alice_doc, "from alice")
            while "from alice" not in body_text(bob_doc):
                receive_one(bob_ws, bob_doc)
            write(bob_ws, bob_doc, "from bob")
            while "from bob" not in body_text(alice_doc):
                receive_one(alice_ws, alice_doc)

            # Revoked through instance one while Bob's socket lives on instance two.
            assert one.delete(f"/documents/{doc_id}/shares/{bob_id}", headers=alice).status_code == 204
            with pytest.raises(WebSocketDisconnect) as kicked:
                while True:
                    receive_one(bob_ws, bob_doc)
            assert kicked.value.code == 4403

    with TestClient(create_app(shared)) as three:
        alice = auth(three, "alice@ajaia.test", settings.demo_password)
        saved = read_text(three, doc_id, alice)
    assert "from alice" in saved and "from bob" in saved
