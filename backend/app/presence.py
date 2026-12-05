from fastapi import WebSocket

from app.schemas import Person


class PresenceHub:
    # ponytail: rooms live in this process's memory, so presence only spans one backend instance;
    # fan out through Redis pub/sub (or similar) before running more than one.
    def __init__(self) -> None:
        self.rooms: dict[int, dict[WebSocket, Person]] = {}

    async def join(self, document_id: int, socket: WebSocket, person: Person) -> None:
        self.rooms.setdefault(document_id, {})[socket] = person
        await self._broadcast(document_id)

    async def leave(self, document_id: int, socket: WebSocket) -> None:
        if self._discard(document_id, socket):
            await self._broadcast(document_id)

    async def relay_editing(self, document_id: int, sender: WebSocket) -> None:
        person = self.rooms.get(document_id, {}).get(sender)
        if person is None:
            return
        if await self._send(document_id, {"type": "editing", "user_id": person.id}, skip=sender):
            await self._broadcast(document_id)

    async def kick(self, document_id: int, user_id: int) -> None:
        room = self.rooms.get(document_id, {})
        sockets = [socket for socket, person in room.items() if person.id == user_id]
        for socket in sockets:
            self._discard(document_id, socket)
        for socket in sockets:
            try:
                await socket.close(4403)
            except Exception:
                pass
        if sockets:
            await self._broadcast(document_id)

    async def _broadcast(self, document_id: int) -> None:
        # Each pass drops sockets whose send failed, so repeat until a roster reaches everyone left.
        while room := self.rooms.get(document_id):
            viewers = {person.id: person for person in room.values()}
            message = {"type": "presence", "viewers": [person.model_dump() for person in viewers.values()]}
            if not await self._send(document_id, message):
                return

    async def _send(self, document_id: int, message: dict, skip: WebSocket | None = None) -> bool:
        dropped = False
        for socket in list(self.rooms.get(document_id, {})):
            if socket is skip:
                continue
            try:
                await socket.send_json(message)
            except Exception:
                dropped = self._discard(document_id, socket) or dropped
        return dropped

    def _discard(self, document_id: int, socket: WebSocket) -> bool:
        room = self.rooms.get(document_id)
        if room is None or room.pop(socket, None) is None:
            return False
        if not room:
            del self.rooms[document_id]
        return True
