import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { decodeText, fileKind, saveExtension } from "./files.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", name)));
const encode = (text: string) => new TextEncoder().encode(text);

test("fileKind", async () => {
  const ole = new Uint8Array(512).fill(0);
  ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const utf16 = new Uint8Array([0xff, 0xfe, ...[..."a,b\n"].flatMap((c) => [c.charCodeAt(0), 0])]);
  const cases: [string, Parameters<typeof fileKind>[0], string][] = [
    ["PDF bytes, PHP name", { contentType: "application/octet-stream", body: encode("%PDF-1.7\n"), name: "get.php" }, "pdf"],
    ["HTML type", { contentType: "text/html; charset=utf-8", body: encode("<p>x</p>") }, "html"],
    ["HTML name", { contentType: "", body: encode("<p>x</p>"), name: "page.htm" }, "html"],
    ["text in an .xls name", { contentType: "application/vnd.ms-excel", body: encode("a\tb\n1\t2\n"), name: "export.xls" }, "text"],
    ["xlsx as octet-stream without name", { contentType: "application/octet-stream", body: fixture("sheets.xlsx") }, "spreadsheet"],
    ["zip bytes with an xlsx Content-Type", { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", body: fixture("archive.zip") }, "spreadsheet"],
    ["zip bytes with an xlsx name", { contentType: "", body: fixture("archive.zip"), name: "si.xlsx" }, "spreadsheet"],
    ["OLE bytes with an xls name", { contentType: "application/octet-stream", body: ole, name: "si.xls" }, "spreadsheet"],
    ["OLE bytes without name", { contentType: "application/octet-stream", body: ole }, "binary"],
    ["docx bytes", { contentType: "", body: fixture("report.docx") }, "docx"],
    ["zip bytes without name", { contentType: "", body: fixture("archive.zip") }, "zip"],
    ["latin-1 text with charset", { contentType: "text/plain; charset=iso-8859-1", body: new Uint8Array([0x63, 0x61, 0x66, 0xe9]) }, "text"],
    ["UTF-16 CSV with BOM", { contentType: "application/octet-stream", body: utf16, name: "data.csv" }, "text"],
    ["UTF-8 CSV", { contentType: "application/octet-stream", body: encode("x,y\n1,ü\n") }, "text"],
    ["JSON type", { contentType: "application/ld+json", body: encode("{}") }, "text"],
    ["gzip as text/plain", { contentType: "text/plain", body: new Uint8Array([0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0, 0, 0x03, 0x61, 0x62]) }, "binary"],
    ["XML bytes", { contentType: "", body: encode('<?xml version="1.0"?><a/>') }, "text"],
    ["XHTML name", { contentType: "", body: encode("<html/>"), name: "a.xhtml" }, "html"],
    ["bytes with NUL", { contentType: "application/octet-stream", body: new Uint8Array([0x61, 0, 0x62]) }, "binary"],
    ["mp4", { contentType: "video/mp4", body: new Uint8Array([0, 0, 0, 0x18, ...encode("ftypmp42"), 0, 0, 0, 0]) }, "binary"],
  ];
  for (const [name, file, kind] of cases) assert.equal(await fileKind(file), kind, name);
});

test("saveExtension", () => {
  assert.equal(saveExtension("pdf", { contentType: "", name: "download.php" }), ".pdf");
  assert.equal(saveExtension("html", { contentType: "text/html", name: "index.php" }), ".html");
  assert.equal(saveExtension("html", { contentType: "text/html", name: "page.htm" }), ".htm");
  assert.equal(saveExtension("spreadsheet", { contentType: "", name: "si.XLSM" }), ".XLSM");
  assert.equal(saveExtension("spreadsheet", { contentType: "application/vnd.ms-excel" }), ".xls");
  assert.equal(saveExtension("spreadsheet", { contentType: "" }), ".xlsx");
  assert.equal(saveExtension("text", { contentType: "", name: "data.csv" }), ".csv");
  assert.equal(saveExtension("text", { contentType: "", name: "data.xlsx" }), ".txt");
  assert.equal(saveExtension("text", { contentType: "application/xml" }), ".xml");
  assert.equal(saveExtension("text", { contentType: "text/plain; charset=utf-8" }), ".txt");
  assert.equal(saveExtension("text", { contentType: "image/svg+xml" }), ".svg");
  assert.equal(saveExtension("text", { contentType: "application/vnd.example.data+xml" }), ".xml");
  assert.equal(saveExtension("text", { contentType: "text/csv", name: "export.php" }), ".csv");
  assert.equal(saveExtension("binary", { contentType: "", name: "movie.mp4" }), ".mp4");
  assert.equal(saveExtension("binary", { contentType: "video/mp4" }), ".mp4");
  assert.equal(saveExtension("binary", { contentType: "application/octet-stream" }), ".bin");
  assert.equal(saveExtension("binary", { contentType: "", name: "a.tar.gz-with-a-long-suffix" }), ".bin");
});

describe("decodeText", () => {
  const latin1 = new Uint8Array([...encode('<meta charset="iso-8859-1"><p>caf'), 0xe9, ...encode("</p>")]);

  test("charset of the Content-Type header", () => assert.match(decodeText({ contentType: "text/html; charset=iso-8859-1", body: latin1 }), /café/));
  test("charset of a meta tag when the header names none", () => assert.match(decodeText({ contentType: "text/html", body: latin1 }), /café/));
  test("a byte order mark before the header's charset", () =>
    assert.equal(decodeText({ contentType: "text/csv; charset=utf-8", body: new Uint8Array([0xff, 0xfe, 0x61, 0, 0xe9, 0]) }), "aé"));
  test("UTF-8 by default", () => assert.equal(decodeText({ contentType: "text/plain", body: encode("café") }), "café"));
});
