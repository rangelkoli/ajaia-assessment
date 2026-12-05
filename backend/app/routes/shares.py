from datetime import datetime
from typing import Annotated

from anyio import from_thread
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, field_serializer
from sqlalchemy import delete
from sqlalchemy.exc import IntegrityError
from sqlmodel import select

from app.access import is_valid_pg_int, owned_document
from app.deps import DbSession, get_current_user
from app.models import DocumentShare, User
from app.schemas import NormalizedEmail, Person, person_for, serialize_utc

router = APIRouter(prefix="/documents/{document_id}/shares")
CurrentUser = Annotated[User, Depends(get_current_user)]


class ShareCreate(BaseModel):
    email: NormalizedEmail


class ShareRecipient(BaseModel):
    user: Person
    shared_at: datetime

    @field_serializer("shared_at")
    def serialize_shared_at(self, value: datetime) -> str:
        return serialize_utc(value)


@router.get("")
def list_shares(document_id: int, user: CurrentUser, session: DbSession) -> list[ShareRecipient]:
    document = owned_document(session, document_id, user, action="manage sharing for this document")
    rows = session.exec(
        select(User, DocumentShare.created_at)
        .join(DocumentShare, DocumentShare.user_id == User.id)
        .where(DocumentShare.document_id == document.id)
        .order_by(DocumentShare.created_at.desc(), User.id.desc())
    )
    return [ShareRecipient(user=person_for(recipient), shared_at=shared_at) for recipient, shared_at in rows]


@router.post("", status_code=201)
def create_share(document_id: int, body: ShareCreate, user: CurrentUser, session: DbSession) -> ShareRecipient:
    document = owned_document(session, document_id, user, action="share this document")
    target = session.exec(select(User).where(User.email == body.email)).first()
    if target is None:
        raise HTTPException(404, "No account found for that email")
    if target.id == user.id:
        raise HTTPException(422, "You already own this document")
    if session.get(DocumentShare, (document.id, target.id)) is not None:
        raise HTTPException(409, "Already shared with this user")

    recipient = person_for(target)
    share = DocumentShare(document_id=document.id, user_id=target.id)
    session.add(share)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        if session.get(DocumentShare, (document.id, target.id)) is not None:
            raise HTTPException(409, "Already shared with this user") from None
        raise
    session.refresh(share)
    return ShareRecipient(user=recipient, shared_at=share.created_at)


@router.delete("/{user_id}", status_code=204)
def delete_share(
    document_id: int, user_id: int, request: Request, user: CurrentUser, session: DbSession
) -> Response:
    document = owned_document(session, document_id, user, action="remove access to this document")
    if not is_valid_pg_int(user_id):
        raise HTTPException(404, "Share not found")
    result = session.execute(
        delete(DocumentShare).where(
            DocumentShare.document_id == document.id,
            DocumentShare.user_id == user_id,
        )
    )
    if result.rowcount == 0:
        raise HTTPException(404, "Share not found")
    session.commit()
    from_thread.run(request.app.state.collab.kick, document.id, user_id)
    return Response(status_code=204)
