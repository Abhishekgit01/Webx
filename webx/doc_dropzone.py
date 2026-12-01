"""Universal File & Paper-to-Web Dropzone Ingestion (PDF, DOCX, PPTX, XLSX, CSV, TXT, JPG/PNG)."""

from __future__ import annotations

import base64
import csv
import io
import json
import re
from typing import Any, Callable
import xml.etree.ElementTree as ET
import zipfile

import httpx

DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434"
DEFAULT_OLLAMA_MODEL = "gemma3:4b"

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PHONE_RE = re.compile(r"(?:\+91[\s-]?)?[6-9]\d{9}\b|\+\d{1,3}[\s-]?\d{6,12}\b")
_AMOUNT_RE = re.compile(r"(?:₹|Rs\.?|INR|\$|€)\s*[\d,]+(?:\.\d{1,2})?", re.I)
_ID_RE = re.compile(r"\b(?:ORD|INV|ID|PAN|GST|REG|ROLL)[-_#:\s]?([A-Z0-9]{4,18})\b", re.I)
_NAME_RE = re.compile(r"(?:^|\n)\s*(?:Name|Full\s+Name|Applicant|Customer)\s*[:\-]\s*([A-Za-z][A-Za-z\s.]{1,50})", re.I)
_ADDR_RE = re.compile(r"(?:^|\n)\s*(?:Address|Location|City)\s*[:\-]\s*([^\n]{4,120})", re.I)
_LABELED_ROLE_RE = re.compile(r"(?:^|\n)\s*(?:Title|Role|Position|Professional\s+Title)\s*[:\-]\s*([^\n]{2,100})", re.I)
_LABELED_ORG_RE = re.compile(r"(?:^|\n)\s*(?:Company|Employer|Organization|Organisation)\s*[:\-]\s*([^\n]{2,120})", re.I)

_RESUME_SECTIONS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("bio_notes", re.compile(r"^(?:professional\s+)?(?:summary|profile|objective|about(?:\s+me)?)\b", re.I)),
    ("experience", re.compile(r"^(?:(?:work|professional|employment)\s+)?experience\b|^employment\s+history\b", re.I)),
    ("education", re.compile(r"^(?:education|academic\s+background|qualifications?)\b", re.I)),
    ("skills", re.compile(r"^(?:(?:technical|core|key)\s+)?skills\b|^technologies\b|^competencies\b", re.I)),
    ("certifications", re.compile(r"^(?:certifications?|licenses?|credentials?)\b", re.I)),
    ("projects", re.compile(r"^(?:selected\s+)?projects?\b|^portfolio\s+projects?\b", re.I)),
    ("highlights", re.compile(r"^(?:key\s+)?(?:achievements?|highlights?|accomplishments?|awards?)\b", re.I)),
)


def _resume_section_values(text: str) -> dict[str, str]:
    lines = [line.strip() for line in str(text or "").splitlines()]
    found: dict[str, str] = {}
    for index, line in enumerate(lines):
        heading = re.sub(r"^[\W_]+|[\W_]+$", "", line).strip()
        match = next((field for field, pattern in _RESUME_SECTIONS if pattern.match(heading)), None)
        if not match:
            continue
        body: list[str] = []
        for candidate in lines[index + 1 :]:
            candidate_heading = re.sub(r"^[\W_]+|[\W_]+$", "", candidate).strip()
            if any(pattern.match(candidate_heading) for _, pattern in _RESUME_SECTIONS):
                break
            if candidate:
                body.append(candidate)
        value = re.sub(r"\s+", " ", " ".join(body)).strip()
        if value:
            limit = 1600 if match == "experience" else 1000 if match in ("education", "projects", "certifications") else 700
            found.setdefault(match, value[:limit])
    return found


def _resume_name(text: str) -> str:
    if match := _NAME_RE.search(text):
        return match.group(1).strip()
    ignored = {
        "resume", "curriculum vitae", "professional summary", "work experience",
        "professional experience", "education", "skills", "projects", "contact",
    }
    for raw_line in str(text or "").splitlines()[:12]:
        line = re.sub(r"\s+", " ", raw_line).strip(" \t|,;:-")
        if not line or line.lower() in ignored or len(line) > 64:
            continue
        if _EMAIL_RE.search(line) or _PHONE_RE.search(line) or re.search(r"https?://|www\.", line, re.I):
            continue
        words = line.split()
        if 2 <= len(words) <= 5 and re.fullmatch(r"[A-Za-zÀ-ÖØ-öø-ÿ.'’-]+(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ.'’-]+){1,4}", line):
            return line
    return ""


def extract_form_fields_from_text(text: str) -> dict[str, str]:
    """Deterministically extract structured form fields from ingested text."""
    s = str(text or "")
    fields: dict[str, str] = {}
    if name := _resume_name(s):
        fields["name"] = name
    if m := _EMAIL_RE.search(s):
        fields["email"] = m.group(0).strip()
    if m := _PHONE_RE.search(s):
        fields["phone"] = m.group(0).strip()
    if m := _ADDR_RE.search(s):
        fields["address"] = m.group(1).strip()
    if m := _LABELED_ROLE_RE.search(s):
        fields["role"] = m.group(1).strip()
    if m := _LABELED_ORG_RE.search(s):
        fields["organization"] = m.group(1).strip()
    urls = re.findall(r"(?:https?://|www\.)[^\s<>\])},;]+", s, re.I)
    for raw_url in urls:
        url = raw_url.rstrip(".,)")
        normalized = url if url.lower().startswith(("http://", "https://")) else f"https://{url}"
        lowered = normalized.lower()
        if "linkedin.com/" in lowered and "linkedin" not in fields:
            fields["linkedin"] = normalized
        elif "github.com/" in lowered and "github" not in fields:
            fields["github"] = normalized
        elif "linkedin.com" not in lowered and "github.com" not in lowered and "website" not in fields:
            fields["website"] = normalized
    fields.update(_resume_section_values(s))
    if m := _ID_RE.search(s):
        fields["id_number"] = m.group(0).strip()
    if m := _AMOUNT_RE.search(s):
        fields["amount"] = m.group(0).strip()
    fields["notes"] = re.sub(r"\s+", " ", s).strip()[:280]
    return fields


def _extract_docx_bytes(raw: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        if "word/document.xml" not in zf.namelist():
            return ""
        root = ET.fromstring(zf.read("word/document.xml"))
        parts = [el.text for el in root.iter() if el.tag.endswith("}t") and el.text]
        return "\n".join(parts)


def _extract_pptx_bytes(raw: bytes) -> str:
    out: list[str] = []
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        slides = sorted(n for n in zf.namelist() if n.startswith("ppt/slides/slide") and n.endswith(".xml"))
        for name in slides[:20]:
            root = ET.fromstring(zf.read(name))
            texts = [el.text for el in root.iter() if el.tag.endswith("}t") and el.text]
            if texts:
                out.append(" ".join(texts))
    return "\n".join(out)


def _extract_xlsx_bytes(raw: bytes) -> str:
    out: list[str] = []
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            sroot = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            shared = ["".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")) for si in sroot.iter() if si.tag.endswith("}si")]
        sheets = sorted(n for n in zf.namelist() if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"))
        for sname in sheets[:5]:
            root = ET.fromstring(zf.read(sname))
            row_vals: list[str] = []
            for c in root.iter():
                if c.tag.endswith("}c"):
                    t_attr = c.attrib.get("t", "")
                    v_el = next((ch for ch in c if ch.tag.endswith("}v")), None)
                    if v_el is not None and v_el.text is not None:
                        if t_attr == "s" and v_el.text.isdigit() and int(v_el.text) < len(shared):
                            row_vals.append(shared[int(v_el.text)])
                        else:
                            row_vals.append(v_el.text)
            if row_vals:
                out.append(" | ".join(row_vals[:40]))
    return "\n".join(out)


def _extract_pdf_bytes(raw: bytes) -> str:
    try:
        from pypdf import PdfReader  # type: ignore

        reader = PdfReader(io.BytesIO(raw))
        return "\n".join((p.extract_text() or "") for p in reader.pages[:15]).strip()
    except Exception:
        # Lightweight fallback for uncompressed PDF text streams
        decoded = raw.decode("latin-1", errors="ignore")
        parens = re.findall(r"\(([^()]{3,120})\)", decoded)
        return " ".join(parens[:80]).strip()


def _try_markitdown(raw: bytes, ext: str) -> str:
    try:
        from markitdown import MarkItDown  # type: ignore

        md = MarkItDown()
        res = md.convert_stream(io.BytesIO(raw), file_extension=ext)
        return str(getattr(res, "text_content", "") or "").strip()
    except Exception:
        return ""


class DocDropzoneEngine:
    """Ingests PDF/DOCX/PPTX/XLSX/CSV/TXT and JPG/PNG photos locally."""

    def __init__(
        self,
        *,
        model: str = DEFAULT_OLLAMA_MODEL,
        base_url: str = DEFAULT_OLLAMA_BASE_URL,
        chat_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> None:
        self.model = model
        self.base_url = base_url.rstrip("/")
        self._chat_fn = chat_fn

    def ingest(self, *, filename: str, content_b64: str, mime_type: str = "", timeout: float = 18.0) -> dict[str, Any]:
        fname = str(filename or "upload.txt").strip()
        ext = ("." + fname.rsplit(".", 1)[-1].lower()) if "." in fname else ".txt"
        b64_clean = content_b64.split(",", 1)[1] if "," in str(content_b64 or "") else str(content_b64 or "")
        try:
            raw = base64.b64decode(b64_clean)
        except Exception:
            return {"ok": False, "error": "Invalid base64 file payload"}

        is_image = ext in (".jpg", ".jpeg", ".png", ".webp") or str(mime_type).startswith("image/")
        if is_image:
            fields: dict[str, str] = {"notes": f"Uploaded image: {fname}"}
            text = ""
            prompt = (
                "Extract visible resume profile details or receipt fields from this photo as JSON. "
                "Use only fields that are clearly present: name, email, phone, address, role, organization, "
                "linkedin, github, website, education, experience, skills, certifications, projects, "
                "highlights, summary, id_number, amount, notes. Values must be strings."
            )
            req = {
                "model": self.model,
                "stream": False,
                "keep_alive": "10m",
                "format": "json",
                "messages": [{"role": "user", "content": prompt, "images": [b64_clean]}],
                "options": {"num_predict": 240, "temperature": 0.1},
            }
            try:
                data = self._chat_fn(req) if self._chat_fn is not None else httpx.post(f"{self.base_url}/api/chat", json=req, timeout=timeout).json()
                raw_txt = str(((data or {}).get("message") or {}).get("content") or "")
                parsed = json.loads(re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_txt.strip(), flags=re.I))
                if isinstance(parsed, dict):
                    for k in ("name", "email", "phone", "address", "role", "organization", "linkedin", "github", "website", "education", "experience", "skills", "certifications", "projects", "highlights", "summary", "id_number", "amount", "notes"):
                        if parsed.get(k):
                            target_key = "bio_notes" if k == "summary" else k
                            fields[target_key] = str(parsed[k]).strip()
                    text = fields.get("notes") or ", ".join(f"{k}: {v}" for k, v in fields.items() if v)
            except Exception:
                pass
            return {
                "ok": True,
                "filename": fname,
                "file_kind": "image",
                "text": text or fields["notes"],
                "fields": fields,
                "local": True,
            }

        text = _try_markitdown(raw, ext)
        if not text:
            if ext == ".docx":
                text = _extract_docx_bytes(raw)
            elif ext == ".pptx":
                text = _extract_pptx_bytes(raw)
            elif ext == ".xlsx":
                text = _extract_xlsx_bytes(raw)
            elif ext == ".pdf":
                text = _extract_pdf_bytes(raw)
            elif ext == ".csv":
                rows = list(csv.reader(io.StringIO(raw.decode("utf-8", errors="replace"))))
                text = "\n".join(" | ".join(r) for r in rows[:50])
            else:
                text = raw.decode("utf-8", errors="replace")

        text = text.strip()
        fields = extract_form_fields_from_text(text)
        return {
            "ok": True,
            "filename": fname,
            "file_kind": ext.lstrip(".") or "txt",
            "text": text[:6000],
            "fields": fields,
            "local": True,
        }
