import re
from random import choice
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.exc import IntegrityError
from sqlmodel import select

from app.deps import DbSession, get_current_user
from app.models import CURSOR_COLORS, User
from app.security import create_token, hash_password, verify_password

router = APIRouter()
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
DUMMY_PASSWORD_HASH = hash_password("dummy password for uniform login verification")


def normalize_email(raw: str) -> str:
    return raw.strip().lower()


class LoginInput(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email", mode="before")
    @classmethod
    def validate_email(cls, value: object) -> object:
        if isinstance(value, str):
            value = normalize_email(value)
            if not EMAIL_RE.fullmatch(value) or "\x00" in value:
                raise ValueError("Enter a valid email address")
        return value


class SignupInput(LoginInput):
    name: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=8, max_length=128)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value: object) -> object:
        if isinstance(value, str):
            if "\x00" in value:
                raise ValueError("Enter a valid name")
            return value.strip()
        return value


class Account(BaseModel):
    id: int
    email: str
    name: str
    color: str


class AuthResponse(BaseModel):
    token: str
    user: Account


def account_for(user: User) -> Account:
    return Account.model_validate(user, from_attributes=True)


def auth_response(user: User, request: Request) -> AuthResponse:
    account = account_for(user)
    return AuthResponse(
        token=create_token(account.id, request.app.state.settings.secret_key),
        user=account,
    )


@router.post("/auth/signup", status_code=201)
def signup(body: SignupInput, request: Request, session: DbSession) -> AuthResponse:
    existing = select(User).where(User.email == body.email)
    if session.exec(existing).first() is not None:
        raise HTTPException(409, "Email already registered")

    user = User(
        name=body.name,
        email=body.email,
        color=choice(CURSOR_COLORS),
        password_hash=hash_password(body.password),
    )
    session.add(user)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        if session.exec(existing).first() is not None:
            raise HTTPException(409, "Email already registered") from None
        raise
    session.refresh(user)
    return auth_response(user, request)


@router.post("/auth/login")
def login(body: LoginInput, request: Request, session: DbSession) -> AuthResponse:
    limiter = request.app.state.login_limiter
    if not limiter.reserve_attempt(body.email):
        raise HTTPException(429, "Too many login attempts. Try again later.")

    user = session.exec(select(User).where(User.email == body.email)).first()
    password_hash = user.password_hash if user else DUMMY_PASSWORD_HASH
    if not verify_password(password_hash, body.password) or user is None:
        raise HTTPException(401, "Invalid email or password")

    limiter.reset(body.email)
    return auth_response(user, request)


@router.get("/me")
def me(user: Annotated[User, Depends(get_current_user)]) -> Account:
    return account_for(user)
