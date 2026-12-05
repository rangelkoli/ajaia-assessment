# Ajaia Docs

## Architecture

![Ajaia Docs architecture: the Next.js app talks to FastAPI REST routers over JSON with a JWT, the TipTap + Yjs editor syncs with the in-memory CollabHub over a WebSocket, and both write to SQLite or Postgres](docs/architecture.png)

The Next.js app signs in, lists documents, manages shares, and uploads files through the REST routers, sending a JWT with each request. Opening a document fetches its saved content over REST, and the editor uses it to seed the shared Yjs document when that is still empty. Edits and presence go over a WebSocket to the CollabHub, which keeps one pycrdt room per open document in memory, relays updates to everyone in the room, and saves the Yjs state to the database about every 2 seconds. When the owner unshares or deletes a document, the REST routers tell the hub to close the affected sockets with code 4403 or 4404.

The diagram's source is [`docs/architecture.html`](docs/architecture.html).

## Run locally

The backend reads its settings from the environment and defaults to a local SQLite database. `SECRET_KEY` is required and must be at least 32 bytes. `backend/.env.example` lists the other variables.

```sh
cd backend
export SECRET_KEY="$(openssl rand -hex 32)"
uv sync
uv run uvicorn app.main:create_app --factory --reload
```

The frontend reads `frontend/.env.local`. Copy the example, which points at the backend on port 8000.

```sh
cd frontend
cp .env.local.example .env.local
bun install
bun run dev
```

Open `http://localhost:3000` and sign in with a demo account. `frontend/README.md` covers demo passwords and sign-in limits.

## File import

Use "Import file" on the dashboard to turn a `.txt`, `.md`, or `.docx` file of up to 2 MB into a new document. The document belongs to the person who uploaded it and takes its title from the file name.

Imports keep headings 1 to 3, bold, italic, underline, strikethrough, lists, block quotes, code, and horizontal rules. Images, links, tables, and other formatting are dropped. Text inside them is kept where possible.

Other file types are rejected, as are files over 2 MB and files that are empty or can't be read. Text files must be UTF-8.

Inside a document, "Insert from file" in the toolbar inserts a `.txt`, `.md`, or `.docx` file at the cursor instead of creating a new document. The same file types, size limit, and formatting rules apply. The inserted content goes through the editor like typing does, so collaborators see it live.

## Live editing

Everyone with access to a document edits the same copy at the same time. Each person's changes appear for the others as they type, and each collaborator's cursor shows with their name and color. The status next to the title reads "Live" while the editor is connected and "Offline, reconnecting…" when the connection drops. Edits made offline sync when it comes back.

The server saves the shared document about every 2 seconds while people edit, and again when the last person leaves. When the owner removes someone's access, that person's editor turns read-only at once and shows that access was removed.

The owner can delete a document from the trash icon on its dashboard row, after confirming. Deleting removes it for everyone it was shared with. Anyone who has it open sees "This document was deleted." and their editor turns read-only. Deletion can't be undone.

The live connection is a WebSocket at `/ws/collab/{id}` on the backend. Set `NEXT_PUBLIC_WS_URL` in `frontend/.env.local` to the backend's WebSocket base, for example `ws://localhost:8000/ws`. Each backend instance keeps its open documents in memory and merges them with Postgres every 2 seconds, so several instances (as on Vercel) stay in sync: edits reach collaborators on another instance within a few seconds, and cursors and avatars show only for people on the same instance.

On Vercel, set the backend project's Root Directory to `backend`. It runs `asgi.py`, which `[tool.vercel]` in `pyproject.toml` names as the entrypoint, and needs `DATABASE_URL` (Postgres, not SQLite), `SECRET_KEY` and `CORS_ORIGIN` set to the frontend's URL. Set the frontend project's Root Directory to `frontend`, with `NEXT_PUBLIC_API_URL` set to the backend's `https://` URL and `NEXT_PUBLIC_WS_URL` set to its `wss://…/ws` URL.

## Presence

A row of avatars above the title shows who else has the document open, and a pulsing ring marks anyone who typed in the last few seconds. Both come from the live editing connection. Someone who leaves or loses access disappears for the others right away.
