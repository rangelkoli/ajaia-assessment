# Ajaia Docs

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

## Presence

An open document shows who else has it open as a row of avatars above the title. A pulsing ring around an avatar means that person typed in the document in the last few seconds. Each tab holds a WebSocket to `/ws/documents/{id}`, and removing someone's access closes theirs right away.

Presence lives in the backend's memory, so it only works with a single backend instance.
