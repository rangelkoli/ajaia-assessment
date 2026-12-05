from fastapi import HTTPException
from sqlmodel import Session

from app.models import Document, DocumentShare, User

MAX_PG_INT = 2**31 - 1


def is_valid_pg_int(value: int) -> bool:
    return 0 < value <= MAX_PG_INT


def accessible_document(session: Session, document_id: int, user: User) -> Document:
    document = session.get(Document, document_id) if is_valid_pg_int(document_id) else None
    if document is None or (
        document.owner_id != user.id and session.get(DocumentShare, (document_id, user.id)) is None
    ):
        raise HTTPException(404, "Document not found")
    return document


def owned_document(session: Session, document_id: int, user: User, *, action: str) -> Document:
    document = accessible_document(session, document_id, user)
    if document.owner_id != user.id:
        raise HTTPException(403, f"Only the owner can {action}")
    return document
