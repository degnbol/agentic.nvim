#!/usr/bin/env -S uv run --script
# /// script
# dependencies = ["python-calamine"]
# ///
"""Converts a file on stdin to markdown tables on stdout.

Modes (the first argument):
- `sheets`: a spreadsheet (xlsx, xlsm, xlsb, xls, ods). One section per
  sheet, `## <name> (<rows> rows, <columns> columns)`, then a GFM table whose
  header is the first row. An empty sheet gives `(empty sheet)`.
- `zip`: a zip archive. A GFM table of its entries and their uncompressed
  sizes in bytes. Nothing is extracted.

A file that cannot be read exits non-zero with a traceback.
"""
import datetime
import io
import sys
import zipfile
from collections.abc import Sequence
from typing import Literal

from python_calamine import CalamineWorkbook


def cell_text(value: object) -> str:
    """Returns a cell value as GFM table cell text.

    Booleans become TRUE and FALSE, integral floats integers, dates and times
    ISO 8601; `|` is escaped and line breaks become spaces.

    Args:
        value: A cell value as python-calamine gives it.
    """
    if isinstance(value, bool):
        value = "TRUE" if value else "FALSE"
    elif isinstance(value, float) and value.is_integer():
        value = int(value)
    elif isinstance(value, (datetime.date, datetime.time)):
        value = value.isoformat()
    elif isinstance(value, datetime.timedelta):
        value = str(value)
    return " ".join(str(value).split()).replace("|", "\\|")


def table(rows: Sequence[Sequence[object]]) -> str:
    """Returns rows as a GFM table; the first row is the header.

    Args:
        rows: The rows, of equal length, at least one.
    """
    lines = ["| " + " | ".join(cell_text(cell) for cell in row) + " |" for row in rows]
    return "\n".join([lines[0], "|" + " --- |" * len(rows[0]), *lines[1:]])


def sheets_markdown(data: bytes) -> str:
    """Returns every sheet of a spreadsheet as a markdown section (see the module docstring).

    Args:
        data: The spreadsheet file contents.
    """
    workbook = CalamineWorkbook.from_filelike(io.BytesIO(data))
    sections = []
    for name in workbook.sheet_names:
        rows = workbook.get_sheet_by_name(name).to_python()
        n_columns = max((len(row) for row in rows), default=0)
        heading = f"## {name} ({len(rows)} rows, {n_columns} columns)"
        sections.append(f"{heading}\n\n{table(rows) if n_columns else '(empty sheet)'}")
    return "\n\n".join(sections)


def zip_markdown(data: bytes) -> str:
    """Returns the entries of a zip archive as a markdown table: name and uncompressed size in bytes.

    Args:
        data: The zip file contents.
    """
    entries = zipfile.ZipFile(io.BytesIO(data)).infolist()
    heading = f"## {len(entries)} entries, {sum(entry.file_size for entry in entries)} bytes uncompressed"
    return f"{heading}\n\n{table([['Name', 'Size (bytes)'], *([entry.filename, entry.file_size] for entry in entries)])}"


def main(mode: Literal["sheets", "zip"]) -> None:
    """Converts stdin to markdown on stdout (see the module docstring).

    Args:
        mode: `sheets` for a spreadsheet, `zip` for a zip archive.
    """
    data = sys.stdin.buffer.read()
    sys.stdout.write((sheets_markdown if mode == "sheets" else zip_markdown)(data) + "\n")


if __name__ == "__main__":
    if sys.argv[1:] not in (["sheets"], ["zip"]):
        sys.exit("usage: tables.py sheets|zip < file")
    main(sys.argv[1])
