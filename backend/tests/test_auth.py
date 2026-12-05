from datetime import datetime, timedelta, timezone

import pytest
from sqlmodel import Session, select

from app.models import Document, DocumentShare, User
from app.security import LoginRateLimiter, create_token, verify_password

PASSWORD = "a long password"


def signup(client, **overrides):
    body = {"name": " Dee ", "email": " Dee@Example.test ", "password": PASSWORD}
    return client.post("/auth/signup", json=body | overrides)


def login(client, email, password=PASSWORD):
    return client.post("/auth/login", json={"email": email, "password": password})


def test_signup_login_and_profile(client):
    response = signup(client)
    assert response.status_code == 201
    result = response.json()
    account = result["user"]
    assert account == {
        "id": account["id"], "name": "Dee", "email": "dee@example.test", "color": account["color"],
    }
    with Session(client.app.state.engine) as session:
        user = session.get(User, account["id"])
        assert user.password_hash != PASSWORD
        assert verify_password(user.password_hash, PASSWORD)

    response = login(client, " DEE@EXAMPLE.TEST ")
    assert response.status_code == 200
    for token in (result["token"], response.json()["token"]):
        profile = client.get("/me", headers={"Authorization": f"Bearer {token}"})
        assert profile.json() == account


def test_duplicate_email_is_case_insensitive(client):
    assert signup(client, email=" ALICE@ajaia.test ").status_code == 409


@pytest.mark.parametrize(
    "overrides",
    [
        {"password": "aZ!4"},
        {"password": "x" * 129},
        {"email": "invalid-email"},
        {"name": "   "},
    ],
)
def test_invalid_signup_does_not_echo_password(client, overrides):
    response = signup(client, **overrides)
    assert response.status_code == 422
    assert overrides.get("password", PASSWORD) not in response.text
    assert all("input" not in error for error in response.json()["detail"])


def test_invalid_login_and_rate_limit(client, settings):
    wrong_password = login(client, "alice@ajaia.test", "wrong")
    unknown_email = login(client, "someone@ajaia.test", "wrong")
    assert wrong_password.status_code == unknown_email.status_code == 401
    assert wrong_password.json() == unknown_email.json() == {"detail": "Invalid email or password"}

    for _ in range(4):
        assert login(client, "Alice@Ajaia.test", "wrong").status_code == 401
    assert login(client, " ALICE@ajaia.test ", settings.demo_password).status_code == 429
    assert login(client, "bob@ajaia.test", settings.demo_password).status_code == 200


def test_successful_login_resets_failure_count(client, settings):
    for _ in range(2):
        for _ in range(4):
            assert login(client, "alice@ajaia.test", "wrong").status_code == 401
        assert login(client, "alice@ajaia.test", settings.demo_password).status_code == 200


def test_rate_limit_expires():
    now = 0.0
    limiter = LoginRateLimiter(clock=lambda: now)
    for _ in range(5):
        assert limiter.reserve_attempt("alice@ajaia.test")
    now = 899
    assert not limiter.reserve_attempt("alice@ajaia.test")
    now = 900
    assert limiter.reserve_attempt("alice@ajaia.test")


def test_profile_rejects_invalid_expired_and_unknown_tokens(client, settings):
    expired = create_token(1, settings.secret_key, datetime.now(timezone.utc) - timedelta(days=8))
    unknown = create_token(987654, settings.secret_key)
    forged = create_token(1, "another-test-signing-key-at-least-32-bytes")
    assert client.get("/me").status_code == 401
    for token in ("bad-token", expired, unknown, forged):
        response = client.get("/me", headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 401
        assert response.headers["www-authenticate"] == "Bearer"


def test_demo_data_is_seeded_once(client, settings):
    from app.seed import seed

    with Session(client.app.state.engine) as session:
        seed(session, settings.demo_password)
        users = session.exec(select(User)).all()
        assert {user.email for user in users} == {
            "alice@ajaia.test", "bob@ajaia.test", "carol@ajaia.test",
        }
        ids = {user.email: user.id for user in users}
        document = session.exec(select(Document)).one()
        assert document.owner_id == ids["alice@ajaia.test"]
        share = session.exec(select(DocumentShare)).one()
        assert share.document_id == document.id
        assert share.user_id == ids["bob@ajaia.test"]
