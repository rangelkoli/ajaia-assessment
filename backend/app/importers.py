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
