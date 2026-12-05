from io import BytesIO

import docx
import pytest


@pytest.fixture
def docx_bytes():
    document = docx.Document()
    document.add_heading("Hello", level=1)
    paragraph = document.add_paragraph("World ")
    paragraph.add_run("Underlined").underline = True
    buffer = BytesIO()
    document.save(buffer)
    return buffer.getvalue()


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
    html = seed(client, alice, upload(
        client, alice, "x.md", b"hi <script>alert(1)</script> <img src=x onerror=alert(1)>"
    ))
    assert "script" not in html and "alert" not in html and "onerror" not in html


def test_import_owned_by_uploader(client, alice, bob):
    r = upload(client, bob, "mine.md", b"# Mine")
    assert client.get(f"/documents/{r.json()['id']}", headers=bob).status_code == 200
    assert client.get(f"/documents/{r.json()['id']}", headers=alice).status_code == 404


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


def convert(client, h, name, data):
    return client.post("/documents/convert", files={"file": (name, data)}, headers=h)


def test_convert_md_creates_nothing(client, alice):
    before = client.get("/documents", headers=alice).json()
    r = convert(client, alice, "x.md", b"# Title\n\n- one")
    assert r.status_code == 200
    assert "<h1>Title</h1>" in r.json()["html"] and "<li>one</li>" in r.json()["html"]
    assert client.get("/documents", headers=alice).json() == before


@pytest.mark.parametrize("name,data,code", [
    ("a.pdf", b"%PDF", 415),
    ("big.txt", b"x" * (2 * 1024 * 1024 + 1), 413),
    ("empty.txt", b"", 422),
])
def test_convert_rejections(client, alice, name, data, code):
    assert convert(client, alice, name, data).status_code == code


def test_convert_requires_auth(client):
    assert client.post("/documents/convert", files={"file": ("a.txt", b"x")}).status_code == 401
