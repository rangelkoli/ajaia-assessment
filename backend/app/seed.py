from sqlmodel import Session, select

from app.models import CURSOR_COLORS, Document, DocumentShare, User
from app.security import hash_password

DEMO_NAMES = ("Alice", "Bob", "Carol")


def seed(session: Session, demo_password: str) -> None:
    if not demo_password:
        return

    demo_users: dict[str, User] = {}
    for index, name in enumerate(DEMO_NAMES):
        email = f"{name.lower()}@ajaia.test"
        user = session.exec(select(User).where(User.email == email)).first()
        if user is None:
            user = User(
                email=email, name=name, color=CURSOR_COLORS[index],
                password_hash=hash_password(demo_password),
            )
            session.add(user)
        demo_users[name] = user

    session.flush()
    alice = demo_users["Alice"]
    bob = demo_users["Bob"]
    if session.exec(select(Document.id).where(Document.owner_id == alice.id).limit(1)).first() is None:
        document = Document(
            owner_id=alice.id,
            title="Welcome to Ajaia Docs",
            seed_html="<p>This document is shared with Bob. Open it from both accounts to collaborate.</p>",
        )
        session.add(document)
        session.flush()
        session.add(DocumentShare(document_id=document.id, user_id=bob.id))

    session.commit()
