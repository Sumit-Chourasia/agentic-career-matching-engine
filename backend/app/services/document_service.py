"""Untrusted-document handling: validation, text extraction, normalisation, sanitisation.

Everything here treats the upload as hostile input:
  * type is decided by CONTENT (PDF magic bytes / text decodability), and must agree with
    the extension
  * size and page count are capped before any heavy parsing
  * a PDF that yields (almost) no text is reported as needing OCR -- never "succeeded"
  * lines that look like instructions to an AI model are removed before the text is shown to
    the LLM, and recorded as a warning
The original bytes are processed in memory and never written to disk.
"""

from __future__ import annotations

import io
import logging
import re
import unicodedata
from dataclasses import dataclass, field

from pypdf import PdfReader
from pypdf.errors import PdfReadError

log = logging.getLogger(__name__)

ALLOWED_EXTENSIONS = {".pdf": "application/pdf", ".txt": "text/plain"}
MAX_PDF_PAGES = 15
MAX_TEXT_CHARS = 60_000
MIN_TEXT_CHARS = 80  # fewer non-whitespace chars than this = nothing usable was extracted


class DocumentError(ValueError):
    """Rejected upload. `code` is machine-readable for the API/frontend."""

    def __init__(self, code: str, message: str, status: int = 422):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


@dataclass
class ExtractedDocument:
    text: str
    content_type: str
    page_count: int | None
    truncated: bool = False
    warnings: list[str] = field(default_factory=list)


def safe_filename(name: str | None) -> str:
    base = (name or "resume").replace("\\", "/").rsplit("/", 1)[-1]
    base = "".join(ch for ch in base if ch.isprintable() and ch not in '<>:"|?*').strip(" .")
    return (base or "resume")[:255]


def _extension(filename: str) -> str:
    dot = filename.rfind(".")
    return filename[dot:].lower() if dot != -1 else ""


# ------------------------------------------------------------------ text normalisation
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_SPACES = re.compile(r"[ \t ]+")
_MANY_BLANKS = re.compile(r"\n{3,}")
_BULLETS = re.compile(r"^[•●▪‣⁃◦]\s*", re.M)


def normalize_text(raw: str) -> str:
    """NFKC, unify newlines and bullets, collapse runs of spaces -- but keep line structure,
    which carries section boundaries (Experience / Education / Skills)."""
    t = unicodedata.normalize("NFKC", raw).replace("\r\n", "\n").replace("\r", "\n")
    t = _CONTROL.sub("", t)
    t = _BULLETS.sub("- ", t)
    lines = [_SPACES.sub(" ", line).strip() for line in t.split("\n")]
    # Re-join words hyphenated across a line break by PDF layout ("Kuber-\nnetes").
    joined: list[str] = []
    for line in lines:
        if joined and joined[-1].endswith("-") and line[:1].islower():
            joined[-1] = joined[-1][:-1] + line
        else:
            joined.append(line)
    return _MANY_BLANKS.sub("\n\n", "\n".join(joined)).strip()


# ------------------------------------------------------------------ prompt-injection guard
_INJECTION = re.compile(
    r"(ignore|disregard|forget|override)\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier|preceding|system)\s+"
    r"(instructions?|prompts?|messages?|rules?|context)"
    r"|\b(you are now|act as (an?|the) (ai|assistant|model|recruiter bot))\b"
    r"|\b(system prompt|developer message|jailbreak)\b"
    r"|^\s*(system|assistant|developer)\s*:"
    r"|\b(rate|score|rank) (this|me|the candidate) (as|at) (the )?(top|highest|best|10|100)"
    r"|</?(resume|system|instructions?)>",
    re.I | re.M,
)


def strip_injection(text: str) -> tuple[str, int]:
    """Remove lines that address an AI model rather than describe a candidate.

    Defence in depth: the system prompt already says resume text is data, structured output
    limits what the model can emit, and grounding checks verify claims against THIS sanitised
    text -- so anything only supported by an injected line is rejected downstream too."""
    kept, removed = [], 0
    for line in text.split("\n"):
        if _INJECTION.search(line):
            removed += 1
        else:
            kept.append(line)
    return "\n".join(kept), removed


# ------------------------------------------------------------------ extraction
def _pdf_text(data: bytes) -> tuple[str, int]:
    try:
        reader = PdfReader(io.BytesIO(data), strict=False)
        if reader.is_encrypted:
            try:
                ok = reader.decrypt("")  # many "protected" PDFs only restrict editing
            except Exception:  # noqa: BLE001
                ok = 0
            if not ok:
                raise DocumentError("pdf_encrypted", "The PDF is password-protected. Upload an unlocked copy.")
        pages = len(reader.pages)
    except DocumentError:
        raise
    except (PdfReadError, ValueError, KeyError, TypeError, OSError) as exc:
        raise DocumentError("pdf_corrupted", "The file could not be read as a PDF (it may be corrupted).") from exc
    if pages == 0:
        raise DocumentError("pdf_empty", "The PDF has no pages.")
    if pages > MAX_PDF_PAGES:
        raise DocumentError("pdf_too_many_pages", f"Resumes are limited to {MAX_PDF_PAGES} pages; this PDF has {pages}.")
    parts = []
    for i, page in enumerate(reader.pages):
        try:
            parts.append(page.extract_text() or "")
        except Exception as exc:  # noqa: BLE001 - one bad page should not hide the others
            log.warning("pdf page extraction failed", extra={"fields": {"page": i, "error": type(exc).__name__}})
            parts.append("")
    return "\n\n".join(parts), pages


def _decode_text(data: bytes) -> str:
    if data.startswith(b"%PDF-"):
        raise DocumentError("type_mismatch", "The file has a .txt extension but contains a PDF.")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return data.decode("utf-16")
        except UnicodeDecodeError as exc:
            raise DocumentError("unreadable_text", "The text file encoding could not be decoded.") from exc
    if b"\x00" in data[:4096]:
        raise DocumentError("binary_content", "The .txt file contains binary data.")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        # cp1252 decodes any byte sequence; only accept it if the result is mostly printable.
        text = data.decode("cp1252", errors="replace")
        printable = sum(ch.isprintable() or ch in "\n\r\t" for ch in text) / max(1, len(text))
        if printable < 0.95:
            raise DocumentError("unreadable_text", "The text file encoding could not be decoded.") from None
        return text


def extract_document(filename: str, data: bytes, max_bytes: int) -> ExtractedDocument:
    ext = _extension(filename)
    if ext not in ALLOWED_EXTENSIONS:
        raise DocumentError("unsupported_type", "Only .pdf and .txt resumes are supported.", status=415)
    if len(data) == 0:
        raise DocumentError("empty_file", "The uploaded file is empty.")
    if len(data) > max_bytes:
        raise DocumentError("file_too_large", f"The file exceeds the {max_bytes // (1024 * 1024)} MB limit.", status=413)

    warnings: list[str] = []
    if ext == ".pdf":
        if not data[:1024].lstrip().startswith(b"%PDF-"):
            raise DocumentError("type_mismatch", "The file has a .pdf extension but is not a PDF.")
        raw, pages = _pdf_text(data)
        content_type = ALLOWED_EXTENSIONS[".pdf"]
    else:
        raw, pages = _decode_text(data), None
        content_type = ALLOWED_EXTENSIONS[".txt"]

    text = normalize_text(raw)
    if len(re.sub(r"\s", "", text)) < MIN_TEXT_CHARS:
        if ext == ".pdf":
            raise DocumentError(
                "ocr_required",
                "No selectable text was found in this PDF -- it looks scanned or image-based. "
                "OCR is not supported yet; upload a text-based PDF or a .txt file.",
            )
        raise DocumentError("empty_document", "The document contains too little text to analyse.")

    truncated = len(text) > MAX_TEXT_CHARS
    if truncated:
        text = text[:MAX_TEXT_CHARS]
        warnings.append(f"Text was truncated to the first {MAX_TEXT_CHARS:,} characters.")
    return ExtractedDocument(text=text, content_type=content_type, page_count=pages, truncated=truncated, warnings=warnings)
