#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["pymupdf4llm==2.2"]
# ///
"""Converts a PDF on stdin to markdown with pymupdf4llm.

Writes the images to `images/` in the current directory and prints JSON on
stdout: `title`, from the PDF metadata, empty when it has none; `markdown`,
each page after a line `<!-- page N -->` (N, the 1-based page number);
`imagePages`, the pages given as page images.

Running heads and footers are dropped. Each box that the layout model
classes as a formula or picture becomes a PNG, `images/page-<page>-<box>.png`
(page and box numbers zero-padded to 4 and 2 digits), linked in the
markdown; the text read from it follows in a blockquote that names the box
class and says that its symbols can be wrong. Nothing is OCR'd: a page
without a text layer that holds an image (a scanned page) becomes a PNG
at 150 dpi, `images/page-<page>.png`, linked after its page marker.

A file that cannot be read exits non-zero with a traceback.
"""
import json
import os
import re
import sys
from typing import Any

import pymupdf
import pymupdf4llm

DPI = 150
IMAGES = "images"
PICTURE_TEXT = re.compile(r"<!-- Start of picture text -->\n(.*?)<!-- End of picture text -->\n", re.DOTALL)
BOX_NAMES = {"formula": "equation", "picture": "figure"}


def labelled_picture_text(markdown: str, box_class: str) -> str:
    """Returns the markdown of a formula or picture box with its text as a labelled blockquote.

    Args:
        markdown: The markdown of the box: its image link, if any, then the
            text that pymupdf4llm read from it between HTML comments, one
            line per `<br>`.
        box_class: `formula` or `picture`.
    """
    name = BOX_NAMES[box_class]
    source = f"the {name} image above" if "![](" in markdown else f"an {name} region"

    def blockquote(match: re.Match[str]) -> str:
        lines = [line for line in match[1].split("<br>") if line.strip()]
        return "\n".join([f"> Text read from {source}; symbols can be wrong:", *(f"> {line}" for line in lines)]) + "\n"

    return PICTURE_TEXT.sub(blockquote, markdown)


def page_markdown(chunk: dict[str, Any]) -> str:
    """Returns the markdown of a page chunk of pymupdf4llm, with the text of each formula and picture box labelled.

    Trailing spaces and runs of blank lines are removed.

    Args:
        chunk: A page chunk: `text` and `page_boxes`, each box with its
            `class` and its `pos`, the start and end of its markdown in
            `text`.
    """
    text = chunk["text"]
    for box in reversed(chunk["page_boxes"]):
        if box["class"] in BOX_NAMES:
            start, stop = box["pos"]
            text = text[:start] + labelled_picture_text(text[start:stop], box["class"]) + text[stop:]
    return re.sub(r"\n{3,}", "\n\n", re.sub(r"[ \t]+$", "", text, flags=re.MULTILINE)).strip()


def main() -> None:
    """Converts stdin to JSON on stdout (see the module docstring)."""
    pdf = pymupdf.open(stream=sys.stdin.buffer.read(), filetype="pdf")
    chunks = pymupdf4llm.to_markdown(
        pdf,
        filename="page",
        page_chunks=True,
        use_ocr=False,
        header=False,
        footer=False,
        write_images=True,
        image_path=IMAGES,
        dpi=DPI,
    )
    image_pages = []
    pages = []
    for page, chunk in zip(pdf.pages(), chunks, strict=True):
        number = page.number + 1
        parts = [f"<!-- page {number} -->"]
        if not page.get_text().strip() and page.get_images():
            image_pages.append(number)
            path = f"{IMAGES}/page-{number:04d}.png"
            os.makedirs(IMAGES, exist_ok=True)
            page.get_pixmap(dpi=DPI).save(path)
            parts.append(f"![Page {number}: image only, no text layer]({path})")
        parts.append(page_markdown(chunk))
        pages.append("\n".join(part for part in parts if part))
    title = " ".join((pdf.metadata or {}).get("title", "").split())
    json.dump({"title": title, "markdown": "\n\n".join(pages), "imagePages": image_pages}, sys.stdout)


if __name__ == "__main__":
    main()
