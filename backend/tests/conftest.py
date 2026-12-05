import pytest
from fastapi.testclient import TestClient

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
