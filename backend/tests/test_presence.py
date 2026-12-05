import pytest
from fastapi import WebSocketDisconnect


def seeded_doc_id(client, alice):
    return client.get("/documents", headers=alice).json()["owned"][0]["id"]


def connect(client, doc_id):
    return client.websocket_connect(f"/ws/documents/{doc_id}")


def authenticate(ws, headers):
    ws.send_json({"type": "auth", "token": headers["Authorization"].removeprefix("Bearer ")})


def roster(ws):
    message = ws.receive_json()
    assert message["type"] == "presence"
    return [viewer["id"] for viewer in message["viewers"]]


def assert_closed(ws, code):
    with pytest.raises(WebSocketDisconnect) as closed:
        ws.receive_json()
    assert closed.value.code == code


def test_invalid_token_closes_4401(client, alice):
    with connect(client, seeded_doc_id(client, alice)) as ws:
        ws.send_json({"type": "auth", "token": "not-a-jwt"})
        assert_closed(ws, 4401)


def test_no_access_closes_4403(client, alice, carol):
    doc_id = seeded_doc_id(client, alice)
    for target, headers in ((doc_id, carol), (999_999, alice)):
        with connect(client, target) as ws:
            authenticate(ws, headers)
            assert_closed(ws, 4403)


def test_roster_editing_and_leave(client, alice, bob):
    doc_id = seeded_doc_id(client, alice)
    alice_id = client.get("/me", headers=alice).json()["id"]
    bob_id = client.get("/me", headers=bob).json()["id"]

    with connect(client, doc_id) as alice_ws:
        authenticate(alice_ws, alice)
        assert roster(alice_ws) == [alice_id]
        with connect(client, doc_id) as bob_ws:
            authenticate(bob_ws, bob)
            assert roster(bob_ws) == [alice_id, bob_id]
            assert roster(alice_ws) == [alice_id, bob_id]

            with connect(client, doc_id) as second_ws:
                authenticate(second_ws, bob)
                assert roster(second_ws) == [alice_id, bob_id]
                assert roster(alice_ws) == [alice_id, bob_id]
                assert roster(bob_ws) == [alice_id, bob_id]

                bob_ws.send_json({"type": "editing"})
                bob_ws.send_text("not json")
                assert alice_ws.receive_json() == {"type": "editing", "user_id": bob_id}
                assert second_ws.receive_json() == {"type": "editing", "user_id": bob_id}
            assert roster(alice_ws) == [alice_id, bob_id]
            assert roster(bob_ws) == [alice_id, bob_id], "bob's own socket got no editing echo"
        assert roster(alice_ws) == [alice_id]


def test_revoking_share_closes_socket(client, alice, bob):
    doc_id = seeded_doc_id(client, alice)
    alice_id = client.get("/me", headers=alice).json()["id"]
    bob_id = client.get("/me", headers=bob).json()["id"]

    with connect(client, doc_id) as alice_ws:
        authenticate(alice_ws, alice)
        assert roster(alice_ws) == [alice_id]
        with connect(client, doc_id) as bob_ws:
            authenticate(bob_ws, bob)
            assert roster(bob_ws) == [alice_id, bob_id]
            assert roster(alice_ws) == [alice_id, bob_id]

            assert client.delete(f"/documents/{doc_id}/shares/{bob_id}", headers=alice).status_code == 204
            assert_closed(bob_ws, 4403)
            assert roster(alice_ws) == [alice_id]
