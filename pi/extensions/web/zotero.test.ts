import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { annotationsMarkdown, findItem, normaliseUrl } from "./zotero.ts";
import { zoteroLibrary } from "./zotero-fixture.ts";

describe("normaliseUrl", () => {
  const cases: [string, string][] = [
    ["https://www.Example.org/a/B/#sec", "example.org/a/B"],
    ["http://example.org/a?x=1", "example.org/a?x=1"],
    ["https://example.org", "example.org"],
  ];
  for (const [url, normal] of cases) test(url, () => assert.equal(normaliseUrl(url), normal));
});

describe("findItem: matching", () => {
  const lib = zoteroLibrary();
  after(() => lib.close());
  const withFile = (fields: Parameters<typeof lib.item>[0]) => {
    const id = lib.item(fields);
    lib.attachment(id);
    return lib.key(id);
  };
  const upper = withFile({ title: "Upper", DOI: "10.1000/ABC.Def" });
  const inPath = withFile({ title: "Path", url: "https://pubs.acs.org/doi/full/10.1021/jacs.5c19651" });
  const inQuery = withFile({ title: "Query", url: "https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0013397" });
  const withSuffix = withFile({ title: "Suffix", url: "https://www.biorxiv.org/content/10.1101/2021.02.26.433038v1.full.pdf" });
  const inExtra = withFile({ title: "Extra", extra: "Type: article\nDOI: 10.2000/extra" });
  // The item whose DOI the case "a prefix of a DOI does not match" must not find.
  withFile({ title: "Longer", DOI: "10.3000/abcd" });
  const http = withFile({ title: "Http", url: "http://www.site.org/page/" });

  const cases: [string, { doi?: string; url?: string }, string | undefined][] = [
    ["DOI in another case", { doi: "10.1000/abc.def" }, upper],
    ["DOI in the url path", { doi: "10.1021/JACS.5c19651" }, inPath],
    ["DOI in the url query", { doi: "10.1371/journal.pone.0013397" }, inQuery],
    ["DOI in the url without its suffix", { doi: "10.1101/2021.02.26.433038" }, withSuffix],
    ["DOI line in extra", { doi: "10.2000/extra" }, inExtra],
    ["a prefix of a DOI does not match", { doi: "10.3000/abc" }, undefined],
    ["https input matches an http url", { url: "https://site.org/page" }, http],
    ["either key matches", { doi: "10.9999/none", url: "http://site.org/page#x" }, http],
    ["no match", { doi: "10.9999/none", url: "https://none.org/" }, undefined],
  ];
  for (const [name, keys, key] of cases)
    test(name, async () => {
      const found = await findItem(lib.dir, keys);
      assert.equal(found.item?.key, key);
      assert.equal(found.note, undefined);
    });
});

describe("findItem: choice", () => {
  const lib = zoteroLibrary();
  after(() => lib.close());
  const doi = "10.5555/dup";

  // Duplicates: a webpage, an older article without a file, two articles with files, one with more annotations.
  const webpage = lib.item({ title: "Web", DOI: doi }, { type: "webpage" });
  lib.attachment(webpage, { contentType: "text/html", file: "page.html" });
  const noFile = lib.item({ title: "No file", DOI: doi });
  const missing = lib.attachment(noFile, { missing: true });
  for (const pageIndex of [0, 1, 2]) lib.annotation(missing, { pageIndex });
  const plain = lib.item({ title: "Plain", DOI: doi });
  lib.attachment(plain);
  const annotated = lib.item({ title: "Annotated", DOI: doi });
  const oldPdf = lib.attachment(annotated, { file: "old.pdf" });
  const newPdf = lib.attachment(annotated, { file: "new.pdf" });
  lib.attachment(annotated, { contentType: "text/html", file: "snapshot.html" });
  lib.annotation(oldPdf, { pageIndex: 0, text: "Old" });
  lib.annotation(newPdf, { pageIndex: 3, pageLabel: "4", text: "New 1" });
  lib.annotation(newPdf, { pageIndex: 1, pageLabel: "ii", text: "New 2", comment: "Why?" });
  lib.trash(lib.annotation(newPdf, { pageIndex: 0, text: "Trashed" }));

  test("an item with a file and the most annotations; the others in a note", async () => {
    const { item, note } = await findItem(lib.dir, { doi });
    assert.equal(item?.key, lib.key(annotated));
    assert.equal(item?.title, "Annotated");
    assert.equal(item?.doi, doi);
    assert.equal(note, `Other Zotero items match too: ${[plain, webpage, noFile].map(lib.key).join(", ")}.`);
  });

  test("the PDF with the most annotations, its annotations first and by sort index", async () => {
    const { item } = await findItem(lib.dir, { doi });
    assert.deepEqual(item?.file, { path: join(lib.dir, "storage", lib.key(newPdf), "new.pdf"), contentType: "application/pdf" });
    assert.deepEqual(item?.annotations, [
      {
        attachment: lib.key(newPdf),
        annotations: [
          { type: "highlight", page: 2, pageLabel: "ii", text: "New 2", comment: "Why?" },
          { type: "highlight", page: 4, pageLabel: "4", text: "New 1" },
        ],
      },
      { attachment: lib.key(oldPdf), annotations: [{ type: "highlight", page: 1, text: "Old" }] },
    ]);
  });

  test("without other matches, no note", async () => {
    const single = zoteroLibrary();
    const id = single.item({ DOI: "10.6666/one" });
    const pdf = single.attachment(id);
    assert.deepEqual(await findItem(single.dir, { doi: "10.6666/one" }), {
      item: { key: single.key(id), title: "", doi: "10.6666/one", file: { path: join(single.dir, "storage", single.key(pdf), "paper.pdf"), contentType: "application/pdf" }, attachments: [], annotations: [{ attachment: single.key(pdf), annotations: [] }] },
    });
    single.close();
  });
});

describe("findItem: attachments", () => {
  const lib = zoteroLibrary();
  after(() => lib.close());

  test("HTML when there is no PDF on disk; the oldest", async () => {
    const id = lib.item({ DOI: "10.7777/html" });
    lib.attachment(id, { missing: true });
    lib.attachment(id, { linkMode: 3, contentType: "application/pdf" });
    const html = lib.attachment(id, { contentType: "text/html", file: "a.html" });
    lib.attachment(id, { contentType: "text/html", file: "b.html" });
    const { item } = await findItem(lib.dir, { doi: "10.7777/html" });
    assert.deepEqual(item?.file, { path: join(lib.dir, "storage", lib.key(html), "a.html"), contentType: "text/html" });
  });

  test("the other stored files on disk are the attachments, oldest first, with their titles", async () => {
    const id = lib.item({ DOI: "10.7777/si" });
    const pdf = lib.attachment(id);
    const data = lib.attachment(id, { contentType: "text/csv", file: "data.csv", title: "Table S1" });
    lib.attachment(id, { contentType: "video/mp4", file: "movie.mp4", missing: true });
    lib.attachment(id, { linkMode: 3, contentType: "text/html" });
    const html = lib.attachment(id, { contentType: "text/html", file: "snapshot.html" });
    const { item } = await findItem(lib.dir, { doi: "10.7777/si" });
    assert.equal(item?.file?.path, join(lib.dir, "storage", lib.key(pdf), "paper.pdf"));
    assert.deepEqual(item?.attachments, [
      { path: join(lib.dir, "storage", lib.key(data), "data.csv"), contentType: "text/csv", title: "Table S1" },
      { path: join(lib.dir, "storage", lib.key(html), "snapshot.html"), contentType: "text/html" },
    ]);
  });

  test("a trashed attachment is not read", async () => {
    const id = lib.item({ DOI: "10.7777/trashed-pdf" });
    lib.trash(lib.attachment(id));
    assert.equal((await findItem(lib.dir, { doi: "10.7777/trashed-pdf" })).item?.file, undefined);
  });

  test("a linked URL (link mode 3) is no file", async () => {
    const id = lib.item({ DOI: "10.7777/link" });
    lib.attachment(id, { linkMode: 3 });
    const { item } = await findItem(lib.dir, { doi: "10.7777/link" });
    assert.equal(item?.key, lib.key(id));
    assert.equal(item?.file, undefined);
  });

  test("a trashed item does not match", async () => {
    const id = lib.item({ DOI: "10.7777/trashed" });
    lib.attachment(id);
    lib.trash(id);
    assert.deepEqual(await findItem(lib.dir, { doi: "10.7777/trashed" }), {});
  });
});

describe("findItem: database", () => {
  test("reads rows that are only in the WAL", async () => {
    const lib = zoteroLibrary();
    after(() => lib.close());
    lib.attachment(lib.item({ DOI: "10.8888/wal" }));
    assert.equal((await findItem(lib.dir, { doi: "10.8888/wal" })).item?.title, "");
  });

  test("a missing database: no item, no note", async () => assert.deepEqual(await findItem("/nonexistent/zotero", { doi: "10.8888/x" }), {}));

  test("a broken database: no item, a note", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-web-zotero-"));
    writeFileSync(join(dir, "zotero.sqlite"), "not a database");
    const found = await findItem(dir, { doi: "10.8888/x" });
    rmSync(dir, { recursive: true });
    assert.equal(found.item, undefined);
    assert.match(found.note ?? "", /^Zotero library lookup failed: /);
  });
});

test("annotationsMarkdown", () => {
  const markdown = annotationsMarkdown([
    {
      attachment: "A1",
      annotations: [
        { type: "highlight", page: 3, pageLabel: "3", text: "Line one\nline two", comment: "Key result" },
        { type: "note", page: 5, pageLabel: "iv", comment: "A note" },
      ],
    },
    { attachment: "A2", annotations: [{ type: "underline", page: 1, text: "Under" }] },
    { attachment: "A3", annotations: [] },
  ]);
  assert.equal(
    markdown,
    [
      "## Zotero annotations",
      "",
      "- p. 3, highlight: “Line one line two” — Key result",
      "- p. 5 (label iv), note: A note",
      "",
      "### Attachment A2",
      "",
      "- p. 1, underline: “Under”",
    ].join("\n"),
  );
  assert.equal(annotationsMarkdown([{ attachment: "A1", annotations: [] }]), "");
});
