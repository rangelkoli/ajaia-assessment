# Collaborative Doc Editor — Design

Date: 2026-12-05
Context: Ajaia "AI-Native Full Stack Developer" take-home. Timebox 4–6 hours.

## Intent

Ship a small, Google Docs–inspired editor that reviewers can open at a live URL and
exercise end to end: create, edit with rich text, import a file as a new document, share
it with another seeded user, and see it persist. Reviewers grade product judgment and
prioritization as much as code, so the build should go deep on a few things and
explain its cuts clearly.

Real-time co-editing is a deliberate addition chosen by the candidate. It must never
put the required features at risk.

## Goals

1. **Documents:** create, rename, edit in the browser, autosave, reopen.
   Formatting: bold, italic, underline, H1–H3, bullet and numbered lists.
2. **File upload:** import a `.txt`, `.md`, or `.docx` file (≤ 2 MB) as a new editable
   document. Supported types are stated in the UI and README. This is the first example
   the brief itself gives for the upload requirement. Importing into an existing draft
   and attachments are out of scope (attachments would need blob storage, and Render's
   free tier has no disk).
3. **Sharing:** every doc has one owner. The owner can share it with another user by
   email. The dashboard shows "Owned by me" and "Shared with me" separately.
4. **Persistence:** documents, formatting, and shares survive refresh and redeploy.
5. **Real-time collaboration:** two users with access editing the same doc see each
   other's changes live, with named, colored cursors.
6. **Authentication:** users sign up and log in with email and password. Passwords are
   hashed, and every REST and WebSocket request needs a valid token. Seeded demo
   accounts let reviewers start without signing up.
7. **Quality:** README, live deployment, input validation and error handling, automated
   tests on the access rules, architecture note, AI workflow note, SUBMISSION.md.

## Non-goals

- OAuth, email verification, password reset, MFA, and server-side logout or session
  revocation. All are listed as "next" in the README.
- Role-based permissions. Sharing grants full edit access. A viewer role is listed as
  "next" in the README.
- Comments, suggestions, version history, export, images, tables.
- Offline editing, mobile-specific layouts beyond "doesn't break".
- Scaling past one backend instance.

## Anti-goals

- Core features (goals 1–4) broken or half-done because time went into real-time
  sync. If the real-time spike fails, fall back (see "Fallback") rather than sink time.
- Any path where a user can read or edit a doc they don't own and weren't shared,
  including over the WebSocket.
- Reviewers needing to pay for anything or install anything to test the live URL.

## Constraints

- 4–6 hours total, including docs and video.
- Free hosting only. Render's free tier sleeps when idle (~50 s cold start) and has no
  persistent disk, so the database must be external.
- Frontend (Vercel) and backend (Render) live on different domains. Browsers
  increasingly block cross-site cookies, so auth must not depend on them.

## Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| Next.js + Hono with Hocuspocus inside it (Node) | Tiptap's own sync server, least risk, shared TypeScript types | Not chosen: candidate preferred a Python backend |
| Django + Channels + `pycrdt-websocket`, or Django + a separate Hocuspocus service | Familiar framework, but Channels setup or a second service costs 1–2 h | Not chosen: candidate ruled out Django |
| **Next.js + FastAPI with `pycrdt-websocket` in the same app** | One Python backend for REST and WebSocket. Fewer examples for this exact pairing, so it needs a short spike | **Chosen** |
| Hosted sync (Liveblocks or Tiptap Cloud) | Fastest, but the real-time backend isn't the candidate's own code | Rejected: weakens the full-stack signal |

The editor stays **Tiptap**. Lexical, Quill, BlockNote, and Plate were considered.
Tiptap gives the most Docs-like result fastest, and its Collaboration and
CollaborationCaret extensions speak the standard Yjs protocol that `pycrdt-websocket`
serves.

## Architecture

```
Browser (Next.js on Vercel)
  ├─ REST (fetch, Bearer token) ──► FastAPI (Render) ──► Postgres (Neon)
  └─ WebSocket /ws/{doc_id}?token= ─► FastAPI ─► pycrdt-websocket room ─► Postgres
```

### Frontend: Next.js (App Router, TypeScript), Tailwind

- `/login`: email and password form. On success, store the returned token in
  `localStorage`. The page lists the demo accounts and their password.
- `/signup`: name, email, and password form. On success, log the user in.
- Any 401 response clears the token and redirects to `/login`. "Log out" clears the
  token.
- `/`: dashboard with "Owned by me" and "Shared with me" lists (title, owner, updated
  time), plus "New document" and "Import file" buttons.
- `/docs/[id]`:
  - Inline editable title (rename on blur or Enter).
  - Toolbar: bold, italic, underline, H1–H3, bullet list, numbered list, undo, redo.
  - Tiptap editor and a Share dialog (owner only) that lists current shares, adds a
    user by email, and removes access.
  - Connection status ("Connected" / "Reconnecting…") and avatars of who's in the doc.
- Tiptap extensions:
  - StarterKit with its history (undo/redo) turned off, because Yjs supplies its own
    undo. Plus Underline, Collaboration, and CollaborationCaret.
  - The connection uses `y-websocket`'s `WebsocketProvider`. The Hocuspocus provider
    doesn't work here because it speaks a different protocol.

### Backend: FastAPI, SQLModel, Postgres

- **Auth:**
  - `POST /auth/signup {name, email, password}` creates a user and returns a token.
    - Email is trimmed, lowercased, and checked for a valid format. Name is 1–100
      characters. Password is 8–128 characters.
    - A duplicate email returns 409. This reveals that the account exists, which is
      acceptable for this scope.
    - A color for the collaboration cursor is assigned from a fixed palette.
  - `POST /auth/login {email, password}` returns a token. A wrong email and a wrong
    password both return the same 401 "Invalid email or password".
  - Passwords are hashed with argon2 (`argon2-cffi`). Plain passwords are never stored
    or logged.
  - Login rate limit: 5 failed attempts per email in 15 minutes, then 429 until the
    window passes. Kept in memory, which holds because there's only one backend
    instance.
  - Tokens are PyJWT HS256 signed with `SECRET_KEY`, with `sub` = user id and a 7-day
    expiry.
  - REST calls send `Authorization: Bearer <token>`. The WebSocket sends `?token=`,
    since browsers can't set headers on a WebSocket.
  - A dependency resolves the current user and rejects bad or expired tokens, or
    tokens for a user that no longer exists, with 401.
  - *Builder's call:* tokens are stateless, so logging out only clears the client's
    copy, and a stolen token stays valid until it expires. A `token_version` column on
    users would fix this and is listed as "next".
  - *Builder's call:* the token lives in `localStorage` rather than an httpOnly cookie,
    because the frontend and backend are on different sites. That makes XSS the main
    risk, which is why imported HTML is sanitized with `nh3` and Tiptap renders only
    its schema's nodes.
- **Access rule (one function, used everywhere):** a user can access a doc if they own
  it or have a share row. Only the owner can rename, share, unshare, or delete.
  Everything else returns 404 for non-access, so the existence of a doc isn't leaked.
  - *Builder's call:* letting shared users rename was also an option. Owner-only keeps
    the rule simple to state.
- **REST endpoints:**
  - `GET /me`
  - No user directory endpoint. With open signup, listing every user would expose
    everyone's email, so the share dialog takes a typed email instead of a picker.
  - `GET /documents`: returns `{owned: [...], shared: [...]}`.
  - `POST /documents {title?}`
  - `GET /documents/{id}`: metadata plus `seed_html`.
  - `PATCH /documents/{id} {title}`: title 1–200 characters, trimmed.
  - `DELETE /documents/{id}`
  - `POST /documents/{id}/shares {email}`: owner only. Rejects unknown emails, the
    owner's own email, and duplicates.
  - `DELETE /documents/{id}/shares/{user_id}`
  - `POST /documents/import` (multipart file): accepts `.txt`, `.md`, or `.docx` up to
    2 MB. Rejects other extensions with 415, larger files with 413, and empty or
    unreadable files with 422.
- **WebSocket `/ws/{doc_id}`:**
  - Checks the token and the access rule before accepting. On failure it closes with
    code 4401 or 4403.
  - On success it wraps FastAPI's WebSocket in a small adapter to the interface
    `pycrdt-websocket` expects, then joins the room for that doc.
  - When a room is created, it loads the saved Yjs state from Postgres.
  - It saves the state back to Postgres, debounced about 2 s after the last edit and
    again when the last client leaves. If the doc row no longer exists, the save is
    skipped.
  - **Revocation (builder's call):** the server keeps an in-memory map of
    `doc_id → {user_id → [sockets]}`.
    - `DELETE /documents/{id}/shares/{user_id}` closes that user's sockets for the doc
      with code 4403.
    - `DELETE /documents/{id}` closes every socket for the doc, then drops the room.
    - The client shows "Access removed" and goes back to the dashboard.
    - This is about 20–30 minutes of work. It's worth it because the anti-goals
      promise no access after revocation, including over the WebSocket.
    - The map is in memory, which holds because there's only one backend instance.
- **CORS:** allow the Vercel origin only, configured by an environment variable.

### Data model

```
users(id, email unique, name, color, password_hash, created_at)
documents(id, owner_id → users, title, ydoc_state bytea null, seed_html text null,
          created_at, updated_at)
document_shares(document_id → documents, user_id → users, created_at,
                PRIMARY KEY (document_id, user_id))
```

Seeded users: alice@ajaia.test, bob@ajaia.test, carol@ajaia.test, all with the
password from the `DEMO_PASSWORD` environment variable. The password is shown on the
login page and in the README, so these are public demo accounts. Alice has one owned
doc that is shared with Bob, so reviewers can see the sharing flow immediately.

### Content and formatting persistence

- The Yjs document state is the source of truth for content. It preserves every Tiptap
  node and mark (headings, lists, bold, and so on) exactly.
- **Import:**
  - The server converts the file to HTML.
    - `.docx`: `mammoth`.
    - `.md`: `markdown`.
    - `.txt`: escaped paragraphs.
  - The HTML is sanitized with `nh3` and stored as `seed_html` on a new doc with empty
    `ydoc_state`.
  - On first open, after sync, if the Yjs fragment is empty and `seed_html` is present,
    the client runs `editor.commands.setContent(seed_html)`. This writes the content
    into Yjs, so it gets saved.
  - Then the client clears `seed_html` with a PATCH.
  - *Builder's call:* converting HTML to Yjs on the server would need the ProseMirror
    schema in Python. Seeding on the client avoids that. If two clients open a freshly
    imported doc at the same instant, the seed could apply twice. This is acceptable
    for this scope and noted in the README.
- Titles live in Postgres, not Yjs. Renames are REST calls, and other open clients see
  the new title on their next load.

### Fallback if the real-time spike fails

- If `pycrdt-websocket` can't be made to work with Tiptap within about 45 minutes, drop
  live co-editing.
- Instead, store Tiptap JSON in a `content jsonb` column. Autosave with
  `PUT /documents/{id}/content`, debounced about 1 s, with an updated_at check to
  detect conflicts.
- Keep a lightweight presence WebSocket that shows who else has the doc open, if time
  allows.
- The README states this decision and why.

## Testing

- pytest with FastAPI's `TestClient` against a throwaway SQLite or Postgres database.
- **Auth tests:**
  - Signup returns a token, and the stored hash isn't the plain password.
  - A duplicate email gets 409. A short password or bad email gets 422.
  - A wrong password and an unknown email get the same 401.
  - The sixth failed login in 15 minutes gets 429.
  - An expired or tampered token gets 401 on REST and a rejected WebSocket.
- **Access-control tests (the "meaningful" test):**
  - The owner can read, rename, share, and delete.
  - A shared user can read and open the WebSocket, but cannot rename, share, or delete.
  - A stranger gets 404 on REST and a rejected WebSocket.
  - Unauthenticated requests get 401.
  - Unsharing a user closes that user's open WebSocket.
- **Import tests:**
  - Each supported type produces the expected HTML.
  - A `.pdf` gets 415.
  - A file over 2 MB gets 413.
  - Script tags are stripped.
- Frontend: manual check in two browsers (one normal window, one private window,
  logged in as different users). It's listed in the README as a manual test script.

## Deployment

- **Vercel:** Next.js. Environment variables `NEXT_PUBLIC_API_URL` and
  `NEXT_PUBLIC_WS_URL`.
- **Render (free web service):**
  - FastAPI, run with `uvicorn app.main:app --host 0.0.0.0 --port $PORT`.
  - Environment variables `DATABASE_URL`, `SECRET_KEY`, `CORS_ORIGIN`,
    `DEMO_PASSWORD`. The app refuses to start without `SECRET_KEY`.
  - Seed users on startup if missing.
- **Neon:** free Postgres.
- The README warns about Render's cold start and suggests opening the API health URL
  first.

## Repo layout

```
ajaia assessment/
  frontend/          Next.js app
  backend/           FastAPI app (app/, tests/, pyproject.toml)
  docs/              this spec, plan
  README.md  ARCHITECTURE.md  AI_WORKFLOW.md  SUBMISSION.md  VIDEO_URL.txt
  screenshots/
```

## Suggested order (time budget)

1. **Backend skeleton** (about 1 h 30 min): models, seed data, signup, login, password
   hashing, rate limit, document and share CRUD, access rule, tests.
2. **Real-time spike** (about 45 min, hard stop): Tiptap with `y-websocket` connected
   to FastAPI's `pycrdt-websocket`, two tabs syncing, and state saved to Postgres. If
   it fails, use the fallback.
3. **Frontend** (about 1 h 45 min): login, signup, logout, dashboard, editor and
   toolbar, share dialog, rename, error toasts.
4. **Import** (about 30 min).
5. **Deploy** (about 30 min).
6. **Docs, screenshots, video** (about 45 min).

## Left to the builder

- The exact `pycrdt-websocket` and `pycrdt` versions (pin them). The adapter shape
  depends on the version.
- UI styling details, component structure, and the toast library.
- The exact cursor color palette and how colors are assigned at signup.
- Whether to use Alembic or `SQLModel.metadata.create_all` (create_all is fine here).
