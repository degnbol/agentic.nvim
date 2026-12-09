#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["openpyxl", "python-docx", "pymupdf==2.2"]
# ///
"""Writes the test documents of the documents package into fixtures/."""
import datetime
import zipfile
from pathlib import Path

import docx
import openpyxl
import pymupdf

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

# A paper: page 1 has a heading, a display equation and a ruled table in the
# base 14 fonts (not embedded, so the file is small); page 2 is an image of
# page 1 without a text layer, as a scanned page is.
pdf = pymupdf.open()
page = pdf.new_page()
page.insert_text((72, 90), "Rate constants", fontname="hebo", fontsize=18)
page.insert_textbox(
    pymupdf.Rect(72, 105, 523, 170),
    "The rate of the reaction depends on the temperature. We fitted the Arrhenius equation to the measured rates "
    "of each enzyme variant, and the table below lists the fitted parameters. The fit used weighted least squares "
    "over all replicates.",
    fontname="helv",
    fontsize=11,
)
page.insert_text((230, 195), "k = A exp(-Ea / R T)", fontname="tiit", fontsize=12)
page.insert_text((500, 195), "(1)", fontname="tiro", fontsize=11)
page.insert_textbox(
    pymupdf.Rect(72, 215, 523, 260),
    "Here A is the pre-exponential factor and the other symbols have their usual meaning. The table gives the values "
    "for the two variants.",
    fontname="helv",
    fontsize=11,
)
rows = [["Variant", "A (1/s)", "Ea (kJ/mol)"], ["Wild type", "1.2e9", "52.1"], ["Mutant", "3.4e8", "47.9"]]
for i, row in enumerate(rows):
    for j, cell in enumerate(row):
        rect = pymupdf.Rect(72 + 150 * j, 280 + 22 * i, 72 + 150 * (j + 1), 280 + 22 * (i + 1))
        page.draw_rect(rect, color=(0, 0, 0), width=0.5)
        page.insert_text((rect.x0 + 5, rect.y1 - 7), cell, fontname="hebo" if i == 0 else "helv", fontsize=10)
scan = page.get_pixmap(dpi=50, colorspace=pymupdf.csGRAY)
rect = page.rect
pdf.new_page(width=rect.width, height=rect.height).insert_image(rect, pixmap=scan)
pdf.set_metadata({"title": "Rate constants of two variants"})
pdf.save(out / "paper.pdf", garbage=4, deflate=True)

# A full paper: paper.pdf, then a page for each of its body sections with
# five prose paragraphs, as one copy of a paper holds a full text.
sentence = "The rate of the reaction depends on the temperature of the assay and on the variant of the enzyme. "
for title in ["Rate constants", "Arrhenius equation"]:
    page = pdf.new_page()
    page.insert_text((72, 90), title, fontname="hebo", fontsize=18)
    for i in range(5):
        top = 110 + 110 * i
        page.insert_textbox(pymupdf.Rect(72, top, 523, top + 90), (sentence * 3).strip(), fontname="helv", fontsize=11)
pdf.save(out / "full-paper.pdf", garbage=4, deflate=True)
