import pytest
from fastapi.testclient import TestClient
from pycrdt import (
    Doc,
    XmlElement,
    XmlFragment,
    XmlText,
    YMessageType,
    YSyncMessageType,
    create_sync_message,
    create_update_message,
    handle_sync_message,
)

from app.config import Settings
from app.main import create_app


@pytest.fixture
def settings() -> Settings:
    return Settings(
        database_url="sqlite://",
        secret_key="test-signing-key-at-least-32-bytes",
        cors_origin="http://localhost:3000",
        demo_password="demo-pass-123",
    )


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:
        yield c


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


@pytest.fixture
def carol(client, settings):
    return auth(client, "carol@ajaia.test", settings.demo_password)


def collab(client, document_id, headers):
    token = headers["Authorization"].removeprefix("Bearer ")
    return client.websocket_connect(f"/ws/collab/{document_id}", subprotocols=["ajaia.collab", token])


def body_text(doc):
    return str(doc.get("default", type=XmlFragment))


def receive_one(ws, doc):
    message = ws.receive_bytes()
    if message[0] != YMessageType.SYNC:
        return None
    reply = handle_sync_message(message[1:], doc)
    if reply is not None:
        ws.send_bytes(reply)
    return message[1]


def sync(ws, doc):
    # The server answers our step 1 only after applying everything we sent before it.
    ws.send_bytes(create_sync_message(doc))
    while receive_one(ws, doc) != YSyncMessageType.SYNC_STEP2:
        pass


def write(ws, doc, text):
    doc.get("default", type=XmlFragment).children.append(XmlElement("paragraph", {}, [XmlText(text)]))
    ws.send_bytes(create_update_message(doc.get_update()))
    sync(ws, doc)


def write_text(client, document_id, headers, text):
    with collab(client, document_id, headers) as ws:
        doc = Doc()
        sync(ws, doc)
        write(ws, doc, text)
        return body_text(doc)


def read_text(client, document_id, headers):
    with collab(client, document_id, headers) as ws:
        doc = Doc()
        sync(ws, doc)
        return body_text(doc)
