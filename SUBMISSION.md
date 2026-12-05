# Ajaia Docs — Submission

Candidate: Rangel Anselm Koli

## Links

- **Live app:** <FRONTEND_URL>
- **API:** <BACKEND_URL> (health check at `/health`)
- **Walkthrough video:** <VIDEO_URL> (also in `VIDEO.txt`)
- **Source:** https://github.com/rangelkoli/ajaia-assessment, plus the Google Drive folder

## Test accounts

All three use the password `ajaia-demo-2026`. The accounts are also listed on the sign-in page.

| Email | Role in the demo |
|---|---|
| alice@ajaia.test | Owns "Welcome to Ajaia Docs", which is shared with Bob |
| bob@ajaia.test | Sees Alice's document under "Shared with me" |
| carol@ajaia.test | Starts with no access. Use this account to test sharing from scratch |

To test sharing, open the app in a normal window and in a private window. Sign in as Alice in one and Bob in the other, then open the same document in both. Edits, cursors, and presence avatars show up live.

Sign-in locks for 15 minutes after five failed attempts on the same email. If that happens, use another demo account.

## What's included

| Path | Contents |
|---|---|
| `README.md` | Local setup and run instructions, feature notes, deployment settings |
| `ARCHITECTURE.md` | Architecture note: what I prioritized and why |
| `AI_WORKFLOW.md` | AI workflow note |
| `SUBMISSION.md` | This file |
| `VIDEO.txt` | Walkthrough video URL |
| `backend/` | FastAPI, SQLModel, and pycrdt (Yjs) API, with 81 pytest tests in `backend/tests/` |
| `frontend/` | Next.js 16, React 19, and a TipTap 3 editor with Yjs collaboration |
| `docs/architecture.png` / `.html` | Architecture diagram |
| `docs/screenshots/` | Screenshots of each feature: auth, dashboard, editor, import, sharing, collab, presence, delete |
| `docs/superpowers/` | The specs and plans I wrote before building each feature |

## Run locally

Requires Python 3.12 with `uv`, Node 20+, and a Postgres database.

### 1. Create a Postgres database

The backend needs an empty Postgres database. It creates its tables and seeds the demo accounts on first start, so there are no migrations to run. Either option works:

- **Local Postgres:** `createdb ajaia_docs`, which gives `postgresql://localhost:5432/ajaia_docs`
- **Hosted:** a free [Neon](https://neon.tech) project. Copy its connection string.

`postgres://` and `postgresql://` URLs are both accepted. The backend converts them to the psycopg 3 driver.

Without `DATABASE_URL`, the backend falls back to a local SQLite file (`backend/dev.db`). That works for a quick look on one machine, but the deployed app and any multi-instance setup need Postgres.

### 2. Run the app

```sh
# Backend
cd backend
export DATABASE_URL="postgresql://localhost:5432/ajaia_docs"   # or your Neon URL
export SECRET_KEY="$(openssl rand -hex 32)"
uv sync --locked
uv run uvicorn app.main:create_app --factory --reload   # http://localhost:8000

# Frontend
cd frontend
cp .env.local.example .env.local
npm ci
npm run dev                                              # http://localhost:3000

# Tests
cd backend && uv run pytest
```

## Requirements coverage

| Requirement | Status | Notes |
|---|---|---|
| Create, rename, edit, save, and reopen | Done | The title is renamed inline. The body autosaves, so there is no Save button |
| Rich text | Done | Bold, italic, underline, strikethrough, H1–H3, bulleted and numbered lists, quotes, code, and dividers |
| File upload | Done | "Import file" turns a `.txt`, `.md`, or `.docx` file into a new document. "Insert from file" adds one at the cursor. The limit is 2 MB, and the supported types are listed in the UI and README |
| Sharing | Done | Each document has one owner, who shares it by email. The dashboard separates "My documents" from "Shared with me". Owners can revoke access, and revocation takes effect live |
| Persistence | Done | Postgres in production and SQLite locally. The body is stored as Yjs state, so formatting is preserved exactly |
| Validation and errors | Done | File type, size, and encoding checks; 403/404 on access checks; sign-in rate limiting; editor states for offline, revoked, and deleted documents |
| Automated tests | Done | 81 backend tests covering auth, documents, sharing, import, and collab convergence, persistence, and revocation |
| Deployment | Done | Vercel, with separate frontend and backend projects and Neon Postgres |
| Stretch | Done | Real-time co-editing with named cursors, plus presence avatars |

## Working, incomplete, and next

**Working end to end:** sign-in, creating documents, renaming, rich-text editing, autosave and reload, importing and inserting files, sharing and revoking, owner-only delete, live co-editing, and presence.

**Incomplete or deliberately cut:**
- Every collaborator gets full edit access. There is no viewer or commenter role.
- On a multi-instance deployment such as Vercel, edits from a collaborator on another instance can take up to about 4 seconds to arrive. Cursors and avatars only show for people on the same instance.
- There are no frontend unit or E2E tests. I verified the UI by hand in the browser; the screenshots are in `docs/screenshots/`.
- There is no version history, export, comments, or link sharing. Import drops images, tables, and links.

**Next, with 2–4 more hours:**
1. Add viewer and editor roles to shares, and make the editor read-only for viewers.
2. Add a Redis pub/sub relay so edits and presence are instant across instances.
3. Add a Playwright E2E test of the share flow with two browser contexts.
4. Add export to Markdown or PDF, and version snapshots built from saved Yjs states.

## Architecture summary

See `ARCHITECTURE.md` and `docs/architecture.png`.

- **Frontend:** Next.js and a TipTap editor that is bound to a Yjs document through `y-websocket`. REST calls carry a JWT.
- **Backend:** FastAPI REST routers handle auth, documents, shares, and import. A WebSocket at `/ws/collab/{id}` runs one pycrdt room per open document.
- **Storage:** SQLModel over Postgres or SQLite. The tables are `users`, `documents` (Yjs state plus title), and `document_shares`.
- **Access control:** one owner-or-share check backs every REST route and the WebSocket. Unsharing a document closes the removed user's sockets with code 4403, and deleting it closes all its sockets with 4404.

### Why this shape

- **Depth over breadth.** I put the time into making editing, sharing, and persistence solid, and skipped extra surfaces. Real-time co-editing was the one stretch feature I chose, because it is the core of a Docs-style product.
- **Yjs state is the only source of truth for the body.** This avoids two save paths that could disagree. It keeps formatting exactly, and the same state serves both reloads and live editing.
- **Imports are converted on the server and inserted through the editor.** Conversion uses `mammoth` for `.docx` and `markdown` for `.md`. Because the result goes through the editor, imported content syncs to collaborators like typing does.
- **Simulated auth with seeded accounts.** This keeps the sharing demo quick for reviewers while still checking access on every request.

## AI workflow summary

See `AI_WORKFLOW.md`.

- **Tools:** Claude Code (Claude Opus) for planning, implementation, and review, using a written spec and plan per feature in `docs/superpowers/`.
- **Where AI sped me up:** scaffolding the FastAPI and Next.js projects, the Yjs sync-protocol test harness, the `.docx` and `.md` import pipeline, diagnosing Vercel deployments, and screenshots.
- **What I changed or rejected:**
  - I rejected a separate presence WebSocket and folded presence into the collab socket, so there is one connection and one place to check auth.
  - I rejected keeping REST content saves alongside Yjs, because two writers for the body would race.
  - I moved the WebSocket token from the URL query string into the `Sec-WebSocket-Protocol` header so it doesn't end up in logs.
  - The AI first assumed Vercel couldn't host the WebSocket backend. I checked the current Vercel docs, which say it can. Then I found that keeping rooms only in memory breaks on multiple instances, and added a database merge every 2 seconds, with a two-instance test that failed before the fix.
  - Leftover `ponytail:` comments mark shortcuts I kept on purpose, each with its known limit.
- **How I verified:** I wrote the tests first for backend behavior (81 tests, including convergence, revocation, and cross-instance sync). I checked UX by hand in the browser at desktop and mobile widths, with two accounts side by side. I reviewed every diff before merging it through a PR.
