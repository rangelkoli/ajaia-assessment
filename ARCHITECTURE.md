# Architecture Note

![Architecture](docs/architecture.png)



- **Frontend:** Next.js and a TipTap editor that is bound to a Yjs document through `y-websocket`. REST calls carry a JWT.
- **Backend:** FastAPI REST routers handle auth, documents, shares, and import. A WebSocket at `/ws/collab/{id}` runs one pycrdt room per open document.
- **Storage:** SQLModel over Postgres or SQLite. The tables are `users`, `documents` (Yjs state plus title), and `document_shares`.
- **Access control:** one owner-or-share check backs every REST route and the WebSocket. Unsharing a document closes the removed user's sockets with code 4403, and deleting it closes all its sockets with 4404.

### Why this shape

- **Depth over breadth.** I put the time into making editing, sharing, and persistence solid, and skipped extra surfaces. Real-time co-editing was the one stretch feature I chose, because it is the core of a Docs-style product.
- **Yjs state is the only source of truth for the body.** This avoids two save paths that could disagree. It keeps formatting exactly, and the same state serves both reloads and live editing.
- **Imports are converted on the server and inserted through the editor.** Conversion uses `mammoth` for `.docx` and `markdown` for `.md`. Because the result goes through the editor, imported content syncs to collaborators like typing does.
- **Simulated auth with seeded accounts.** This keeps the sharing demo quick for reviewers while still checking access on every request.

