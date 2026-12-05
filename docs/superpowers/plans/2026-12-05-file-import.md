# File Import Implementation Plan

> **For agentic workers:** Implement task by task. Each task ends in a check; don't start the next until it passes.

**Goal:** A signed-in user picks a `.txt`, `.md`, or `.docx` file on the dashboard and lands in the editor on a new document that holds the file's content, titled after the file, owned by them, and editable like any other document.

**Base:** `main` at `88316fb` (PR #2 merged, including both review-fix commits `738423b` and `27bba83`). Branch `feat/file-import` from `origin/main` in its own worktree.

**Parallel work on the same base:**
- `feat/doc-autosave` changes only `frontend/app/docs/[id]/page.tsx`. This plan does not touch that file, so the two branches merge in either order.
- `feat/dashboard-redesign` (worktree `/Volumes/RANGEL/ajaia-dashboard-redesign`, no commits yet) will rewrite `frontend/app/page.tsx`, which Task 2 edits. Land this plan first and the redesign keeps the import button, or rebase Task 2 onto the redesign. Don't run both at once.

**Supersedes:** Task 6 and the import parts of Task 10 in `2026-12-05-collab-doc-editor.md`. That plan assumed Yjs state was the store. Merged PR #2 stores TipTap JSON in a Postgres `content` column, so the import lands in that model instead.

**Tech stack:** Everything is already installed. Backend uses `mammoth`, `markdown`, `nh3`, `python-multipart`, and `python-docx` (dev, for fixtures). Frontend uses TipTap v3 StarterKit and the shadcn `Button` and `Alert` already on the dashboard.

---

## Decisions

1. **Import creates a new document.** Attachments would need blob storage and a download path the product doesn't have yet. Importing into an existing draft collides with unsaved editor state. A new document is the clearest use and matches "New document" on the dashboard.
2. **The server converts to sanitized HTML and stores it in `seed_html`. The editor turns it into TipTap JSON.** There is no Python implementation of the ProseMirror schema, so the server can't produce valid TipTap JSON without hand-writing a converter. PR #2 already has the seed path: `seed_html` is returned by `GET /documents/{id}` and cleared by `PUT /documents/{id}/content`. The editor loads `seed_html ?? content`, and TipTap's schema parser drops anything it doesn't model. That gives two filters: `nh3` on the server and the schema in the browser.
3. **Limits.** `.txt`, `.md`, `.docx` only, 2 MB max. Other types return 415, larger files 413, empty or unreadable files 422. The dashboard and README both state this.
4. **The upload is not a JSON request.** `api()` in `frontend/lib/api.ts` only sets `Content-Type` when `json` is passed, so passing a `FormData` body lets the browser set the multipart boundary. No change to `api()`.

## PR #2 contract this plan relies on

All of these hold on `main` at `88316fb` (checked 2026-12-05).

- `Document` has `content: dict | None` (JSON) and `seed_html: str | None` (`backend/app/models.py`).
- `document_out()` returns `content or empty_doc()`, and returns `seed_html` **only while `content` is `None`** (`backend/app/routes/documents.py`). The import must therefore store `content=None`, or the seed is hidden.
- `PUT /documents/{id}/content` sets `seed_html = None`.
- `frontend/lib/api.ts` exports `Document` with `seed_html: string | null`, and `parseDocument` accepts it.
- The editor already seeds from `seed_html` (`content: doc.seed_html ?? doc.content` in `frontend/app/docs/[id]/page.tsx`). It records the parsed seed as the acked state, so an imported doc opens clean (not dirty) and stays as `seed_html` until the first edit is saved. The old "Task 2: Editor renders `seed_html`" is dropped because PR #2 landed it.
- The `alice`, `bob`, and `auth` helpers live in `backend/tests/test_documents.py`, not `conftest.py`. Task 1 moves them.

The converter code below was run against the installed `mammoth`, `markdown`, `nh3`, and `python-docx` versions with the Task 1 expectations. All passed.

---

## Task 1: Backend import endpoint

**Files:**
- Create: `backend/app/importers.py`
- Modify: `backend/app/routes/documents.py`
- Test: `backend/tests/test_import.py`

**Interfaces:**

```python
# backend/app/importers.py
import html
import re
from collections.abc import Callable
from io import BytesIO
from pathlib import PurePath

import mammoth
import markdown
import nh3

MAX_IMPORT_BYTES = 2 * 1024 * 1024
# Everything here renders in StarterKit (link is disabled in the editor, so no <a>).
ALLOWED_TAGS = {
    "p", "br", "h1", "h2", "h3", "strong", "b", "em", "i", "u", "s",
    "ul", "ol", "li", "blockquote", "code", "pre", "hr",
}


class UnsupportedFileType(Exception): ...
class UnreadableFile(Exception): ...


def _text(data: bytes) -> str:
    try:
        return data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    except UnicodeDecodeError as error:
        raise UnreadableFile("The file isn't UTF-8 text.") from error


def _txt(data: bytes) -> str:
    paragraphs = [p.strip("\n") for p in re.split(r"\n\s*\n", _text(data)) if p.strip()]
    return "".join(f"<p>{html.escape(p).replace(chr(10), '<br>')}</p>" for p in paragraphs)


def _md(data: bytes) -> str:
    return markdown.markdown(_text(data))


def _docx(data: bytes) -> str:
    try:
        # mammoth drops underline unless mapped; strikethrough already maps to <s>.
        return mammoth.convert_to_html(BytesIO(data), style_map="u => u").value
    except Exception as error:
        raise UnreadableFile("The .docx file couldn't be read.") from error


CONVERTERS: dict[str, Callable[[bytes], str]] = {".txt": _txt, ".md": _md, ".docx": _docx}


def file_to_html(filename: str, data: bytes) -> str:
    convert = CONVERTERS.get(PurePath(filename).suffix.lower())
    if convert is None:
        raise UnsupportedFileType
    if not data:
        raise UnreadableFile("The file is empty.")
    clean = nh3.clean(convert(data), tags=ALLOWED_TAGS)
    if not nh3.clean(clean, tags=set()).strip():
        raise UnreadableFile("The file has no readable text.")
    return clean
```

`nh3` keeps the text of disallowed tags (`h4`, `a`, `img`), drops the content of `script` and `style`, and strips NUL bytes, so the Postgres write needs no separate NUL guard.

Route, added to `routes/documents.py`. It is a plain `def` so the file read and the `mammoth` conversion run in FastAPI's threadpool, like the other sync routes:

```python
@router.post("/import", status_code=201)
def import_document(file: UploadFile, user: CurrentUser, session: DbSession) -> DocumentOut:
    # ponytail: python-multipart spools the whole body before this runs, so the cap protects the
    # converters and the database, not bandwidth. Add a Content-Length guard if abuse shows up.
    data = file.file.read(MAX_IMPORT_BYTES + 1)
    if len(data) > MAX_IMPORT_BYTES:
        raise HTTPException(413, "Files must be 2 MB or smaller.")
    filename = (file.filename or "").replace("\x00", "")
    try:
        seed_html = file_to_html(filename, data)
    except UnsupportedFileType:
        raise HTTPException(415, "Only .txt, .md, and .docx files can be imported.")
    except UnreadableFile as error:
        raise HTTPException(422, str(error))
    title = PurePath(filename).stem.strip()[:200] or "Imported document"
    document = Document(owner_id=user.id, title=title, content=None, seed_html=seed_html)
    session.add(document)
    session.commit()
    session.refresh(document)
    return document_out(document)
```

- [ ] **Step 1: Write the failing tests.** Build the `.docx` fixture in the test with `python-docx`: one heading "Hello" and one paragraph "World" ending in an underlined run "Underlined". Move `auth` and the `alice`/`bob` fixtures from `test_documents.py` to `conftest.py` so both files share them.

```python
def upload(client, h, name, data):
    return client.post("/documents/import", files={"file": (name, data)}, headers=h)

def seed(client, h, r):
    return client.get(f"/documents/{r.json()['id']}", headers=h).json()["seed_html"]

def test_txt(client, alice):
    r = upload(client, alice, "notes.txt", b"a <b>\nline2\n\npara2")
    assert r.status_code == 201 and r.json()["title"] == "notes"
    assert seed(client, alice, r) == "<p>a &lt;b&gt;<br>line2</p><p>para2</p>"

def test_txt_crlf(client, alice):
    assert seed(client, alice, upload(client, alice, "win.txt", b"one\r\ntwo\r\n\r\nthree")) == \
        "<p>one<br>two</p><p>three</p>"

def test_md_uppercase_ext(client, alice):
    html = seed(client, alice, upload(client, alice, "Notes.MD", b"# Title\n\n- one\n- two"))
    assert "<h1>Title</h1>" in html and "<li>one</li>" in html

def test_docx(client, alice, docx_bytes):
    html = seed(client, alice, upload(client, alice, "report.docx", docx_bytes))
    assert "<h1>Hello</h1>" in html and "World" in html and "<u>Underlined</u>" in html

def test_script_stripped(client, alice):
    html = seed(client, alice, upload(client, alice, "x.md", b"hi <script>alert(1)</script> <img src=x onerror=alert(1)>"))
    assert "script" not in html and "alert" not in html and "onerror" not in html

def test_import_owned_by_uploader(client, alice, bob):
    r = upload(client, bob, "mine.md", b"# Mine")
    assert client.get(f"/documents/{r.json()['id']}", headers=bob).status_code == 200
    assert client.get(f"/documents/{r.json()['id']}", headers=alice).status_code == 404

def test_first_save_clears_seed(client, alice):
    r = upload(client, alice, "a.md", b"# A")
    doc_id = r.json()["id"]
    body = {"content": {"type": "doc", "content": [{"type": "paragraph"}]}}
    assert client.put(f"/documents/{doc_id}/content", json=body, headers=alice).json()["seed_html"] is None

@pytest.mark.parametrize("name,data,code", [
    ("a.pdf", b"%PDF", 415),
    ("noext", b"hello", 415),
    ("big.txt", b"x" * (2 * 1024 * 1024 + 1), 413),
    ("empty.txt", b"", 422),
    ("latin1.txt", "café".encode("latin-1"), 422),
    ("blank.md", b"   \n\n", 422),
    ("broken.docx", b"not a zip", 422),
])
def test_rejections(client, alice, name, data, code):
    assert upload(client, alice, name, data).status_code == code

def test_import_requires_auth(client):
    assert client.post("/documents/import", files={"file": ("a.txt", b"x")}).status_code == 401
```

- [ ] **Step 2: Run them and see them fail.** `cd backend && uv run pytest tests/test_import.py -v`. Expected: FAIL (404 or import error).
- [ ] **Step 3: Implement `importers.py` and the route per Interfaces.**
- [ ] **Step 4: Run the whole suite.** `cd backend && uv run pytest -v`. Expected: all pass, including PR #2's `test_documents.py`.
- [ ] **Step 5: Commit.** `feat(backend): import .txt, .md, and .docx files as new documents`

## Task 2: Dashboard import button

**Files:** Modify `frontend/lib/api.ts` and `frontend/app/page.tsx`.

**Interfaces:**

```ts
// frontend/lib/api.ts
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

export async function importDocument(file: File): Promise<Document> {
  const body = new FormData();
  body.append("file", file);
  return parseDocument(await api("/documents/import", { method: "POST", body }));
}
```

In `Documents()` on the dashboard:

- Rename `createError` to `actionError` so create and import share the existing `Alert`.
- Add an outline `Button` "Import file" beside "New document". It clicks a hidden `<input ref={fileInput} type="file" accept=".txt,.md,.docx">`. While uploading it reads "Importing…" and both buttons are disabled.
- Under the heading row, show `text-sm text-muted-foreground` helper text: "Import .txt, .md, or .docx files up to 2 MB."
- `onChange`: take `input.files?.[0]`, then reset `input.value = ""` right away so picking the same file again fires. Over `MAX_IMPORT_BYTES`, set `actionError` to "Files must be 2 MB or smaller." and stop. Otherwise call `importDocument`, then `router.push(`/docs/${doc.id}`)`. On failure, show `error.message`. `api()` already turns the server's `detail` into the message, so 413, 415, and 422 each explain themselves.

- [ ] **Step 1: Implement per Interfaces.**
- [ ] **Step 2: Typecheck and lint.** `cd frontend && bun run lint && bunx tsc --noEmit`. Expected: clean.
- [ ] **Step 3: Commit.** `feat(frontend): import a file from the dashboard`

## Task 3: README

**Files:** Modify `README.md` (create it with a short run-locally section if it still doesn't exist).

- Add a "File import" section. Supported types are `.txt`, `.md`, and `.docx`, up to 2 MB. Each import becomes a new document owned by the uploader, titled after the file name. What carries over: headings 1 to 3, bold, italic, underline, strikethrough, lists, block quotes, code, and horizontal rules. What is dropped: images, links, tables, and other formatting. Text inside them is kept where possible.

- [ ] **Step 1: Write the section.**
- [ ] **Step 2: Commit.** `docs: document supported import file types`

## Task 4: End-to-end proof

Run against the real stack (Postgres, `uvicorn app.main:create_app --factory`, `bun run dev`), driven through a browser, not just tests.

- [ ] **Step 1: Generate fixtures with a script, not by hand.** In the scratchpad, write `make_fixtures.py` that uses `python-docx` to produce `sample.docx` (heading, bold run, underlined run, bullet list) plus `sample.md`, `windows.txt` (CRLF), `photo.pdf`, and a 3 MB `big.txt`. Rerunning it reproduces the set.
- [ ] **Step 2: Import each fixture from the dashboard as Alice.**
  - `.docx`, `.md`, `.txt` each open in the editor with the right title and visible formatting. Toolbar state matches (cursor in the heading shows H1 active).
  - `photo.pdf`, picked through "All files", shows the 415 message. `big.txt` shows the 2 MB message without a network request.
  - Importing the same file twice in a row creates two documents.
- [ ] **Step 3: Persistence.** Edit an imported doc, save, reload. The edit survives and `seed_html` is `null`.
- [ ] **Step 4: Isolation.** Bob's dashboard does not list Alice's imports, and `/docs/{id}` for one of them shows not found for Bob.
- [ ] **Step 5: Open the PR** against `main`, with screenshots of the import button and an imported `.docx`.

---

## Edge cases and where they are covered

1. **Odd file names.** `Notes.MD` is accepted. No extension gets 415. A NUL in the name is stripped before it reaches the title. Task 1 tests.
2. **Encodings.** UTF-8 with or without BOM works. Latin-1 gets 422 with a clear message. CRLF and lone-CR files still split into paragraphs. Task 1 tests.
3. **Hostile content.** Scripts, event handlers, and images are stripped by `nh3`, and anything that survives must still parse in StarterKit's schema. Task 1 `test_script_stripped`.
4. **Seed never saved.** If the owner opens an imported doc and leaves without editing, `seed_html` stays and renders again next time. A collaborator opening it first sees the same content. Nothing is lost. Autosave (`feat/doc-autosave`) doesn't change this, because it only fires when the body is dirty.
5. **Large uploads.** The 2 MB cap is checked in the browser (no request) and on the server (413). The server still receives the full body first. See the `ponytail:` note in the route.
