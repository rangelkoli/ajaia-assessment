import re
from datetime import datetime, timezone
from typing import Annotated

from pydantic import BaseModel, BeforeValidator, Field

from app.models import User

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def normalize_email(raw: str) -> str:
    return raw.strip().lower()


def validate_email(value: object) -> object:
    if isinstance(value, str):
        value = normalize_email(value)
        if not EMAIL_RE.fullmatch(value) or "\x00" in value:
            raise ValueError("Enter a valid email address")
    return value


NormalizedEmail = Annotated[str, Field(max_length=254), BeforeValidator(validate_email)]


def serialize_utc(value: datetime) -> str:
    # SQLite hands back naive datetimes and Postgres hands back the session's zone; both are UTC instants.
    aware = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return aware.astimezone(timezone.utc).isoformat()


class Person(BaseModel):
    id: int
    email: str
    name: str
    color: str


def person_for(user: User) -> Person:
    return Person.model_validate(user, from_attributes=True)
