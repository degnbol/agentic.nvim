import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileToMarkdown } from "./convert.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", name)));
const encode = (text: string) => new TextEncoder().encode(text);
const options = { convertMs: 60_000 };
const url = "https://x.org/dir/file";

const conversions: [string, Uint8Array, string, RegExp][] = [
  ["sheets.xlsx", fixture("sheets.xlsx"), "spreadsheet", /^## Data \(3 rows, 3 columns\)\n\n\| Name \| Value \| Date \|\n\| --- \| --- \| --- \|\n\| a\\\|b \| 2 \| 2021-03-04 \|\n\| two lines \| 2\.5 \| {2}\|\n\n## Empty \(0 rows, 0 columns\)\n\n\(empty sheet\)$/],
  ["report.docx", fixture("report.docx"), "docx", /^# Report title\n\nBody text\.$/],
  ["archive.zip", fixture("archive.zip"), "zip", /\| data\/a\.csv \| 8 \|\n\| readme\.txt \| 600 \|/],
  ["notes.csv", encode("x,y\n1,ü\n"), "text", /^x,y\n1,ü\n$/],
];
for (const [name, body, kind, markdown] of conversions)
  test(`fileToMarkdown: ${name} becomes markdown`, async () => {
    const read = await fileToMarkdown({ contentType: "", body, name, url }, options);
    assert.equal(read.kind, kind);
    assert.match(read.markdown ?? "", markdown);
    assert.deepEqual(read.notes, []);
    assert.equal(read.timedOut, false);
  });

test("fileToMarkdown: HTML gives its title, with relative links made absolute against the URL", async () => {
  const html = '<html><head><title>Page</title></head><body><p>See <a href="other">this</a>.</p></body></html>';
  const read = await fileToMarkdown({ contentType: "text/html", body: encode(html), url }, options);
  assert.equal(read.title, "Page");
  assert.match(read.markdown ?? "", /\[this\]\(https:\/\/x\.org\/dir\/other\)/);
});

test("fileToMarkdown: a binary file has no markdown and a note", async () => {
  const mp4 = new Uint8Array([0, 0, 0, 0x18, ...encode("ftypmp42"), 0, 0, 0, 0]);
  const read = await fileToMarkdown({ contentType: "video/mp4", body: mp4, url }, options);
  assert.deepEqual(read, { kind: "binary", title: "", images: [], timedOut: false, notes: ["There is no converter to markdown for this file type."] });
});

test("fileToMarkdown: a conversion past the time limit has no markdown and a note", async () => {
  const read = await fileToMarkdown({ contentType: "", body: fixture("sheets.xlsx"), url }, { convertMs: 1 });
  assert.equal(read.markdown, undefined);
  assert.equal(read.timedOut, true);
  assert.match(read.notes.join("\n"), /^Conversion of the spreadsheet file to markdown stopped after 0\.001 s\. The first run of tables\.py/);
});

test("fileToMarkdown: a PDF gives its images, and a note that lists the pages without a text layer", async () => {
  const read = await fileToMarkdown({ contentType: "application/pdf", body: fixture("paper.pdf"), url }, options);
  assert.equal(read.kind, "pdf");
  assert.match(read.markdown ?? "", /^\|Wild type\|/m);
  assert.equal(read.images.length, 2);
  assert.deepEqual(read.notes, ["Pages without a text layer, given as page images: 2."]);
  assert.equal(read.timedOut, false);
});

test("fileToMarkdown: a PDF past the time limit of pymupdf4llm gives the text by pdftotext and a note", async () => {
  const read = await fileToMarkdown({ contentType: "application/pdf", body: fixture("paper.pdf"), url }, { convertMs: 100 });
  assert.match(read.markdown ?? "", /^<!-- page 1 -->\nRate constants\n/);
  assert.deepEqual(read.images, []);
  assert.equal(read.timedOut, true);
  assert.match(read.notes.join("\n"), /^Conversion of the PDF to markdown with pymupdf4llm stopped after 0\.1 s\. The first run of pdf\.py .* The markdown is the text by pdftotext/);
});

test("fileToMarkdown: a broken PDF has no markdown, and a note for each converter", async () => {
  const read = await fileToMarkdown({ contentType: "application/pdf", body: encode("%PDF-1.7 broken"), url }, options);
  assert.equal(read.kind, "pdf");
  assert.equal(read.markdown, undefined);
  assert.equal(read.timedOut, false);
  assert.equal(read.notes.length, 2);
  assert.match(read.notes[0], /^Conversion of the PDF to markdown with pymupdf4llm failed: .*\.$/);
  assert.doesNotMatch(read.notes[0], /retry/);
  assert.match(read.notes[1], /^Conversion of the PDF to markdown with pdftotext failed: /);
});

test("fileToMarkdown: an abort raises its reason", async () => {
  const controller = new AbortController();
  controller.abort(new Error("stop"));
  await assert.rejects(() => fileToMarkdown({ contentType: "", body: fixture("sheets.xlsx"), url }, { ...options, signal: controller.signal }), /stop/);
});
