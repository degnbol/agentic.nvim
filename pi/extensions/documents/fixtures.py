#!/usr/bin/env -S uv run --script
# /// script
# dependencies = ["openpyxl", "python-docx"]
# ///
"""Writes the test documents of the documents package into fixtures/."""
import datetime
import zipfile
from pathlib import Path

import docx
import openpyxl

out = Path(__file__).parent / "fixtures"
out.mkdir(exist_ok=True)

book = openpyxl.Workbook()
sheet = book.active
sheet.title = "Data"
sheet.append(["Name", "Value", "Date"])
sheet.append(["a|b", 2.0, datetime.date(2021, 3, 4)])
sheet.append(["two\nlines", 2.5, None])
book.create_sheet("Empty")
book.save(out / "sheets.xlsx")

document = docx.Document()
document.add_heading("Report title", level=1)
document.add_paragraph("Body text.")
document.save(out / "report.docx")

with zipfile.ZipFile(out / "archive.zip", "w") as archive:
    archive.writestr("data/a.csv", "x,y\n1,2\n")
    archive.writestr("readme.txt", "hello\n" * 100)
