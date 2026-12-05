import json
import logging
from dataclasses import dataclass, field

import anyio
from anyio import to_thread
from anyio.abc import TaskGroup
from fastapi import WebSocket, WebSocketDisconnect
from pycrdt import (
    Decoder,
    Encoder,
    TransactionEvent,
    YMessageType,
    create_awareness_message,
    merge_updates,
    read_message,
)
from pycrdt.websocket import YRoom
from pycrdt.websocket.websocket_server import exception_logger
from sqlalchemy import Engine
from sqlmodel import Session, select

from app.models import Document, DocumentShare, utcnow

SAVE_INTERVAL = 2.0
ACCESS_REVOKED = 4403
DOCUMENT_DELETED = 4404
log = logging.getLogger(__name__)

AwarenessEntry = tuple[int, int, dict | None]


def read_awareness(update: bytes) -> list[AwarenessEntry]:
    decoder = Decoder(update)
    entries = []
    for _ in range(decoder.read_var_uint()):
        client_id, clock = decoder.read_var_uint(), decoder.read_var_uint()
        state = json.loads(decoder.read_var_string())
        if state is not None and not isinstance(state, dict):
            raise ValueError("Awareness state must be an object or null")
        entries.append((client_id, clock, state))
    return entries


def stamp_awareness(entries: list[AwarenessEntry], user: dict) -> bytes:
    encoder = Encoder()
    encoder.write_var_uint(len(entries))
    for client_id, clock, state in entries:
        encoder.write_var_uint(client_id)
        encoder.write_var_uint(clock)
        # ASCII-only JSON: pycrdt's Encoder writes the character count as the byte length.
        encoder.write_var_string(json.dumps(None if state is None else {**state, "user": user}))
    return encoder.to_bytes()


class WebSocketChannel:
    def __init__(self, websocket: WebSocket, user: dict, room: "Room"):
        self.websocket = websocket
        self.user = user
        self.user_id = user["id"]
        self.room = room
        self.joined = False
        self.closed = False
        self._send_lock = anyio.Lock()

    @property
    def path(self) -> str:
        return self.websocket.url.path

    def __aiter__(self) -> "WebSocketChannel":
        return self

    async def __anext__(self) -> bytes:
        if not self.joined:
            self.joined = True
            # YRoom only relays changes, so a newcomer would see the others only at their next 15 s renewal.
            # Sent from here, after YRoom has added this channel to the room, so no change slips in between.
            awareness = self.room.yroom.awareness
            await self.send(create_awareness_message(awareness.encode_awareness_update(list(awareness.states))))
        try:
            while True:
                message = await self.recv()
                # A kicked client may keep sending before it acknowledges the close.
                if self.closed:
                    break
                if message[0] != YMessageType.AWARENESS:
                    return message
                entries = [entry for entry in read_awareness(read_message(message[1:])) if self._claim(*entry)]
                if entries:
                    return create_awareness_message(stamp_awareness(entries, self.user))
        except Exception:
            pass
        raise StopAsyncIteration()

    def _claim(self, client_id: int, clock: int, state: dict | None) -> bool:
        owners = self.room.owners
        owner = owners.get(client_id)
        if owner is not self:
            meta = self.room.yroom.awareness.meta.get(client_id)
            # y-websocket relays every awareness change it applies, so another client's state comes back
            # through this socket; a relay never carries a newer clock than the server already holds.
            newer = meta is None or meta["clock"] < clock
            if state is None or not newer or (owner is not None and owner.user_id != self.user_id):
                return False
        if state is None:
            del owners[client_id]
        else:
            owners[client_id] = self
        return True

    def forget(self) -> None:
        owned = [client_id for client_id, owner in self.room.owners.items() if owner is self]
        for client_id in owned:
            del self.room.owners[client_id]
        awareness = self.room.yroom.awareness
        # The "local" origin makes YRoom broadcast the removal, so others drop this user now
        # instead of after Yjs's 30 s timeout.
        awareness.remove_awareness_states([c for c in owned if c in awareness.states], "local")

    async def send(self, message: bytes) -> None:
        async with self._send_lock:
            if self.closed:
                return
            try:
                await self.websocket.send_bytes(message)
            except WebSocketDisconnect:
                # The client left mid-send (a StrictMode remount does this on every open); recv ends the serve loop.
                self.closed = True

    async def recv(self) -> bytes:
        return await self.websocket.receive_bytes()

    async def close(self, code: int) -> None:
        async with self._send_lock:
            if not self.closed:
                self.closed = True
                await self.websocket.close(code)


@dataclass(eq=False)
class Room:
    yroom: YRoom = field(default_factory=lambda: YRoom(exception_handler=exception_logger))
    channels: set[WebSocketChannel] = field(default_factory=set)
    owners: dict[int, WebSocketChannel] = field(default_factory=dict)
    ready: anyio.Event = field(default_factory=anyio.Event)
    save_lock: anyio.Lock = field(default_factory=anyio.Lock)
    dirty: bool = False
    applying_stored: bool = False

    def mark_dirty(self, _event: TransactionEvent) -> None:
        # Edits pulled from the DB are already stored; only local edits need writing back.
        if not self.applying_stored:
            self.dirty = True


# ponytail: Vercel spreads sockets across function instances, each with its own in-memory rooms.
# Every SAVE_INTERVAL a room merges its state with the DB row and rechecks access, so edits reach
# other instances within ~2 intervals and revocations within one. Presence (carets, avatars) stays
# per instance. Swap the DB poll for Redis pub/sub if that lag or the per-room query load matters.
class CollabHub:
    def __init__(self, engine: Engine, task_group: TaskGroup):
        self._engine = engine
        self._task_group = task_group
        self._rooms: dict[int, Room] = {}

    async def serve(self, document_id: int, websocket: WebSocket, user: dict) -> None:
        room = self._rooms.get(document_id)
        opener = room is None
        if room is None:
            room = self._rooms[document_id] = Room()
        channel = WebSocketChannel(websocket, user, room)
        room.channels.add(channel)
        try:
            if opener:
                await self._open(document_id, room)
            else:
                await room.ready.wait()
                if not room.yroom.started.is_set():
                    raise RuntimeError(f"Room for document {document_id} failed to open")
            await room.yroom.serve(channel)
        finally:
            with anyio.CancelScope(shield=True):
                await self._leave(document_id, room, channel)

    async def kick(self, document_id: int, user_id: int | None = None, code: int = ACCESS_REVOKED) -> None:
        room = self._rooms.get(document_id)
        if room is None:
            return
        for channel in [c for c in room.channels if user_id is None or c.user_id == user_id]:
            await channel.close(code)
            channel.forget()

    async def close(self) -> None:
        rooms, self._rooms = self._rooms, {}
        for document_id, room in rooms.items():
            await self._sync(document_id, room)
            if room.yroom.started.is_set():
                await room.yroom.stop()

    async def _open(self, document_id: int, room: Room) -> None:
        try:
            state = await to_thread.run_sync(self._load, document_id)
            if state:
                room.yroom.ydoc.apply_update(state)
            room.yroom.ydoc.observe(room.mark_dirty)
            await self._task_group.start(room.yroom.start)
            self._task_group.start_soon(self._save_loop, document_id, room)
        except BaseException:
            if self._rooms.get(document_id) is room:
                del self._rooms[document_id]
            raise
        finally:
            room.ready.set()

    async def _leave(self, document_id: int, room: Room, channel: WebSocketChannel) -> None:
        room.channels.discard(channel)
        channel.forget()
        if room.channels or self._rooms.get(document_id) is not room:
            return
        await self._sync(document_id, room)
        # Still dirty means the save failed; keep the room so the save loop retries.
        if room.channels or room.dirty or self._rooms.get(document_id) is not room:
            return
        del self._rooms[document_id]
        await room.yroom.stop()

    async def _save_loop(self, document_id: int, room: Room) -> None:
        while self._rooms.get(document_id) is room:
            await anyio.sleep(SAVE_INTERVAL)
            await self._sync(document_id, room)

    async def _sync(self, document_id: int, room: Room) -> None:
        async with room.save_lock:
            local = room.yroom.ydoc.get_update() if room.dirty else None
            room.dirty = False
            try:
                synced = await to_thread.run_sync(self._exchange, document_id, local)
            except Exception:
                room.dirty = room.dirty or local is not None
                log.exception("Syncing document %s failed", document_id)
                return
        if synced is None:
            await self.kick(document_id, None, DOCUMENT_DELETED)
            return
        stored, allowed = synced
        if stored:
            room.applying_stored = True
            try:
                room.yroom.ydoc.apply_update(stored)
            finally:
                room.applying_stored = False
        for user_id in {channel.user_id for channel in room.channels} - allowed:
            await self.kick(document_id, user_id)

    def _load(self, document_id: int) -> bytes | None:
        with Session(self._engine) as session:
            document = session.get(Document, document_id)
            return document.ydoc_state if document else None

    def _exchange(self, document_id: int, local: bytes | None) -> tuple[bytes | None, set[int]] | None:
        """Merges local edits into the stored state; returns that state and who may still edit, or None if deleted."""
        with Session(self._engine) as session:
            query = select(Document).where(Document.id == document_id)
            # Row lock so two instances merging at once don't overwrite each other.
            document = session.exec(query.with_for_update() if local else query).first()
            if document is None:
                return None
            if local:
                document.ydoc_state = merge_updates(document.ydoc_state, local) if document.ydoc_state else local
                document.updated_at = utcnow()
                session.add(document)
            shared = session.exec(select(DocumentShare.user_id).where(DocumentShare.document_id == document_id))
            allowed = {document.owner_id, *shared}
            stored = document.ydoc_state
            session.commit()
            return stored, allowed
