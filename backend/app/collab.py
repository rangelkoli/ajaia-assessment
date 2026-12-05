import logging
from dataclasses import dataclass, field

import anyio
from anyio import to_thread
from anyio.abc import TaskGroup
from fastapi import WebSocket, WebSocketDisconnect
from pycrdt import TransactionEvent
from pycrdt.websocket import YRoom
from pycrdt.websocket.websocket_server import exception_logger
from sqlalchemy import Engine
from sqlmodel import Session

from app.models import Document, utcnow

SAVE_INTERVAL = 2.0
log = logging.getLogger(__name__)


class WebSocketChannel:
    def __init__(self, websocket: WebSocket, user_id: int):
        self.websocket = websocket
        self.user_id = user_id
        self.closed = False
        self._send_lock = anyio.Lock()

    @property
    def path(self) -> str:
        return self.websocket.url.path

    def __aiter__(self) -> "WebSocketChannel":
        return self

    async def __anext__(self) -> bytes:
        try:
            message = await self.recv()
        except Exception:
            raise StopAsyncIteration() from None
        # A kicked client may keep sending before it acknowledges the close.
        if self.closed:
            raise StopAsyncIteration()
        return message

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
    ready: anyio.Event = field(default_factory=anyio.Event)
    save_lock: anyio.Lock = field(default_factory=anyio.Lock)
    dirty: bool = False

    def mark_dirty(self, _event: TransactionEvent) -> None:
        self.dirty = True


# ponytail: rooms live in this process's memory, so the API must run as a single instance.
# Scaling out needs a shared pub/sub (e.g. Redis) between instances.
class CollabHub:
    def __init__(self, engine: Engine, task_group: TaskGroup):
        self._engine = engine
        self._task_group = task_group
        self._rooms: dict[int, Room] = {}

    async def serve(self, document_id: int, websocket: WebSocket, user_id: int) -> None:
        channel = WebSocketChannel(websocket, user_id)
        room = self._rooms.get(document_id)
        opener = room is None
        if room is None:
            room = self._rooms[document_id] = Room()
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

    async def kick(self, document_id: int, user_id: int) -> None:
        room = self._rooms.get(document_id)
        if room is None:
            return
        for channel in [c for c in room.channels if c.user_id == user_id]:
            await channel.close(4403)

    async def close(self) -> None:
        rooms, self._rooms = self._rooms, {}
        for document_id, room in rooms.items():
            await self._save(document_id, room)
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
        if room.channels or self._rooms.get(document_id) is not room:
            return
        await self._save(document_id, room)
        # Still dirty means the save failed; keep the room so the save loop retries.
        if room.channels or room.dirty or self._rooms.get(document_id) is not room:
            return
        del self._rooms[document_id]
        await room.yroom.stop()

    async def _save_loop(self, document_id: int, room: Room) -> None:
        while self._rooms.get(document_id) is room:
            await anyio.sleep(SAVE_INTERVAL)
            await self._save(document_id, room)

    async def _save(self, document_id: int, room: Room) -> None:
        async with room.save_lock:
            if not room.dirty:
                return
            room.dirty = False
            state = room.yroom.ydoc.get_update()
            try:
                await to_thread.run_sync(self._store, document_id, state)
            except Exception:
                room.dirty = True
                log.exception("Saving document %s failed", document_id)

    def _load(self, document_id: int) -> bytes | None:
        with Session(self._engine) as session:
            document = session.get(Document, document_id)
            return document.ydoc_state if document else None

    def _store(self, document_id: int, state: bytes) -> None:
        with Session(self._engine) as session:
            document = session.get(Document, document_id)
            if document is None:
                return
            document.ydoc_state = state
            document.updated_at = utcnow()
            session.add(document)
            session.commit()
