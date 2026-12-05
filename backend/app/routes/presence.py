import json

import anyio
from fastapi import APIRouter, FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from sqlmodel import Session
from starlette.concurrency import run_in_threadpool

from app.access import accessible_document
from app.deps import user_from_token
from app.schemas import Person, person_for

router = APIRouter()
AUTH_TIMEOUT_SECONDS = 10


async def next_message(websocket: WebSocket) -> dict:
    message = await websocket.receive()
    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(message.get("code", 1000))
    try:
        data = json.loads(message.get("text") or "")
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def authorize(app: FastAPI, document_id: int, token: object) -> Person | int:
    with Session(app.state.engine) as session:
        user = user_from_token(session, token if isinstance(token, str) else None, app.state.settings.secret_key)
        if user is None:
            return 4401
        try:
            accessible_document(session, document_id, user)
        except HTTPException:
            return 4403
        return person_for(user)


@router.websocket("/ws/documents/{document_id}")
async def document_presence(websocket: WebSocket, document_id: int) -> None:
    # Accept first so a rejection reaches the browser as our close code rather than 1006.
    await websocket.accept()
    try:
        with anyio.fail_after(AUTH_TIMEOUT_SECONDS):
            message = await next_message(websocket)
    except WebSocketDisconnect:
        return
    except TimeoutError:
        message = {}
    # The token travels in a message, not the URL, so it stays out of access logs.
    token = message.get("token") if message.get("type") == "auth" else None
    result = await run_in_threadpool(authorize, websocket.app, document_id, token)
    if isinstance(result, int):
        await websocket.close(result)
        return

    hub = websocket.app.state.presence
    await hub.join(document_id, websocket, result)
    try:
        while True:
            if (await next_message(websocket)).get("type") == "editing":
                await hub.relay_editing(document_id, websocket)
    except WebSocketDisconnect:
        pass
    finally:
        # A cancelled handler must still tell the room it left, or the others keep a ghost viewer.
        with anyio.CancelScope(shield=True):
            await hub.leave(document_id, websocket)
