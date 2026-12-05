from typing import Annotated

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlmodel import Session

from app.db import get_session
from app.models import User
from app.security import decode_token

DbSession = Annotated[Session, Depends(get_session)]
_bearer = HTTPBearer(auto_error=False)


def user_from_token(session: Session, token: str | None, secret: str) -> User | None:
    if token is None:
        return None
    user_id = decode_token(token, secret)
    if user_id is None or not 0 < user_id <= 2**31 - 1:
        return None
    return session.get(User, user_id)


def get_current_user(
    request: Request,
    session: DbSession,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> User:
    token = credentials.credentials if credentials else None
    user = user_from_token(session, token, request.app.state.settings.secret_key)
    if user is None:
        raise HTTPException(401, "Not authenticated", headers={"WWW-Authenticate": "Bearer"})
    return user
