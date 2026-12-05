# Collaborative Doc Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a Google Docs–style editor with email/password auth, rich text, file import,
sharing, persistence, and real-time co-editing, deployed at a live URL.

**Architecture:** A Next.js client (Vercel) talks REST with a Bearer token to one FastAPI
app (Render). The same app serves a Yjs WebSocket at `/ws/{doc_id}` through
`pycrdt-websocket`. Postgres (Neon) stores users, documents (Yjs state as bytes), and
shares. One access function decides every REST and WebSocket permission.

**Tech Stack:** Python 3.12, uv, FastAPI, SQLModel, psycopg 3, PyJWT, argon2-cffi,
pycrdt, pycrdt-websocket, mammoth, markdown, nh3, pytest. Next.js (App Router,
TypeScript), Tailwind, Tiptap v3 (StarterKit, Collaboration, CollaborationCaret), yjs,
y-websocket, sonner.

**Spec:** `docs/superpowers/specs/2026-12-05-collab-doc-editor-design.md`

## Global Constraints

- Timebox 4–6 hours total, including docs and video. Real-time spike hard stop: 45 minutes, then the Fallback task.
- Free hosting only: Vercel, Render free web service, Neon free Postgres. Reviewers install and pay for nothing.
- Auth never depends on cookies. REST: `Authorization: Bearer <token>`. WebSocket: `?token=`.
- Token: PyJWT HS256, signed with `SECRET_KEY`, `sub` = user id as a string, 7-day expiry.
- Password 8–128 characters. Name 1–100 characters. Email trimmed and lowercased.
- Login rate limit: 5 failed attempts per email in 15 minutes, then 429.
- Wrong email and wrong password return the same 401 with detail `"Invalid email or password"`.
- Non-access to a doc returns 404 on REST. Owner-only actions: rename, share, unshare, delete.
- WebSocket close codes: 4401 bad token, 4403 no access or access revoked.
- Title 1–200 characters after trimming.
- Import: `.txt`, `.md`, `.docx` only, ≤ 2 MB. Other types 415, too large 413, empty or unreadable 422. HTML sanitized with `nh3`.
- Yjs state saved ~2 s after the last edit and when the last client leaves. Save skipped if the doc row is gone.
- Env vars: backend `DATABASE_URL`, `SECRET_KEY`, `CORS_ORIGIN`, `DEMO_PASSWORD`. Frontend `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL`. Backend refuses to start without `SECRET_KEY`.
- Seeded users alice@ajaia.test, bob@ajaia.test, carol@ajaia.test, password `DEMO_PASSWORD`. Alice owns one doc shared with Bob.
- Pin exact versions of every dependency, and especially `pycrdt` and `pycrdt-websocket`.

## Review Focus

1. **Seeded `.test` emails.** Pydantic's `EmailStr` (email-validator) rejects special-use domains like `.test`, which would break every demo login. Use a plain regex instead. Test: Task 3 `test_login_seeded_test_domain`.
2. **Email case and whitespace.** Signing up as `" Bob2@Ajaia.Test "` then logging in or being shared as `bob2@ajaia.test` must find the same user. Tests: Task 3 `test_email_normalized`, Task 5 `test_share_email_case_insensitive`.
3. **Odd import filenames and encodings.** `Notes.MD` is accepted, a file with no extension gets 415, a non-UTF-8 `.txt` gets 422, and the title is the filename stem. Tests: Task 6.
4. **WebSocket close codes reaching the browser.** Closing before `accept()` makes the browser see 1006, not 4403, so the client can't show "Access removed". Always accept, then close. Tests: Task 7 uses `websocket_connect` succeeding, then a 4401/4403 close.
5. **Deleting a doc while people are editing it.** Open sockets close with 4403, and a pending debounced save must not crash or recreate the row. Test: Task 8 `test_delete_doc_closes_sockets_and_skips_save`.

---

## File Structure

```
.gitignore
backend/
  pyproject.toml
  app/
    config.py        Settings loaded from env; normalizes DATABASE_URL
    db.py            engine factory, session dependency, create_all
    models.py        User, Document, DocumentShare
    seed.py          demo users and the welcome doc
    security.py      password hashing, tokens, login rate limiter
    deps.py          current-user dependency, user_from_token
    access.py        the access rule
    importers.py     file bytes → sanitized HTML
    routes/auth.py   signup, login, me
    routes/documents.py  document CRUD, list, import
    routes/shares.py share list/add/remove
    realtime/connections.py  open-socket registry for revocation
    realtime/rooms.py        Yjs room store, load and save to Postgres
    realtime/ws.py           FastAPI WebSocket → pycrdt-websocket adapter, endpoint
    main.py          create_app(), lifespan, CORS, /health
  tests/
    conftest.py test_security.py test_auth.py test_documents.py test_shares.py
    test_import.py test_ws.py test_revocation.py
frontend/
  lib/api.ts          token storage, api() fetch wrapper, ApiError
  lib/useMe.ts        auth guard hook
  app/layout.tsx      Toaster
  app/login/page.tsx  app/signup/page.tsx
  app/page.tsx        dashboard
  app/docs/[id]/page.tsx  document page
  components/Editor.tsx Toolbar.tsx TitleInput.tsx ShareDialog.tsx PresenceBar.tsx
render.yaml
README.md ARCHITECTURE.md AI_WORKFLOW.md SUBMISSION.md VIDEO_URL.txt screenshots/
```

Order differs slightly from the spec: backend REST (Tasks 1–6), then the spike's backend half
(Task 7), revocation (Task 8), then frontend. The spike clock covers Task 7 plus Task 11
Steps 1–4. If two tabs aren't syncing when it runs out, do the Fallback task instead of the
rest of Tasks 7, 8 and 11's collaboration steps.

---

### Task 1: Repo and backend skeleton

**Files:**
- Create: `.gitignore`, `backend/pyproject.toml`, `backend/app/__init__.py`, `backend/app/config.py`, `backend/app/db.py`, `backend/app/models.py`, `backend/app/main.py`
- Test: `backend/tests/conftest.py`, `backend/tests/test_health.py`

**Interfaces:**
- Produces:
  - `Settings(database_url: str, secret_key: str, cors_origin: str, demo_password: str)` dataclass; `load_settings() -> Settings` raises `RuntimeError("SECRET_KEY is required")` when unset. Defaults: `DATABASE_URL="sqlite:///./dev.db"`, `CORS_ORIGIN="http://localhost:3000"`, `DEMO_PASSWORD="ajaia-demo-2026"`. Rewrites `postgres://` and `postgresql://` to `postgresql+psycopg://`.
  - `make_engine(url: str) -> Engine` (SQLite: `check_same_thread=False`, `StaticPool` when the URL is `sqlite://`). `get_session(request) -> Iterator[Session]` reads `request.app.state.engine`.
  - Models (SQLModel, `table=True`):
    - `User(id: int pk, email: str unique index, name: str, color: str, password_hash: str, created_at: datetime)`
    - `Document(id: int pk, owner_id: int fk user.id index, title: str, ydoc_state: bytes | None, seed_html: str | None, created_at: datetime, updated_at: datetime)`
    - `DocumentShare(document_id: int fk document.id pk, user_id: int fk user.id pk, created_at: datetime)`
    - Times are UTC (`datetime.now(timezone.utc)`).
  - `create_app(settings: Settings | None = None) -> FastAPI`. Lifespan creates the engine, runs `SQLModel.metadata.create_all`, and sets `app.state.settings` and `app.state.engine`. CORS allows only `settings.cors_origin`, methods `*`, headers `Authorization, Content-Type`. `GET /health -> {"ok": true}`.
  - conftest fixtures: `settings` (`sqlite://`, `secret_key="test-secret"`, `demo_password="demo-pass-123"`), `client` (`with TestClient(create_app(settings)) as c: yield c`).

- [ ] **Step 1: Init the repo**

Run: `git init && printf '.venv/\n__pycache__/\n*.db\nnode_modules/\n.next/\n.env*\n' > .gitignore`

Create `backend/pyproject.toml` with the Python deps from Tech Stack plus `uvicorn[standard]`, `python-multipart`, `psycopg[binary]`, and dev deps `pytest` and `httpx`. Run `cd backend && uv sync`.

- [ ] **Step 2: Write the failing tests**

```python
def test_health(client):
    assert client.get("/health").json() == {"ok": True}

def test_missing_secret_key_fails(monkeypatch):
    monkeypatch.delenv("SECRET_KEY", raising=False)
    with pytest.raises(RuntimeError, match="SECRET_KEY is required"):
        load_settings()

def test_postgres_url_normalized(monkeypatch):
    monkeypatch.setenv("SECRET_KEY", "x")
    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@h/db")
    assert load_settings().database_url == "postgresql+psycopg://u:p@h/db"
```

- [ ] **Step 3: Run them to make sure they fail**

Run: `cd backend && uv run pytest tests/test_health.py -v`
Expected: FAIL with an import error.

- [ ] **Step 4: Implement config, db, models and main as specified in Interfaces**

- [ ] **Step 5: Run the tests and make sure they pass**

Run: `cd backend && uv run pytest -v`
Expected: 3 passed.

- [ ] **Step 6: Commit**

```bash
git add .gitignore backend docs
git commit -m "feat(backend): app skeleton, config, models, health check"
```

---

### Task 2: Security primitives

**Files:**
- Create: `backend/app/security.py`
- Test: `backend/tests/test_security.py`

**Interfaces:**
- Produces:
  - `hash_password(plain: str) -> str` and `verify_password(hash: str, plain: str) -> bool`, using `argon2.PasswordHasher`. `verify_password` returns False on mismatch and never raises.
  - `create_token(user_id: int, secret: str, now: datetime | None = None) -> str`. The token carries `sub=str(user_id)`, `iat`, and `exp = now + 7 days`. PyJWT ≥ 2.10 rejects a non-string `sub`.
  - `decode_token(token: str, secret: str) -> int` raises `InvalidToken` on a bad signature, an expired token, or a malformed `sub`.
  - `LoginRateLimiter(max_failures: int = 5, window_seconds: float = 900, clock: Callable[[], float] = time.monotonic)` with `is_blocked(email) -> bool`, `record_failure(email) -> None` and `reset(email) -> None`. It keeps a per-email list of failure timestamps and prunes entries older than the window. `# ponytail: in-memory, single instance only`.

- [ ] **Step 1: Write the failing tests**

```python
def test_hash_roundtrip():
    h = hash_password("correct horse")
    assert h != "correct horse"
    assert verify_password(h, "correct horse")
    assert not verify_password(h, "wrong")

def test_token_roundtrip():
    assert decode_token(create_token(42, "s"), "s") == 42

def test_token_wrong_secret():
    with pytest.raises(InvalidToken):
        decode_token(create_token(1, "s"), "other")

def test_token_expired():
    old = datetime.now(timezone.utc) - timedelta(days=8)
    with pytest.raises(InvalidToken):
        decode_token(create_token(1, "s", now=old), "s")

def test_rate_limiter_blocks_then_expires():
    t = [0.0]
    rl = LoginRateLimiter(clock=lambda: t[0])
    for _ in range(5):
        assert not rl.is_blocked("a@x.io")
        rl.record_failure("a@x.io")
    assert rl.is_blocked("a@x.io")
    assert not rl.is_blocked("b@x.io")
    t[0] = 901
    assert not rl.is_blocked("a@x.io")
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `cd backend && uv run pytest tests/test_security.py -v`
Expected: FAIL with an import error.

- [ ] **Step 3: Implement `security.py` per Interfaces**

- [ ] **Step 4: Run them and make sure they pass**

Run: `cd backend && uv run pytest tests/test_security.py -v`
Expected: 5 passed.

- [ ] **Step 5: Commit**

```bash
git add backend && git commit -m "feat(backend): password hashing, tokens, login rate limiter"
```

---

### Task 3: Auth routes, current user, seed data

**Files:**
- Create: `backend/app/deps.py`, `backend/app/routes/__init__.py`, `backend/app/routes/auth.py`, `backend/app/seed.py`
- Modify: `backend/app/main.py` (include the router, call `seed` in the lifespan, set `app.state.login_limiter = LoginRateLimiter()`)
- Test: `backend/tests/test_auth.py`, `backend/tests/conftest.py`

**Interfaces:**
- Consumes: Task 1 models and `get_session`, Task 2 `security`.
- Produces:
  - `EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")` and `normalize_email(raw: str) -> str` (strip + lower). Request models use plain `str` fields with validators, **not** `EmailStr`.
  - `POST /auth/signup {name, email, password}` returns 201 `{token, user}`. `POST /auth/login {email, password}` returns 200 `{token, user}`. `GET /me` returns `user`. `user` is `{id, email, name, color}`.
  - `PALETTE: list[str]` with 8 hex colors. A new user's color is `PALETTE[user_count % len(PALETTE)]`.
  - `user_from_token(session: Session, token: str | None, secret: str) -> User | None` for both REST and the WebSocket. `get_current_user` is a FastAPI dependency that reads the Bearer header and raises 401 `"Not authenticated"`.
  - `seed(session: Session, demo_password: str) -> None` is idempotent. It creates alice, bob and carol (names Alice, Bob, Carol) if missing. If alice owns no doc, it adds one titled `"Welcome to Ajaia Docs"` with `seed_html` set to a short intro paragraph, and shares it with bob.
  - conftest: `login(client, email, password="demo-pass-123") -> dict[str, str]` returns `{"Authorization": "Bearer ..."}`. Header fixtures `alice`, `bob`, `carol`.

- [ ] **Step 1: Write the failing tests**

```python
def test_signup_returns_token_and_hashes(client, settings):
    r = client.post("/auth/signup", json={"name": "Dee", "email": "dee@x.io", "password": "longenough"})
    assert r.status_code == 201
    me = client.get("/me", headers={"Authorization": f"Bearer {r.json()['token']}"}).json()
    assert me["email"] == "dee@x.io"
    with Session(client.app.state.engine) as s:
        u = s.exec(select(User).where(User.email == "dee@x.io")).one()
        assert u.password_hash != "longenough"

def test_signup_duplicate_409(client):
    r = client.post("/auth/signup", json={"name": "A", "email": "ALICE@ajaia.test", "password": "longenough"})
    assert r.status_code == 409

@pytest.mark.parametrize("body", [
    {"name": "A", "email": "a@x.io", "password": "short"},
    {"name": "A", "email": "a@x.io", "password": "x" * 129},
    {"name": "A", "email": "not-an-email", "password": "longenough"},
    {"name": "  ", "email": "a@x.io", "password": "longenough"},
])
def test_signup_invalid_422(client, body):
    assert client.post("/auth/signup", json=body).status_code == 422

def test_login_seeded_test_domain(client):
    r = client.post("/auth/login", json={"email": "alice@ajaia.test", "password": "demo-pass-123"})
    assert r.status_code == 200 and r.json()["user"]["name"] == "Alice"

def test_email_normalized(client):
    client.post("/auth/signup", json={"name": "B2", "email": " Bob2@Ajaia.Test ", "password": "longenough"})
    r = client.post("/auth/login", json={"email": "bob2@ajaia.test", "password": "longenough"})
    assert r.status_code == 200

def test_login_errors_identical(client):
    a = client.post("/auth/login", json={"email": "alice@ajaia.test", "password": "wrongpass"})
    b = client.post("/auth/login", json={"email": "nobody@ajaia.test", "password": "wrongpass"})
    assert a.status_code == b.status_code == 401
    assert a.json() == b.json() == {"detail": "Invalid email or password"}

def test_login_rate_limited(client):
    for _ in range(5):
        client.post("/auth/login", json={"email": "carol@ajaia.test", "password": "wrongpass"})
    r = client.post("/auth/login", json={"email": "carol@ajaia.test", "password": "demo-pass-123"})
    assert r.status_code == 429

@pytest.mark.parametrize("auth", [None, "Bearer garbage", "Bearer " + create_token(1, "other-secret")])
def test_me_rejects_bad_tokens(client, auth):
    headers = {"Authorization": auth} if auth else {}
    assert client.get("/me", headers=headers).status_code == 401

def test_token_for_deleted_user_401(client, settings):
    with Session(client.app.state.engine) as s:
        u = User(email="gone@x.io", name="G", color="#000", password_hash="x")
        s.add(u); s.commit(); s.refresh(u); token = create_token(u.id, settings.secret_key)
        s.delete(u); s.commit()
    assert client.get("/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401

def test_seed_idempotent(client, settings):
    with Session(client.app.state.engine) as s:
        seed(s, settings.demo_password)
        assert len(s.exec(select(User)).all()) == 3
        assert len(s.exec(select(Document)).all()) == 1
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `cd backend && uv run pytest tests/test_auth.py -v`
Expected: FAIL (404s or import errors).

- [ ] **Step 3: Implement `deps.py`, `routes/auth.py`, `seed.py`, and wire them into `main.py`**

Login flow: if `limiter.is_blocked(email)` return 429 `"Too many attempts, try again later"`. On failure call `record_failure`. On success call `reset`. Run `verify_password` against a fixed dummy hash when the user doesn't exist, so both failure paths take similar time.

- [ ] **Step 4: Run all tests and make sure they pass**

Run: `cd backend && uv run pytest -v`
Expected: all passed.

- [ ] **Step 5: Commit**

```bash
git add backend && git commit -m "feat(backend): signup, login, current user, demo seed"
```

---

### Task 4: Access rule and document CRUD

**Files:**
- Create: `backend/app/access.py`, `backend/app/routes/documents.py`
- Modify: `backend/app/main.py` (include the router)
- Test: `backend/tests/test_documents.py`

**Interfaces:**
- Consumes: Task 3 `get_current_user`, conftest `alice`/`bob`/`carol`.
- Produces:
  - `can_access(session, doc: Document, user: User) -> bool` (owner, or a share row exists).
  - `get_doc_for(session, doc_id: int, user: User) -> Document` raises 404 `"Document not found"` when the doc is missing or `can_access` is False. `require_owner(doc, user) -> None` raises 403 `"Only the owner can do this"`. 403 is safe here because the caller already has access.
  - `DocSummary = {id, title, owner: {id, name, email}, updated_at}`.
  - `GET /documents -> {owned: [DocSummary], shared: [DocSummary]}`, each list ordered by `updated_at` desc.
  - `POST /documents {title?}` returns 201 `DocSummary`. The default title is `"Untitled document"`.
  - `GET /documents/{id} -> DocSummary + {seed_html: str | null, is_owner: bool}`.
  - `PATCH /documents/{id} {title}` (owner only) trims the title, enforces 1–200 characters (else 422), bumps `updated_at`, and returns `DocSummary`.
  - `DELETE /documents/{id}` (owner only) returns 204 and deletes share rows first. Task 8 adds socket closing here.

- [ ] **Step 1: Write the failing tests**

```python
def welcome_id(client, h):
    return client.get("/documents", headers=h).json()["owned"][0]["id"]

def test_lists_owned_and_shared(client, alice, bob, carol):
    assert len(client.get("/documents", headers=alice).json()["owned"]) == 1
    b = client.get("/documents", headers=bob).json()
    assert b["owned"] == [] and b["shared"][0]["owner"]["email"] == "alice@ajaia.test"
    assert client.get("/documents", headers=carol).json() == {"owned": [], "shared": []}

def test_create_and_get(client, carol):
    d = client.post("/documents", json={}, headers=carol).json()
    assert d["title"] == "Untitled document"
    got = client.get(f"/documents/{d['id']}", headers=carol).json()
    assert got["is_owner"] is True and got["seed_html"] is None

def test_owner_can_rename_and_delete(client, alice):
    i = welcome_id(client, alice)
    assert client.patch(f"/documents/{i}", json={"title": "  Plan  "}, headers=alice).json()["title"] == "Plan"
    assert client.delete(f"/documents/{i}", headers=alice).status_code == 204
    assert client.get(f"/documents/{i}", headers=alice).status_code == 404

def test_shared_user_reads_but_cannot_rename_or_delete(client, alice, bob):
    i = welcome_id(client, alice)
    assert client.get(f"/documents/{i}", headers=bob).json()["is_owner"] is False
    assert client.patch(f"/documents/{i}", json={"title": "x"}, headers=bob).status_code == 403
    assert client.delete(f"/documents/{i}", headers=bob).status_code == 403

def test_stranger_gets_404_everywhere(client, alice, carol):
    i = welcome_id(client, alice)
    assert client.get(f"/documents/{i}", headers=carol).status_code == 404
    assert client.patch(f"/documents/{i}", json={"title": "x"}, headers=carol).status_code == 404
    assert client.delete(f"/documents/{i}", headers=carol).status_code == 404
    assert client.get("/documents/99999", headers=carol).status_code == 404

@pytest.mark.parametrize("title", ["", "   ", "x" * 201])
def test_bad_titles_422(client, alice, title):
    i = welcome_id(client, alice)
    assert client.patch(f"/documents/{i}", json={"title": title}, headers=alice).status_code == 422

def test_unauthenticated_401(client):
    assert client.get("/documents").status_code == 401
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `cd backend && uv run pytest tests/test_documents.py -v`
Expected: FAIL (404 on `/documents`).

- [ ] **Step 3: Implement `access.py` and `routes/documents.py` per Interfaces**

- [ ] **Step 4: Run all tests and make sure they pass**

Run: `cd backend && uv run pytest -v`
Expected: all passed.

- [ ] **Step 5: Commit**

```bash
git add backend && git commit -m "feat(backend): access rule and document CRUD"
```

---

### Task 5: Shares

**Files:**
- Create: `backend/app/routes/shares.py`
- Modify: `backend/app/main.py` (include the router)
- Test: `backend/tests/test_shares.py`

**Interfaces:**
- Consumes: Task 4 `get_doc_for`, `require_owner`; Task 3 `normalize_email`.
- Produces:
  - `GET /documents/{id}/shares` (owner only) returns `[{user_id, email, name}]`. This endpoint isn't in the spec; the share dialog needs it to list current shares.
  - `POST /documents/{id}/shares {email}` (owner only) returns 201 `{user_id, email, name}`. Unknown email gives 404 `"No user with that email"`, the owner's own email gives 422 `"You already own this document"`, and a duplicate gives 409 `"Already shared with this user"`.
  - `DELETE /documents/{id}/shares/{user_id}` (owner only) returns 204, or 404 if no such share. Task 8 adds socket closing here.

- [ ] **Step 1: Write the failing tests**

```python
def test_share_flow(client, alice, carol):
    i = welcome_id(client, alice)
    assert client.post(f"/documents/{i}/shares", json={"email": "carol@ajaia.test"}, headers=alice).status_code == 201
    assert client.get(f"/documents/{i}", headers=carol).status_code == 200
    cid = client.get("/me", headers=carol).json()["id"]
    assert client.delete(f"/documents/{i}/shares/{cid}", headers=alice).status_code == 204
    assert client.get(f"/documents/{i}", headers=carol).status_code == 404

def test_share_email_case_insensitive(client, alice):
    i = welcome_id(client, alice)
    r = client.post(f"/documents/{i}/shares", json={"email": "  CAROL@Ajaia.test "}, headers=alice)
    assert r.status_code == 201

@pytest.mark.parametrize("email,code", [
    ("nobody@ajaia.test", 404), ("alice@ajaia.test", 422), ("bob@ajaia.test", 409),
])
def test_share_rejections(client, alice, email, code):
    i = welcome_id(client, alice)
    assert client.post(f"/documents/{i}/shares", json={"email": email}, headers=alice).status_code == code

def test_shared_user_cannot_manage_shares(client, alice, bob):
    i = welcome_id(client, alice)
    assert client.post(f"/documents/{i}/shares", json={"email": "carol@ajaia.test"}, headers=bob).status_code == 403
    assert client.get(f"/documents/{i}/shares", headers=bob).status_code == 403

def test_stranger_cannot_see_shares(client, alice, carol):
    i = welcome_id(client, alice)
    assert client.get(f"/documents/{i}/shares", headers=carol).status_code == 404
```

Move `welcome_id` into `conftest.py` so both test files share it.

- [ ] **Step 2: Run them to make sure they fail**

Run: `cd backend && uv run pytest tests/test_shares.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `routes/shares.py` per Interfaces**

- [ ] **Step 4: Run all tests and make sure they pass**

Run: `cd backend && uv run pytest -v`
Expected: all passed.

- [ ] **Step 5: Commit**

```bash
git add backend && git commit -m "feat(backend): share, unshare, list shares"
```

---

### Task 6: File import

**Files:**
- Create: `backend/app/importers.py`
- Modify: `backend/app/routes/documents.py` (add the import route **above** `/documents/{id}` routes)
- Test: `backend/tests/test_import.py`

**Interfaces:**
- Produces:
  - `MAX_IMPORT_BYTES = 2 * 1024 * 1024`
  - `ALLOWED_TAGS = {"p", "br", "h1", "h2", "h3", "strong", "b", "em", "i", "u", "ul", "ol", "li"}`. nh3 keeps the text of disallowed tags and drops their content for `script` and `style`.
  - `class UnsupportedFileType(Exception)` and `class UnreadableFile(Exception)`
  - `file_to_html(filename: str, data: bytes) -> str`. The extension is matched case-insensitively. `.txt` is decoded as `utf-8-sig` (decode error → `UnreadableFile`), split on blank lines into `<p>`, with single newlines becoming `<br>` and all text `html.escape`d. `.md` uses `markdown.markdown`. `.docx` uses `mammoth.convert_to_html(BytesIO(data)).value`, and any exception becomes `UnreadableFile`. Output goes through `nh3.clean(html, tags=ALLOWED_TAGS)`. Empty data, or output with no visible text, raises `UnreadableFile`.
  - `POST /documents/import` (multipart field `file`) returns 201 `DocSummary`. It reads `MAX_IMPORT_BYTES + 1` bytes and returns 413 if over. It maps the exceptions to 415 and 422. The title is `Path(filename).stem[:200]` or `"Imported document"`, and `seed_html` is the HTML.
- Note: Task 7 clears `seed_html` on the server the first time Yjs state is saved, so no PATCH is needed to clear it. This simplifies the spec's client-side clear; the double-seed race is unchanged.

- [ ] **Step 1: Write the failing tests**

Build the `.docx` fixture in the test with `python-docx` (dev dependency): a document with one heading "Hello" and one paragraph "World".

```python
def upload(client, h, name, data):
    return client.post("/documents/import", files={"file": (name, data)}, headers=h)

def test_txt(client, alice):
    r = upload(client, alice, "notes.txt", b"a <b>\nline2\n\npara2")
    assert r.status_code == 201 and r.json()["title"] == "notes"
    html = client.get(f"/documents/{r.json()['id']}", headers=alice).json()["seed_html"]
    assert html == "<p>a &lt;b&gt;<br>line2</p><p>para2</p>"

def test_md_uppercase_ext(client, alice):
    r = upload(client, alice, "Notes.MD", b"# Title\n\n- one\n- two")
    html = client.get(f"/documents/{r.json()['id']}", headers=alice).json()["seed_html"]
    assert "<h1>Title</h1>" in html and "<li>one</li>" in html

def test_docx(client, alice, docx_bytes):
    r = upload(client, alice, "report.docx", docx_bytes)
    html = client.get(f"/documents/{r.json()['id']}", headers=alice).json()["seed_html"]
    assert "Hello" in html and "World" in html

def test_script_stripped(client, alice):
    r = upload(client, alice, "x.md", b"hi <script>alert(1)</script> <img src=x onerror=alert(1)>")
    html = client.get(f"/documents/{r.json()['id']}", headers=alice).json()["seed_html"]
    assert "script" not in html and "alert" not in html and "onerror" not in html

@pytest.mark.parametrize("name,data,code", [
    ("a.pdf", b"%PDF", 415),
    ("README", b"text", 415),
    ("big.txt", b"a" * (2 * 1024 * 1024 + 1), 413),
    ("empty.txt", b"", 422),
    ("blank.md", b"   \n\n ", 422),
    ("latin1.txt", "café".encode("latin-1"), 422),
    ("broken.docx", b"not a zip", 422),
])
def test_rejections(client, alice, name, data, code):
    assert upload(client, alice, name, data).status_code == code

def test_import_requires_auth(client):
    assert client.post("/documents/import", files={"file": ("a.txt", b"x")}).status_code == 401
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `cd backend && uv run pytest tests/test_import.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `importers.py` and the route per Interfaces**

- [ ] **Step 4: Run all tests and make sure they pass**

Run: `cd backend && uv run pytest -v`
Expected: all passed.

- [ ] **Step 5: Commit**

```bash
git add backend && git commit -m "feat(backend): import .txt/.md/.docx as new document"
```

---

### Task 7: Real-time WebSocket (spike, backend half)

**Start the 45-minute spike clock here.**

**Files:**
- Create: `backend/app/realtime/__init__.py`, `backend/app/realtime/connections.py`, `backend/app/realtime/rooms.py`, `backend/app/realtime/ws.py`
- Modify: `backend/app/main.py` (start the room store in the lifespan, include the WS route), `backend/pyproject.toml` (pin the exact `pycrdt` and `pycrdt-websocket` versions that work)
- Test: `backend/tests/test_ws.py`

**Interfaces:**
- Consumes: Task 3 `user_from_token`, Task 4 `can_access`.
- Produces:
  - `ConnectionRegistry` in `connections.py` holds `doc_id → {user_id → set[WebSocket]}`, with `add(doc_id, user_id, ws)`, `remove(doc_id, user_id, ws) -> int` (returns the number of sockets left for the doc), `async close_user(doc_id, user_id, code: int)`, and `async close_doc(doc_id, code: int)`. Stored at `app.state.connections`.
  - `RoomStore(engine, save_delay: float = 2.0)` in `rooms.py`, stored at `app.state.rooms`.
    - `async start()` and `async stop()` start and stop the pinned version's `WebsocketServer`; `stop()` saves every dirty room first.
    - `async get_room(doc_id: int) -> YRoom` uses an `asyncio.Lock`. On first use it creates a `pycrdt.Doc`, applies `ydoc_state` if present, registers and starts the room, and calls `ydoc.observe(...)` to schedule a debounced save.
    - `async save(doc_id: int)` writes `ydoc.get_update()` to `ydoc_state`, sets `seed_html = None`, and bumps `updated_at`. It runs the DB work via `anyio.to_thread.run_sync`, and is a no-op if the row is gone.
    - `async drop(doc_id: int, save: bool = True)` cancels the pending save, optionally saves, and deletes the room.
  - `class StarletteChannel` in `ws.py` wraps a FastAPI `WebSocket` into the channel interface the pinned `pycrdt-websocket` expects. Usually that's `path: str` (set to `str(doc_id)`), `async send(bytes)`, `async recv() -> bytes`, and `__aiter__`/`__anext__` that raises `StopAsyncIteration` on disconnect. Confirm the shape against the pinned version's `Channel` protocol.
  - `@app.websocket("/ws/{doc_id}")`. Steps, in order:
    1. Always `await ws.accept()` first.
    2. Resolve the user from `?token=`. If there's none, `close(4401)`.
    3. If the doc doesn't exist or `can_access` is False, `close(4403)`.
    4. `connections.add`, then `room = await rooms.get_room(doc_id)`, then `await room.serve(StarletteChannel(ws, doc_id))`.
    5. In `finally`: `connections.remove`. If it returns 0, `await rooms.drop(doc_id)`.

- [ ] **Step 1: Write the failing tests**

```python
from pycrdt import Doc, Text, create_update_message

def ws_url(i, token): return f"/ws/{i}?token={token}"

def close_code(ws) -> int:
    with pytest.raises(WebSocketDisconnect) as e:
        while True: ws.receive_bytes()
    return e.value.code

@pytest.mark.parametrize("query", ["", "?token=garbage", "?token=" + create_token(1, "other-secret")])
def test_ws_bad_token_4401(client, alice, query):
    i = welcome_id(client, alice)
    with client.websocket_connect(f"/ws/{i}{query}") as ws:  # accepted, then closed
        assert close_code(ws) == 4401

def test_ws_stranger_4403(client, alice, carol):
    i = welcome_id(client, alice)
    with client.websocket_connect(ws_url(i, carol["Authorization"][7:])) as ws:
        assert close_code(ws) == 4403

def test_ws_shared_user_persists_on_last_leave(client, alice, bob):
    i = welcome_id(client, alice)
    src = Doc(); src["default"] = text = Text(); text += "hello from bob"
    with client.websocket_connect(ws_url(i, bob["Authorization"][7:])) as ws:
        ws.send_bytes(create_update_message(src.get_update()))
    with Session(client.app.state.engine) as s:
        d = s.get(Document, i)
        assert d.ydoc_state is not None and d.seed_html is None
    restored = Doc(); restored.apply_update(d.ydoc_state)
    assert str(restored.get("default", type=Text)) == "hello from bob"
```

The leave in the persistence test has to finish its save before the assertion. If it races in `TestClient`, retry the DB read for up to 1 s instead of adding sleeps to app code.

- [ ] **Step 2: Run them to make sure they fail**

Run: `cd backend && uv run pytest tests/test_ws.py -v`
Expected: FAIL (connection refused or 403).

- [ ] **Step 3: Implement `connections.py`, `rooms.py`, `ws.py` and the lifespan wiring per Interfaces. Pin versions.**

- [ ] **Step 4: Run all tests and make sure they pass**

Run: `cd backend && uv run pytest -v`
Expected: all passed.

- [ ] **Step 5: Commit**

```bash
git add backend && git commit -m "feat(backend): Yjs WebSocket rooms with auth and Postgres persistence"
```

---

### Task 8: Revocation over the WebSocket

**Files:**
- Modify: `backend/app/routes/shares.py` (DELETE share), `backend/app/routes/documents.py` (DELETE doc)
- Test: `backend/tests/test_revocation.py`

**Interfaces:**
- Consumes: Task 7 `app.state.connections`, `app.state.rooms`.
- Produces:
  - After the share row is deleted: `await connections.close_user(doc_id, user_id, 4403)`.
  - Doc DELETE, in this order: `await rooms.drop(doc_id, save=False)`, delete shares and the doc row, then `await connections.close_doc(doc_id, 4403)`. Both routes become `async def`.

- [ ] **Step 1: Write the failing tests**

```python
def test_unshare_closes_socket(client, alice, bob):
    i = welcome_id(client, alice)
    bob_id = client.get("/me", headers=bob).json()["id"]
    with client.websocket_connect(ws_url(i, bob["Authorization"][7:])) as ws:
        assert client.delete(f"/documents/{i}/shares/{bob_id}", headers=alice).status_code == 204
        assert close_code(ws) == 4403

def test_delete_doc_closes_sockets_and_skips_save(client, alice, bob):
    i = welcome_id(client, alice)
    with client.websocket_connect(ws_url(i, bob["Authorization"][7:])) as ws:
        src = Doc(); src["default"] = t = Text(); t += "late edit"
        ws.send_bytes(create_update_message(src.get_update()))
        assert client.delete(f"/documents/{i}", headers=alice).status_code == 204
        assert close_code(ws) == 4403
    with Session(client.app.state.engine) as s:
        assert s.get(Document, i) is None
    assert client.get(f"/documents/{i}", headers=alice).status_code == 404
```

Move `ws_url` and `close_code` into `conftest.py`.

- [ ] **Step 2: Run them to make sure they fail**

Run: `cd backend && uv run pytest tests/test_revocation.py -v`
Expected: FAIL (the socket stays open; the test hangs or times out). Add `timeout` handling via `pytest-timeout` at 10 s.

- [ ] **Step 3: Wire the closes per Interfaces**

- [ ] **Step 4: Run all tests and make sure they pass**

Run: `cd backend && uv run pytest -v`
Expected: all passed.

- [ ] **Step 5: Commit**

```bash
git add backend && git commit -m "feat(backend): close sockets on unshare and delete"
```

---

### Task 9: Frontend scaffold, API client, auth pages

**Files:**
- Create: `frontend/` via `npx create-next-app@latest frontend --ts --tailwind --app --eslint --no-src-dir --import-alias "@/*"`, plus `frontend/lib/api.ts`, `frontend/lib/useMe.ts`, `frontend/app/login/page.tsx`, `frontend/app/signup/page.tsx`, `frontend/.env.local.example`
- Modify: `frontend/app/layout.tsx` (mount `<Toaster />` from `sonner`)

**Interfaces:**
- Produces, in `lib/api.ts`:
  - `API_URL = process.env.NEXT_PUBLIC_API_URL!` and `WS_URL = process.env.NEXT_PUBLIC_WS_URL!` (for example `ws://localhost:8000/ws`).
  - `getToken(): string | null`, `setToken(t: string): void`, `clearToken(): void`. Key `"ajaia_token"`, each wrapped in try/catch.
  - `class ApiError extends Error { status: number }`. The message comes from FastAPI's `detail`: a string is used as is, and an array becomes its `msg` values joined with "; ".
  - `api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T>` adds the Bearer header and the JSON body and content type. On 401 for a path that isn't `/auth/*`, it calls `clearToken()` and `window.location.assign("/login")`. A 204 resolves to `undefined`.
  - Types: `User {id, email, name, color}`, `DocSummary {id, title, owner: {id, name, email}, updated_at}`, `DocDetail extends DocSummary {seed_html: string | null, is_owner: boolean}`, `Share {user_id, email, name}`.
- Produces, in `lib/useMe.ts`: `useMe(): { me: User | null, loading: boolean }`. It redirects to `/login` when there's no token and otherwise calls `GET /me`.
- Pages are client components:
  - `/login` has email and password fields, calls `api("/auth/login")`, then `setToken` and `router.replace("/")`. Below the form it shows "Demo accounts: alice@ajaia.test, bob@ajaia.test, carol@ajaia.test — password: ajaia-demo-2026" and links to `/signup`.
  - `/signup` has name, email and password fields (`minLength=8` and `maxLength=128` on the input), then logs in the same way.
  - Errors show with `toast.error(err.message)`.

- [ ] **Step 1: Scaffold, install `sonner`, add `.env.local.example` with both URLs**

- [ ] **Step 2: Implement `api.ts`, `useMe.ts`, login and signup pages per Interfaces**

- [ ] **Step 3: Verify the build**

Run: `cd frontend && npm run lint && npm run build`
Expected: both succeed with no type errors.

- [ ] **Step 4: Manual check**

Start the backend with `cd backend && SECRET_KEY=dev uv run uvicorn app.main:app --reload` and the frontend with `cd frontend && npm run dev`.
- Logging in as alice@ajaia.test lands on `/`.
- A wrong password shows "Invalid email or password".
- Signing up a new user lands on `/`.

- [ ] **Step 5: Commit**

```bash
git add frontend && git commit -m "feat(frontend): scaffold, API client, login and signup"
```

---

### Task 10: Dashboard and import UI

**Files:**
- Modify: `frontend/app/page.tsx`

**Interfaces:**
- Consumes: Task 9 `api`, `useMe`, types; backend `GET/POST /documents`, `DELETE /documents/{id}`, `POST /documents/import`.
- Produces: a dashboard with:
  - A header showing the user's name and a "Log out" button (`clearToken()`, then `/login`).
  - Sections "Owned by me" and "Shared with me". Each row shows the title (linking to `/docs/{id}`), the owner's name, and the updated time via `toLocaleString()`. Owned rows get a Delete button with `confirm()`. Each section has its own empty state.
  - A "New document" button (POST, then `router.push`).
  - An "Import file" button backed by a hidden `<input type="file" accept=".txt,.md,.docx">`, with the helper text "Supports .txt, .md, .docx up to 2 MB". It checks the size on the client (over 2 MB shows a toast and doesn't upload), uploads with `FormData` without setting a content type, then routes to the new doc.

- [ ] **Step 1: Implement the dashboard per Interfaces**

- [ ] **Step 2: Verify the build**

Run: `cd frontend && npm run lint && npm run build`
Expected: success.

- [ ] **Step 3: Manual check**
- Alice sees "Welcome to Ajaia Docs" under "Owned by me". Bob sees it under "Shared with me".
- Importing a `.md` opens the new doc. Picking a `.pdf` through "All files" shows the 415 message.

- [ ] **Step 4: Commit**

```bash
git add frontend && git commit -m "feat(frontend): dashboard with create, delete, import"
```

---

### Task 11: Editor page with real-time collaboration

**Files:**
- Create: `frontend/app/docs/[id]/page.tsx`, `frontend/components/Editor.tsx`, `frontend/components/Toolbar.tsx`, `frontend/components/TitleInput.tsx`, `frontend/components/PresenceBar.tsx`
- Install: `@tiptap/react @tiptap/pm @tiptap/starter-kit @tiptap/extension-collaboration @tiptap/extension-collaboration-caret yjs y-websocket y-prosemirror` (pin exact versions)

**Interfaces:**
- Consumes: Task 9 `api`, `WS_URL`, `getToken`, `useMe`; backend `GET/PATCH /documents/{id}` and `/ws/{id}`.
- Produces:
  - `page.tsx` reads the id with `useParams()` and loads `DocDetail`. On 404 it shows "Document not found" with a link back to the dashboard. Otherwise it renders `TitleInput`, `PresenceBar` and `Editor`, plus a Share button for the owner (wired in Task 12).
  - `Editor({ doc: DocDetail, me: User, onStatus(s: "connecting" | "connected" | "disconnected"), onPeers(p: {name: string, color: string}[]) })`:
    - In `useEffect`: `ydoc = new Y.Doc()`, `provider = new WebsocketProvider(WS_URL, String(doc.id), ydoc, { params: { token } })`.
    - Cleanup calls `provider.destroy()` and `ydoc.destroy()`.
    - Extensions: `StarterKit.configure({ undoRedo: false })` (Tiptap v3 StarterKit already includes Underline), `Collaboration.configure({ document: ydoc })`, `CollaborationCaret.configure({ provider, user: { name: me.name, color: me.color } })`.
    - `provider.on("status", ...)` drives `onStatus`. `provider.awareness.on("change", ...)` drives `onPeers`.
    - On `provider.on("sync", true)` the first time: if `editor.isEmpty && doc.seed_html`, call `editor.commands.setContent(doc.seed_html)`.
    - `provider.on("connection-close", (e) => ...)`: on code 4403, `provider.destroy()`, `toast.error("Access removed")`, `router.replace("/")`. On 4401, clear the token and go to `/login`.
  - `Toolbar({ editor })` has buttons for bold, italic, underline, H1, H2, H3, bullet list, numbered list, undo and redo. Undo and redo use the commands the Collaboration extension provides. Active state uses `editor.isActive`. Every button has an `aria-label`.
  - `TitleInput({ doc, editable })` saves on blur or Enter via PATCH, reverts and shows a toast on error, and ignores unchanged titles. Shared users see plain text.
  - `PresenceBar({ status, peers })` shows "Connected" or "Reconnecting…" and colored initials.

- [ ] **Step 1: Install packages, implement `Editor` with collaboration only (no toolbar yet), and render it on the page**

- [ ] **Step 2: Spike gate — two-tab sync**

Open the same doc as alice in a normal window and bob in a private window.
Expected: typing in one shows up in the other within ~1 s, with bob's named caret visible.

- [ ] **Step 3: Spike gate — persistence**

Close both tabs, wait 3 s, reopen as alice.
Expected: the text is still there. Restart the backend and reopen: the text is still there.

- [ ] **Step 4: Spike decision**

If Steps 2–3 pass within the 45-minute clock, stop the clock and continue. If not, revert the Task 7/8 and Editor-collab commits on a branch and do the **Fallback task**, then resume at Step 5 with the Fallback editor.

- [ ] **Step 5: Implement `Toolbar`, `TitleInput`, `PresenceBar` and the seed-on-first-sync per Interfaces**

- [ ] **Step 6: Verify the build**

Run: `cd frontend && npm run lint && npm run build`
Expected: success.

- [ ] **Step 7: Manual check**
- Every toolbar format applies and survives a reload.
- Undo and redo work.
- Renaming as alice shows the new title on bob's next load. Bob's title isn't editable.
- An imported `.docx` opens with its content, and a reload doesn't duplicate it.
- Carol opening alice's doc URL sees "Document not found".

- [ ] **Step 8: Commit**

```bash
git add frontend && git commit -m "feat(frontend): collaborative Tiptap editor with toolbar, title, presence"
```

---

### Task 12: Share dialog

**Files:**
- Create: `frontend/components/ShareDialog.tsx`
- Modify: `frontend/app/docs/[id]/page.tsx`

**Interfaces:**
- Consumes: backend `GET/POST /documents/{id}/shares`, `DELETE /documents/{id}/shares/{user_id}`.
- Produces: `ShareDialog({ docId: number, open: boolean, onClose() })`, using the native `<dialog>` element.
  - Lists current shares (name and email) with a Remove button each.
  - An email input with an Add button. Success appends to the list and clears the input; errors show the server message as a toast.

- [ ] **Step 1: Implement per Interfaces**

- [ ] **Step 2: Verify the build**

Run: `cd frontend && npm run lint && npm run build`
Expected: success.

- [ ] **Step 3: Manual check, with two windows**
- Alice shares with carol, and carol's dashboard shows the doc under "Shared with me".
- With carol in the doc, alice removes her. Carol sees "Access removed" and lands on the dashboard.

- [ ] **Step 4: Commit**

```bash
git add frontend && git commit -m "feat(frontend): share dialog with add and remove"
```

---

### Task 13: Deploy

**Files:**
- Create: `render.yaml`

**Interfaces:**
- Produces:
  - `render.yaml`: a free web service with `rootDir: backend`, build `pip install uv && uv sync --frozen`, start `uv run uvicorn app.main:app --host 0.0.0.0 --port $PORT`, health check `/health`. Env vars `DATABASE_URL`, `SECRET_KEY` (`generateValue: true`), `CORS_ORIGIN`, `DEMO_PASSWORD`.
  - The Vercel project uses root `frontend` with `NEXT_PUBLIC_API_URL=https://<render-host>` and `NEXT_PUBLIC_WS_URL=wss://<render-host>/ws`.

- [ ] **Step 1: Create the Neon database and copy its connection string**

- [ ] **Step 2: Deploy the backend on Render from `render.yaml`. Set `DATABASE_URL` to the Neon string and `CORS_ORIGIN` to the Vercel URL (update it after Step 3).**

- [ ] **Step 3: Deploy the frontend on Vercel with both env vars**

- [ ] **Step 4: Smoke test the live URLs**
- `https://<render-host>/health` returns `{"ok":true}`.
- The full manual script from Tasks 9–12 passes on the live URL, with two browsers and `wss://` connecting.
- A redeploy of the backend keeps documents, formatting and shares.

- [ ] **Step 5: Commit**

```bash
git add render.yaml && git commit -m "chore: Render blueprint"
```

---

### Task 14: Docs, screenshots, video

**Files:**
- Create: `README.md`, `ARCHITECTURE.md`, `AI_WORKFLOW.md`, `SUBMISSION.md`, `VIDEO_URL.txt`, `screenshots/*.png`

**Interfaces:**
- Produces:
  - `README.md` covers:
    - Live URLs and the demo accounts and password.
    - A warning about Render's cold start: open `/health` first and wait ~50 s.
    - Supported import types: `.txt`, `.md`, `.docx` up to 2 MB.
    - Local setup for both apps and how to run the tests (`cd backend && uv run pytest`).
    - The manual two-browser test script.
    - Known limits: imported content can be seeded twice if two people open a fresh import at the same instant; one backend instance only; stateless tokens; tokens in `localStorage`.
    - "Next": viewer role, OAuth, email verification, password reset, MFA, `token_version` for server logout, live title sync.
  - `ARCHITECTURE.md`: the spec's architecture diagram, the data model, the access rule, the WebSocket lifecycle and revocation, how content persists, and the auth design and its trade-offs.
  - `AI_WORKFLOW.md`: how AI was used (spec, plan, implementation, review), what was checked by hand, and what was corrected.
  - `SUBMISSION.md`: links to everything above, the video, and a checklist of goals 1–7 with their status.

- [ ] **Step 1: Write the docs per Interfaces**

- [ ] **Step 2: Take screenshots (dashboard, editor with two carets, share dialog, import), record the video, and put its URL in `VIDEO_URL.txt`**

- [ ] **Step 3: Final check**

Run: `cd backend && uv run pytest -v && cd ../frontend && npm run build`
Expected: all passed and the build succeeds. Every README link opens.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "docs: README, architecture, AI workflow, submission"
```

---

### Fallback task (only if the spike fails at Task 11 Step 4)

**Files:**
- Modify: `backend/app/models.py` (add `content: dict | None` as a JSON column), `backend/app/routes/documents.py`, `frontend/components/Editor.tsx`
- Remove: the `backend/app/realtime/` wiring from `main.py`, plus `test_ws.py` and `test_revocation.py`
- Test: `backend/tests/test_content.py`

**Interfaces:**
- Produces:
  - `GET /documents/{id}` also returns `content`.
  - `PUT /documents/{id}/content {content: dict, base_updated_at: str}` requires access. It returns 409 `"Document changed elsewhere"` if `base_updated_at` doesn't match, otherwise it saves, bumps `updated_at`, and returns `{updated_at}`.
  - `Editor` loads `content`, or `seed_html` when `content` is null. It saves with a ~1 s debounce. On 409 it shows a toast with a Reload action.
  - Unshare and delete need no socket handling.

- [ ] **Step 1: Write the failing tests**

```python
def test_content_roundtrip_and_conflict(client, alice, bob):
    i = welcome_id(client, alice)
    base = client.get(f"/documents/{i}", headers=bob).json()["updated_at"]
    body = {"content": {"type": "doc", "content": []}, "base_updated_at": base}
    assert client.put(f"/documents/{i}/content", json=body, headers=bob).status_code == 200
    assert client.put(f"/documents/{i}/content", json=body, headers=alice).status_code == 409

def test_content_stranger_404(client, alice, carol):
    i = welcome_id(client, alice)
    body = {"content": {}, "base_updated_at": "x"}
    assert client.put(f"/documents/{i}/content", json=body, headers=carol).status_code == 404
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `cd backend && uv run pytest tests/test_content.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement per Interfaces. Note the decision and the reason in the README.**

- [ ] **Step 4: Run all tests and make sure they pass**

Run: `cd backend && uv run pytest -v`
Expected: all passed.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: fallback to JSON autosave without live co-editing"
```
