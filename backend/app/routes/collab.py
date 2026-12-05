from anyio import to_thread
from fastapi import APIRouter, HTTPException, WebSocket, WebSocketException
from sqlalchemy import Engine
from sqlmodel import Session

from app.access import accessible_document
from app.deps import user_from_token

router = APIRouter()
PROTOCOL = "ajaia.collab"


def authorize(engine: Engine, secret: str, document_id: int, token: str | None) -> dict:
    with Session(engine) as session:
        user = user_from_token(session, token, secret)
        if user is None:
            raise WebSocketException(4401)
        try:
            accessible_document(session, document_id, user)
        except HTTPException:
            raise WebSocketException(4403) from None
        return {"id": user.id, "name": user.name, "color": user.color}


@router.websocket("/ws/collab/{document_id}")
async def collab(websocket: WebSocket, document_id: int) -> None:
    offered = websocket.scope.get("subprotocols", [])
    # Accept before any close so the browser sees the 44xx code instead of a failed handshake.
    await websocket.accept(subprotocol=PROTOCOL if PROTOCOL in offered else None)
    token = next((protocol for protocol in offered if protocol != PROTOCOL), None)
    state = websocket.app.state
    user = await to_thread.run_sync(authorize, state.engine, state.settings.secret_key, document_id, token)
    await state.collab.serve(document_id, websocket, user)
