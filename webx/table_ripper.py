"""Table Ripper: structured HTML table extraction and zero-auth TSV/Markdown conversion."""

from __future__ import annotations

import re
from typing import Any

from selectolax.lexbor import LexborHTMLParser, LexborNode

_NUMERIC_CLEAN_RE = re.compile(r"^[^\d+-]*([+-]?\d[\d,]*(?:\.\d+)?)[^\d]*$")


def _clean_cell(text: str) -> str:
    cleaned = re.sub(r"[\r\n\t]+", " ", str(text or "")).strip()
    return re.sub(r"\s+", " ", cleaned)


def _parse_numeric(val: str) -> float | None:
    if not val:
        return None
    m = _NUMERIC_CLEAN_RE.match(val.strip())
    if not m:
        return None
    raw = m.group(1).replace(",", "")
    try:
        return float(raw)
    except ValueError:
        return None


def extract_tables(
    html: str,
    *,
    min_rows: int = 3,
    min_cols: int = 2,
) -> list[dict[str, Any]]:
    """Extract structured <table> elements with >= min_rows rows and >= min_cols columns."""
    if not html:
        return []

    parser = LexborHTMLParser(html)
    tables: list[dict[str, Any]] = []

    for idx, table_node in enumerate(parser.css("table")):
        caption_node = table_node.css_first("caption")
        caption = _clean_cell(caption_node.text()) if caption_node else ""

        # Extract headers from thead th or first tr th/td
        headers: list[str] = []
        header_nodes = table_node.css("thead th, thead td")
        if not header_nodes:
            # Fall back to first tr containing th
            for tr in table_node.css("tr"):
                ths = tr.css("th")
                if ths:
                    header_nodes = ths
                    break
            if not header_nodes:
                # Fall back to first tr's cells
                first_tr = table_node.css_first("tr")
                if first_tr:
                    header_nodes = first_tr.css("th, td")

        headers = [_clean_cell(h.text()) for h in header_nodes]

        # Extract body rows
        body_rows_nodes = table_node.css("tbody tr")
        if not body_rows_nodes:
            all_trs = table_node.css("tr")
            # If headers were taken from first tr, slice from second tr
            if all_trs and header_nodes:
                first_tr = all_trs[0]
                if any(h in first_tr.css("th, td") for h in header_nodes):
                    body_rows_nodes = all_trs[1:]
                else:
                    body_rows_nodes = all_trs
            else:
                body_rows_nodes = all_trs

        rows: list[list[str]] = []
        for tr in body_rows_nodes:
            cells = [_clean_cell(td.text()) for td in tr.css("td, th")]
            if cells and any(c for c in cells):
                rows.append(cells)

        # Ensure consistent column count
        max_cols = max([len(headers)] + [len(r) for r in rows], default=0)
        if max_cols < min_cols or len(rows) < min_rows:
            continue

        # Pad headers if needed
        while len(headers) < max_cols:
            headers.append(f"Column {len(headers) + 1}")

        # Pad rows if needed
        normalized_rows: list[list[str]] = []
        for r in rows:
            padded = list(r)
            while len(padded) < max_cols:
                padded.append("")
            normalized_rows.append(padded[:max_cols])

        # Identify numeric columns and their minimum value
        numeric_cols: list[int] = []
        min_cells: list[dict[str, Any]] = []

        for c_idx in range(max_cols):
            col_vals = [r[c_idx] for r in normalized_rows]
            parsed_nums = [_parse_numeric(v) for v in col_vals]
            valid_nums = [n for n in parsed_nums if n is not None]

            # If at least 60% of non-empty cells in the column are numeric
            non_empty_count = sum(1 for v in col_vals if v)
            if non_empty_count >= 2 and len(valid_nums) >= (0.6 * non_empty_count):
                numeric_cols.append(c_idx)
                min_val = min(valid_nums)
                # Find indices of min values
                for r_idx, num in enumerate(parsed_nums):
                    if num == min_val:
                        min_cells.append({"row": r_idx, "col": c_idx, "value": normalized_rows[r_idx][c_idx], "num": min_val})

        table_id = table_node.attributes.get("id") or f"table-{idx + 1}"
        tables.append(
            {
                "id": table_id,
                "caption": caption,
                "headers": headers,
                "rows": normalized_rows,
                "row_count": len(normalized_rows),
                "col_count": max_cols,
                "numeric_cols": numeric_cols,
                "min_cells": min_cells,
            }
        )

    return tables


def table_to_tsv(headers: list[str], rows: list[list[str]]) -> str:
    """Format headers and rows into clean tab-separated values (TSV) for Google Sheets."""
    lines: list[str] = []
    if headers:
        lines.append("\t".join(str(h).replace("\t", " ") for h in headers))
    for row in rows:
        lines.append("\t".join(str(cell).replace("\t", " ") for cell in row))
    return "\n".join(lines)


def table_to_markdown(headers: list[str], rows: list[list[str]]) -> str:
    """Format headers and rows into a standard GitHub-flavored Markdown table."""
    if not headers and not rows:
        return ""

    cols = max(len(headers), max((len(r) for r in rows), default=0))
    norm_headers = list(headers)
    while len(norm_headers) < cols:
        norm_headers.append(f"Col {len(norm_headers) + 1}")

    # Determine column widths
    widths = [max(3, len(str(h))) for h in norm_headers]
    for r in rows:
        for idx in range(cols):
            val = str(r[idx]) if idx < len(r) else ""
            widths[idx] = max(widths[idx], len(val))

    header_line = "| " + " | ".join(norm_headers[i].ljust(widths[i]) for i in range(cols)) + " |"
    separator_line = "| " + " | ".join("-" * widths[i] for i in range(cols)) + " |"

    body_lines = []
    for r in rows:
        cells = [str(r[i]) if i < len(r) else "" for i in range(cols)]
        line = "| " + " | ".join(cells[i].ljust(widths[i]) for i in range(cols)) + " |"
        body_lines.append(line)

    return "\n".join([header_line, separator_line] + body_lines)
