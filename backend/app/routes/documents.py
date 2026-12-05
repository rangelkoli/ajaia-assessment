from datetime import datetime, timezone
from pathlib import PurePath
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from pydantic import BaseModel, StringConstraints, field_serializer, field_validator
from sqlmodel import Session, select

from app.deps import DbSession, get_current_user
from app.importers import MAX_IMPORT_BYTES, UnreadableFile, UnsupportedFileType, file_to_html
from app.models import Document, DocumentShare, User, utcnow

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


class DocumentContent(BaseModel):
    content: dict[str, Any]

    @field_validator("content")
    @classmethod
    def validate_content(cls, value: dict[str, Any]) -> dict[str, Any]:
        if value.get("type") != "doc":
            raise ValueError('content.type must be "doc"')
        return value


class DocumentSummary(BaseModel):
    id: int
    title: str
    updated_at: datetime

    @field_serializer("updated_at")
    def serialize_updated_at(self, value: datetime) -> str:
        # SQLite hands back naive datetimes and Postgres hands back the session's zone; both are UTC instants.
        aware = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return aware.astimezone(timezone.utc).isoformat()


class DocumentOut(DocumentSummary):
    owner_id: int
    content: dict[str, Any]
    seed_html: str | None


class DocumentList(BaseModel):
    owned: list[DocumentSummary]
    shared: list[DocumentSummary]


def document_out(document: Document) -> DocumentOut:
    return DocumentOut(
        id=document.id, title=document.title, owner_id=document.owner_id,
        content=document.content or empty_doc(),
        seed_html=document.seed_html if document.content is None else None,
        updated_at=document.updated_at,
    )


def accessible_document(session: Session, document_id: int, user: User) -> Document:
    document = session.get(Document, document_id) if 0 < document_id <= 2**31 - 1 else None
    if document is None or (
        document.owner_id != user.id and session.get(DocumentShare, (document_id, user.id)) is None
    ):
        raise HTTPException(404, "Document not found")
    return document


@router.get("")
def list_documents(user: CurrentUser, session: DbSession) -> DocumentList:
    columns = select(Document.id, Document.title, Document.updated_at)
    newest_first = (Document.updated_at.desc(), Document.id.desc())
    owned = session.exec(columns.where(Document.owner_id == user.id).order_by(*newest_first))
    shared = session.exec(
        columns.join(DocumentShare).where(DocumentShare.user_id == user.id).order_by(*newest_first)
    )
    return DocumentList(
        owned=[DocumentSummary.model_validate(row, from_attributes=True) for row in owned],
        shared=[DocumentSummary.model_validate(row, from_attributes=True) for row in shared],
    )


@router.post("", status_code=201)
def create_document(user: CurrentUser, session: DbSession, body: DocumentCreate | None = None) -> DocumentOut:
    document = Document(owner_id=user.id, title=(body or DocumentCreate()).title, content=empty_doc())
    session.add(document)
    session.commit()
    session.refresh(document)
    return document_out(document)


@router.post("/import", status_code=201)
def import_document(file: UploadFile, user: CurrentUser, session: DbSession) -> DocumentOut:
    # ponytail: python-multipart spools the whole body before this runs, so the cap protects the
    # converters and the database, not bandwidth. Add a Content-Length guard if abuse shows up.
    data = file.file.read(MAX_IMPORT_BYTES + 1)
    if len(data) > MAX_IMPORT_BYTES:
        raise HTTPException(413, "Files must be 2 MB or smaller.")
    filename = (file.filename or "").replace("\x00", "")
    try:
        seed_html = file_to_html(filename, data)
    except UnsupportedFileType:
        raise HTTPException(415, "Only .txt, .md, and .docx files can be imported.")
    except UnreadableFile as error:
        raise HTTPException(422, str(error))
    title = PurePath(filename).stem.strip()[:200] or "Imported document"
    document = Document(owner_id=user.id, title=title, content=None, seed_html=seed_html)
    session.add(document)
    session.commit()
    session.refresh(document)
    return document_out(document)


@router.get("/{document_id}")
def get_document(document_id: int, user: CurrentUser, session: DbSession) -> DocumentOut:
    return document_out(accessible_document(session, document_id, user))


@router.patch("/{document_id}")
def rename_document(document_id: int, body: DocumentRename, user: CurrentUser, session: DbSession) -> DocumentOut:
    document = accessible_document(session, document_id, user)
    if document.owner_id != user.id:
        raise HTTPException(403, "Only the owner can rename this document")
    document.title = body.title
    document.updated_at = utcnow()
    session.add(document)
    session.commit()
    session.refresh(document)
    return document_out(document)


@router.put("/{document_id}/content")
def save_content(document_id: int, body: DocumentContent, user: CurrentUser, session: DbSession) -> DocumentOut:
    document = accessible_document(session, document_id, user)
    document.content = body.content
    document.seed_html = None
    document.updated_at = utcnow()
    session.add(document)
    session.commit()
    session.refresh(document)
    return document_out(document)
