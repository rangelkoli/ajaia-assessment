from collections.abc import Iterable
from datetime import datetime
from pathlib import PurePath
from typing import Annotated, Any

from anyio import from_thread
from fastapi import APIRouter, Depends, HTTPException, Request, Response, UploadFile
from pydantic import BaseModel, StringConstraints, field_serializer
from sqlalchemy import delete
from sqlmodel import Session, func, select

from app.access import accessible_document, owned_document
from app.deps import DbSession, get_current_user
from app.importers import MAX_IMPORT_BYTES, UnreadableFile, UnsupportedFileType, file_to_html
from app.collab import DOCUMENT_DELETED
from app.models import Document, DocumentShare, User, utcnow
from app.schemas import Person, person_for, serialize_utc

router = APIRouter(prefix="/documents")
CurrentUser = Annotated[User, Depends(get_current_user)]
Title = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00]*$"),
]


def empty_doc() -> dict[str, Any]:
    return {"type": "doc", "content": [{"type": "paragraph"}]}


class DocumentCreate(BaseModel):
    title: Title = "Untitled document"


class DocumentRename(BaseModel):
    title: Title


class DocumentSummary(BaseModel):
    id: int
    title: str
    owner: Person
    share_count: int
    updated_at: datetime

    @field_serializer("updated_at")
    def serialize_updated_at(self, value: datetime) -> str:
        return serialize_utc(value)


class DocumentOut(DocumentSummary):
    content: dict[str, Any]
    seed_html: str | None


class DocumentList(BaseModel):
    owned: list[DocumentSummary]
    shared: list[DocumentSummary]


def document_out(session: Session, document: Document, *, share_count: int | None = None) -> DocumentOut:
    owner_user = session.get(User, document.owner_id)
    if owner_user is None:
        raise RuntimeError("Document owner missing")
    count = (
        share_count
        if share_count is not None
        else session.exec(
            select(func.count()).select_from(DocumentShare).where(DocumentShare.document_id == document.id)
        ).one()
    )
    return DocumentOut(
        id=document.id,
        title=document.title,
        owner=person_for(owner_user),
        share_count=count,
        content=document.content or empty_doc(),
        seed_html=document.seed_html if document.content is None else None,
        updated_at=document.updated_at,
    )


def summarize_rows(rows: Iterable[tuple[int, str, datetime, User, int]]) -> list[DocumentSummary]:
    return [
        DocumentSummary(
            id=doc_id,
            title=title,
            owner=person_for(owner),
            share_count=share_count,
            updated_at=updated_at,
        )
        for doc_id, title, updated_at, owner, share_count in rows
    ]


@router.get("")
def list_documents(user: CurrentUser, session: DbSession) -> DocumentList:
    share_count_col = (
        select(func.count(DocumentShare.user_id))
        .where(DocumentShare.document_id == Document.id)
        .correlate(Document)
        .scalar_subquery()
        .label("share_count")
    )
    base = select(Document.id, Document.title, Document.updated_at, User, share_count_col).join(
        User, Document.owner_id == User.id
    )
    newest_first = (Document.updated_at.desc(), Document.id.desc())
    owned = session.exec(base.where(Document.owner_id == user.id).order_by(*newest_first))
    shared = session.exec(
        base.join(DocumentShare, Document.id == DocumentShare.document_id)
        .where(DocumentShare.user_id == user.id)
        .order_by(*newest_first)
    )
    return DocumentList(owned=summarize_rows(owned), shared=summarize_rows(shared))


@router.post("", status_code=201)
def create_document(user: CurrentUser, session: DbSession, body: DocumentCreate | None = None) -> DocumentOut:
    document = Document(owner_id=user.id, title=(body or DocumentCreate()).title, content=empty_doc())
    session.add(document)
    session.commit()
    session.refresh(document)
    return document_out(session, document, share_count=0)


def _upload_html(file: UploadFile) -> tuple[str, str]:
    # ponytail: python-multipart spools the whole body before this runs, so the cap protects the
    # converters and the database, not bandwidth. Add a Content-Length guard if abuse shows up.
    data = file.file.read(MAX_IMPORT_BYTES + 1)
    if len(data) > MAX_IMPORT_BYTES:
        raise HTTPException(413, "Files must be 2 MB or smaller.")
    filename = (file.filename or "").replace("\x00", "")
    try:
        return filename, file_to_html(filename, data)
    except UnsupportedFileType:
        raise HTTPException(415, "Only .txt, .md, and .docx files can be imported.")
    except UnreadableFile as error:
        raise HTTPException(422, str(error))


@router.post("/import", status_code=201)
def import_document(file: UploadFile, user: CurrentUser, session: DbSession) -> DocumentOut:
    filename, seed_html = _upload_html(file)
    title = PurePath(filename).stem.strip()[:200] or "Imported document"
    document = Document(owner_id=user.id, title=title, content=None, seed_html=seed_html)
    session.add(document)
    session.commit()
    session.refresh(document)
    return document_out(session, document, share_count=0)


class ConvertedFile(BaseModel):
    html: str


@router.post("/convert", dependencies=[Depends(get_current_user)])
def convert_file(file: UploadFile) -> ConvertedFile:
    return ConvertedFile(html=_upload_html(file)[1])


@router.get("/{document_id}")
def get_document(document_id: int, user: CurrentUser, session: DbSession) -> DocumentOut:
    return document_out(session, accessible_document(session, document_id, user))


@router.patch("/{document_id}")
def rename_document(document_id: int, body: DocumentRename, user: CurrentUser, session: DbSession) -> DocumentOut:
    document = owned_document(session, document_id, user, action="rename this document")
    document.title = body.title
    document.updated_at = utcnow()
    session.add(document)
    session.commit()
    session.refresh(document)
    return document_out(session, document)


@router.delete("/{document_id}", status_code=204)
def delete_document(document_id: int, request: Request, user: CurrentUser, session: DbSession) -> Response:
    document = owned_document(session, document_id, user, action="delete this document")
    session.execute(delete(DocumentShare).where(DocumentShare.document_id == document.id))
    session.delete(document)
    session.commit()
    from_thread.run(request.app.state.collab.kick, document_id, None, DOCUMENT_DELETED)
    return Response(status_code=204)
