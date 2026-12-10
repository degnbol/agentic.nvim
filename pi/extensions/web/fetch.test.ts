import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { resultText, slug, webFetch, writeImages } from "./fetch.ts";
import type { ConfiguredLibrary, LibraryHit, LibraryKeys, PaperLibrary } from "./libraries.ts";
import { zotero } from "./zotero.ts";
import { zoteroLibrary } from "./zotero-fixture.ts";

test("slug", () => {
  assert.equal(slug("Protéine: folding & “stability”!"), "proteine-folding-stability");
  assert.equal(slug(`${"a".repeat(59)} b`), "a".repeat(59));
  assert.equal(slug("!!!"), "");
});

test("writeImages: replaces the image directory, and rewrites only the links to the images", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-images-"));
  const images = join(dir, "doc-images");
  try {
    mkdirSync(images);
    writeFileSync(join(images, "stale.png"), "");
    const markdown = "![](images/a.png) ![](images/a.png.bak) [x](images/b.png)";
    const linked = await writeImages(images, markdown, [{ name: "a.png", body: new TextEncoder().encode("A") }]);
    assert.equal(linked, "![](doc-images/a.png) ![](images/a.png.bak) [x](images/b.png)");
    assert.deepEqual(readdirSync(images), ["a.png"]);
    assert.equal(readFileSync(join(images, "a.png"), "utf8"), "A");
    assert.equal(await writeImages(images, "text", []), "text");
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("resultText", () => {
  const doc = { title: "", url: "https://x.org/", step: "plain fetch", notes: ["N1"] };
  const original = { path: "/tmp/pi-web/x.html", kind: "html" as const, size: 2000 };

  test("metadata, a blank line, then the start of the file", () => {
    const content = "Source: https://x.org/\n\nLine one\nLine two\n";
    const text = resultText({ input: "x.org", original, text: { path: "/tmp/pi-web/x.md", content }, doc });
    const meta = "Input: x.org\nOriginal: /tmp/pi-web/x.html (html, 2 kB)\nFile: /tmp/pi-web/x.md (4 lines, 1 kB)\nURL: https://x.org/\nStep: plain fetch\nNote: N1";
    assert.equal(text, `${meta}\n\nStart of the file:\n${content}`);
  });

  test("a long file gets an outline of headings and page markers outside code", () => {
    const lines = ["Source: x", "", "# Title", "<!-- page 1 -->", "```", "# not a heading", "```", ...Array(40).fill("text"), "## Methods"];
    const text = resultText({ input: "x", original, text: { path: "/tmp/pi-web/x.md", content: lines.join("\n") }, doc });
    assert.match(text, /\nOutline \(line: heading\):\n3: # Title\n4: <!-- page 1 -->\n48: ## Methods\n\nStart of the file:\n/);
  });

  test("one connections block after the notes: supplementary files first, then each non-empty kind", () => {
    const supplements = [
      { name: "s1.xlsx", target: "https://d/1", type: "text/csv", size: 2048, license: "CC BY 4.0", source: "figshare" as const, figshareItem: 1 },
      { name: "s2.mp4", target: "https://pmc/bin/s2.mp4", label: "Video 1", source: "PMC" as const, mayBeBlocked: true },
    ];
    const connection = { host: "", key: "", paths: [], entries: [], mentions: 1, evidence: [] };
    const connections = [
      {
        ...connection,
        kind: "code" as const,
        url: "https://github.com/a/b",
        paths: ["src/x.py", "data"],
        where: "Code availability",
        mentions: 2,
        evidence: [
          { kind: "section" as const, heading: "Code availability" },
          { kind: "citation" as const, source: "CITATION.cff" },
        ],
      },
      { ...connection, kind: "code" as const, url: "https://gitlab.com/c/d" },
      { ...connection, kind: "data" as const, url: "https://zenodo.org/records/5", mentions: 0, evidence: [{ kind: "registry" as const, source: "Crossref" as const, record: "10.5281/zenodo.5" }] },
      {
        ...connection,
        kind: "entry" as const,
        host: "PDB",
        url: "https://www.rcsb.org/structure/<ID>",
        where: "Methods",
        mentions: 3,
        entries: ["1ABC", "2XYZ"],
      },
    ];
    const depositEvidence = { "1": [{ kind: "registry" as const, source: "DataCite" as const, record: "10.6084/m9.figshare.1" }] };
    const text = resultText({ input: "x", original: { ...original, kind: "binary" }, doc: { ...doc, supplements, connections, depositEvidence } });
    const block = [
      "Note: N1",
      "Connections of the paper (web_fetch reads each one by its URL or path):",
      "Supplementary files:",
      "- s1.xlsx [text/csv, 2 kB, CC BY 4.0, figshare]: https://d/1",
      "  Evidence of this deposit: DataCite: 10.6084/m9.figshare.1 IsSupplementTo the paper",
      "- s2.mp4 (Video 1) [PMC, can be blocked]: https://pmc/bin/s2.mp4",
      "Code:",
      '- https://github.com/a/b [paths: src/x.py, data; first in: Code availability; mentions: 2; evidence: under heading "Code availability", CITATION.cff cites the paper]',
      "- https://gitlab.com/c/d [mentions: 1]",
      "Data:",
      "- https://zenodo.org/records/5 [evidence: Crossref: the paper is-supplemented-by 10.5281/zenodo.5]",
      "Database entries:",
      "- PDB (https://www.rcsb.org/structure/<ID>): 1ABC, 2XYZ [first in: Methods; mentions: 3]",
      "No markdown",
    ].join("\n");
    assert.ok(text.includes(block), text);
  });

  test("a document that is no paper has no connections block", () => {
    const text = resultText({ input: "x", original: { ...original, kind: "binary" }, doc });
    assert.doesNotMatch(text, /Connections/);
  });

  test("without a text file, no start of the file", () => {
    const text = resultText({ input: "x", original: { ...original, kind: "binary" }, doc });
    assert.match(text, /Note: N1\nNo markdown file: see the notes\.$/);
  });
});

describe("webFetch: files by type", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-files-"));
  const fixtures = join(import.meta.dirname, "..", "documents", "fixtures");
  const realFetch = globalThis.fetch;
  const xlsx = readFileSync(join(fixtures, "sheets.xlsx"));
  const mp4 = new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode("ftypmp42"), 0, 0, 0, 0]);
  const options = { dir, convertMs: 60_000 };

  // The network: a figshare download (no extension in its URL) and an mp4.
  beforeEach(() => {
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      const response =
        url === "https://ndownloader.figshare.com/files/27546860"
          ? new Response(xlsx, { headers: { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="ci1c00201_si_002.xlsx"' } })
          : url === "https://x.org/clip.mp4"
            ? new Response(mp4, { headers: { "content-type": "video/mp4" } })
            : new Response("Not found", { status: 404 });
      return Object.defineProperty(response, "url", { value: url });
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("a spreadsheet download is saved under its Content-Disposition name, with one heading per sheet in the markdown", async () => {
    const result = await webFetch("https://ndownloader.figshare.com/files/27546860", options);
    assert.match(result.original.path, /\/ci1c00201-si-002-[0-9a-f]{8}\.xlsx$/);
    assert.deepEqual(readFileSync(result.original.path), xlsx);
    assert.equal(result.original.kind, "spreadsheet");
    assert.equal(result.text?.path, result.original.path.replace(/\.xlsx$/, ".md"));
    assert.equal(readFileSync(result.text!.path, "utf8"), result.text!.content);
    assert.match(result.text!.content, /\n## Data \(3 rows, 3 columns\)\n\n\| Name \| Value \| Date \|\n\| --- \| --- \| --- \|\n\| a\\\|b \| 2 \| 2021-03-04 \|\n\| two lines \| 2\.5 \| {2}\|\n\n## Empty \(0 rows, 0 columns\)\n\n\(empty sheet\)\n$/);
  });

  test("a binary file is saved with its extension, without markdown", async () => {
    const result = await webFetch("https://x.org/clip.mp4", options);
    assert.match(result.original.path, /\/clip-[0-9a-f]{8}\.mp4$/);
    assert.equal(result.original.kind, "binary");
    assert.equal(result.text, undefined);
    assert.match(result.doc.notes.join("\n"), /no converter/);
  });

  test("a conversion past the time limit gives the original and a note", async () => {
    const result = await webFetch("https://ndownloader.figshare.com/files/27546860", { ...options, convertMs: 1 });
    assert.match(result.original.path, /\.xlsx$/);
    assert.equal(result.text, undefined);
    assert.match(result.doc.notes.join("\n"), /stopped after 0\.001 s\..*\nThe time limit is the setting web\.convertTimeout\.$/);
  });

  test("a local file is converted, not copied", async () => {
    const path = join(fixtures, "report.docx");
    const result = await webFetch(`file://${path}`, options);
    assert.equal(result.original.path, path);
    assert.equal(result.doc.step, "local file");
    assert.equal(dirname(result.text!.path), dir);
    assert.match(basename(result.text!.path), /^report-[0-9a-f]{8}\.md$/);
    assert.match(result.text!.content, /# Report title\n\nBody text\./);
    assert.deepEqual(readdirSync(dir).filter((file) => file.startsWith("report")), [basename(result.text!.path)]);
  });

  test("the images of a PDF are written next to its markdown, which links them", async () => {
    const result = await webFetch(join(fixtures, "paper.pdf"), options);
    const images = result.text!.path.replace(/\.md$/, "-images");
    assert.deepEqual(result.images, { dir: images, count: 2 });
    const links = [...result.text!.content.matchAll(/\]\(([^)]+\.png)\)/g)].map((match) => match[1]);
    assert.equal(links.length, 2);
    for (const link of links) assert.ok(existsSync(join(dir, link)), link);
    assert.match(resultText(result), new RegExp(`\nImages: ${images} \\(2 files\\)\n`));
  });

  test("a local UTF-8 text file is its own markdown", async () => {
    const path = join(dir, "notes.csv");
    writeFileSync(path, "x,y\n1,ü\n");
    const result = await webFetch(path, options);
    assert.deepEqual(result.text, { path, content: "x,y\n1,ü\n" });
    assert.deepEqual(readdirSync(dir).filter((file) => file.startsWith("notes")), ["notes.csv"]);
  });

  test("a copy whose PDF fails to convert keeps its landing page", async () => {
    const landing = "https://pub.org/a";
    const pdf = "https://pub.org/a.pdf";
    const work = { locations: [{ is_oa: true, landing_page_url: landing, pdf_url: pdf, version: "publishedVersion", source: { type: "journal" } }] };
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      const response = url.includes("/idconv/")
        ? new Response(JSON.stringify({ records: [{}] }))
        : url.startsWith("https://api.openalex.org/")
          ? new Response(JSON.stringify(work))
          : url === landing
          ? new Response("<html><body><p>Abstract only.</p></body></html>", { headers: { "content-type": "text/html" } })
          : url === pdf
            ? new Response("%PDF-1.7 broken", { headers: { "content-type": "application/pdf" } })
            : new Response("Not found", { status: 404 });
      return Object.defineProperty(response, "url", { value: url });
    };
    const result = await webFetch("10.1234/broken-pdf", options);
    assert.match(result.text!.content, /Abstract only\./);
    assert.match(result.doc.notes.join("\n"), /PDF https:\/\/pub\.org\/a\.pdf failed: Conversion of the PDF to markdown with pymupdf4llm failed/);
  });

  test("a missing local path or a directory is an error", async () => {
    await assert.rejects(() => webFetch(join(dir, "none.xlsx"), options), /ENOENT/);
    await assert.rejects(() => webFetch(dir, options), /EISDIR/);
  });
});

describe("webFetch: the output directory and files", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-out-"));
  const realFetch = globalThis.fetch;
  const PAGE = "https://x.org/page.html";
  let requests: string[];

  /** The PubMed XML of PMID `pmid`, with the DOI `doi` (XML-escaped). */
  const pubmed = (pmid: string, doi: string) =>
    `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>${pmid}</PMID></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="doi">${doi}</ArticleId></ArticleIdList></PubmedData></PubmedArticle></PubmedArticleSet>`;

  // The network: one HTML page; PubMed gives a DOI for PMIDs 1 and 2; the indexes know no copy.
  beforeEach(() => {
    requests = [];
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      requests.push(url);
      const id = new URL(url).searchParams.get("id");
      const response =
        url === PAGE
          ? new Response("<html><head><title>Page</title></head><body><p>Text.</p></body></html>", { headers: { "content-type": "text/html" } })
          : url.includes("efetch.fcgi?db=pubmed&")
            ? new Response(id === "1" ? pubmed("1", "10.1234/../x") : pubmed("2", "10.1234/a:b&lt;c&gt;"))
            : url.startsWith("https://api.openalex.org/")
              ? new Response(JSON.stringify({ locations: [] }))
              : new Response("Not found", { status: 404 });
      return Object.defineProperty(response, "url", { value: url });
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  const options = (dir: string) => ({ dir, convertMs: 60_000 });
  const mode = (path: string) => statSync(path).mode & 0o777;

  test("a new directory is 0700, a loose one becomes 0700, and the files are 0600", async () => {
    const fresh = join(root, "fresh", "out");
    const result = await webFetch(PAGE, options(fresh));
    assert.equal(mode(fresh), 0o700);
    assert.equal(mode(result.original.path), 0o600);
    assert.equal(mode(result.text!.path), 0o600);
    const loose = join(root, "loose");
    mkdirSync(loose);
    chmodSync(loose, 0o755);
    await webFetch(PAGE, options(loose));
    assert.equal(mode(loose), 0o700);
  });

  test("a symlinked directory is an error, and nothing is written through it", async () => {
    const target = join(root, "target");
    mkdirSync(target);
    const link = join(root, "link");
    symlinkSync(target, link);
    await assert.rejects(() => webFetch(PAGE, options(link)), /not a directory/);
    assert.deepEqual(readdirSync(target), []);
  });

  test("an output file that is a symlink or a hard link is replaced, not written through", async () => {
    const dir = join(root, "links");
    const first = await webFetch(PAGE, options(dir));
    const outside = join(root, "outside.txt");
    for (const make of [symlinkSync, linkSync]) {
      writeFileSync(outside, "keep");
      rmSync(first.text!.path);
      make(outside, first.text!.path);
      const again = await webFetch(PAGE, options(dir));
      assert.equal(again.text!.path, first.text!.path);
      assert.equal(readFileSync(outside, "utf8"), "keep", make.name);
      assert.ok(lstatSync(again.text!.path).isFile());
      assert.match(readFileSync(again.text!.path, "utf8"), /Text\./);
    }
  });

  test("a DOI that is no strict DOI is not read; the doi.org URL of a DOI is encoded", async () => {
    const loose = await webFetch("PMID: 1", options(join(root, "doi")));
    assert.match(loose.doc.notes.join("\n"), /Not a DOI that web_fetch reads: 10\.1234\/\.\.\/x/);
    assert.ok(!requests.some((url) => url.startsWith("https://doi.org/")));
    await webFetch("PMID: 2", options(join(root, "doi")));
    assert.ok(requests.includes("https://doi.org/10.1234/a%3Ab%3Cc%3E"), requests.join("\n"));
  });
});

describe("webFetch: the Zotero library before the web", () => {
  const lib = zoteroLibrary();
  const id = lib.item({ title: "Library paper", DOI: "10.1234/lib", url: "https://journal.org/article/lib" });
  const html = lib.attachment(id, { contentType: "text/html", file: "snapshot.html", content: "<html><body><p>Library text.</p></body></html>" });
  lib.annotation(html, { pageIndex: 0, text: "Marked" });
  const data = lib.attachment(id, { contentType: "text/csv", file: "Data S1.csv", content: "x\n1\n", title: "Table S1" });
  lib.attachment(lib.item({ title: "No file", DOI: "10.1234/nofile" }), { missing: true });
  const dir = mkdtempSync(join(tmpdir(), "pi-web-fetch-"));
  const realFetch = globalThis.fetch;
  let requests: string[];
  let controller: AbortController;

  // The network: NCBI's ID converter and PubMed know the paper, its PMC XML and figshare list no supplements; every other request aborts the fetch.
  beforeEach(() => {
    requests = [];
    controller = new AbortController();
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      requests.push(url);
      if (url.includes("/idconv/") && !url.includes("nofile")) return new Response(JSON.stringify({ records: [{ pmid: 12345, pmcid: "PMC99", doi: "10.1234/lib" }] }));
      if (url.includes("efetch.fcgi?db=pubmed&"))
        return new Response(
          '<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>12345</PMID></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="pubmed">12345</ArticleId><ArticleId IdType="pmc">PMC99</ArticleId><ArticleId IdType="doi">10.1234/lib</ArticleId></ArticleIdList></PubmedData></PubmedArticle></PubmedArticleSet>',
        );
      if (url.startsWith("https://eutils.ncbi.nlm.nih.gov/")) return new Response("<pmc-articleset><article/></pmc-articleset>");
      if (url.startsWith("https://api.figshare.com/")) return new Response("[]");
      if (url.startsWith("https://api.datacite.org/")) return new Response(JSON.stringify({ data: [], meta: { total: 0 } }));
      if (url.startsWith("https://api.crossref.org/")) return new Response(JSON.stringify({ message: {} }));
      if (url === "https://mirror.org/lib") {
        const page = new Response('<html><head><meta name="citation_doi" content="10.1234/lib"></head><body>Abstract.</body></html>', { headers: { "content-type": "text/html" } });
        return Object.defineProperty(page, "url", { value: url });
      }
      controller.abort(new Error("network"));
      throw new Error("network");
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(() => {
    lib.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const fetchOptions = () => ({ dir, libraries: [{ library: zotero(lib.dir), position: "first" as const }], convertMs: 60_000, signal: controller.signal });

  // The requests of the read (each input's first: the PubMed record for a PMID), then of the supplement and registry lookups, in parallel: the ID converter when the PMCID is unknown, PMC, figshare, DataCite and Crossref.
  const lookups = ["idconv", "eutils", "figshare", "datacite", "crossref"];
  const hits: [string, string, string[]][] = [
    ["DOI", "10.1234/LIB", lookups],
    ["URL", "http://journal.org/article/lib/", lookups],
    ["PMID", "12345", ["eutils", ...lookups.slice(1)]],
    ["PMCID", "PMC99", ["idconv", ...lookups.slice(1)]],
    ["URL of a page with the DOI in its meta tags", "https://mirror.org/lib", ["mirror.org", ...lookups]],
  ];
  for (const [kind, input, apis] of hits)
    test(`a ${kind} of a library item reads the item, with its annotations and its other files as supplements`, async () => {
      const result = await webFetch(input, fetchOptions());
      assert.equal(result.doc.copy, `Zotero library (item ${lib.key(id)})`);
      assert.equal(result.doc.step, "Zotero library");
      assert.equal(result.doc.url, "https://journal.org/article/lib");
      assert.match(result.text?.content ?? "", /Library text\.\n\n## Zotero annotations\n\n- p\. 1, highlight: “Marked”\n$/);
      const found = requests.map((url) => apis.find((api) => url.includes(api)));
      assert.equal(found[0], apis[0]);
      assert.deepEqual(found.slice(1).toSorted(), apis.slice(1).toSorted());
      const path = join(lib.dir, "storage", lib.key(data), "Data S1.csv");
      assert.deepEqual(result.doc.supplements, [{ name: "Data S1.csv", target: path, label: "Table S1", type: "text/csv", source: "Zotero attachment" }]);
      assert.match(resultText(result), new RegExp(`\nSupplementary files:\n- Data S1\\.csv \\(Table S1\\) \\[text/csv, Zotero attachment\\]: ${path}\n`));
    });

  const misses: [string, string, RegExp][] = [
    ["DOI", "10.1234/none", /\/idconv\//],
    ["URL", "https://journal.org/article/none", /^https:\/\/journal\.org\/article\/none$/],
    ["DOI of an item without a file", "10.1234/nofile", /\/idconv\//],
    ["supplement URL with the DOI of an item", "https://journal.org/doi/suppl/10.1234/lib/suppl_file/s1.pdf", /^https:\/\/journal\.org\/doi\/suppl\//],
  ];
  for (const [kind, input, request] of misses)
    test(`a ${kind} not in the library goes to the web`, async () => {
      await assert.rejects(() => webFetch(input, fetchOptions()), /network/);
      assert.match(requests[0], request);
    });

  test("without a library, a DOI goes to the web", async () => {
    await assert.rejects(() => webFetch("10.1234/lib", { dir, convertMs: 60_000, signal: controller.signal }), /network/);
    assert.match(requests[0], /\/idconv\//);
  });
});

describe("webFetch: paper libraries", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-libraries-"));
  const realFetch = globalThis.fetch;
  const filler = "Text of the paper. ".repeat(40);
  const fullHtml = `<html><body><article><h1>Paper</h1>${`<p>${filler}</p>`.repeat(10)}</article></body></html>`;
  const abstractHtml = `<html><body><article><h1>Paper</h1><h2>Abstract</h2><p>${filler}</p></article></body></html>`;
  const fullFile = join(dir, "full.html");
  writeFileSync(fullFile, fullHtml);
  const COPY = "https://pub.org/a";
  const FILE = "https://lab.org/files/a.html";
  let requests: string[];

  /** Replaces `fetch`: OpenAlex lists the publisher copy at COPY when `copy` is given, which serves `copy`; FILE serves the full text; the ID converter, figshare, DataCite and Crossref know nothing; `routes` by URL; else HTTP 404. */
  const serve = (copy?: string, routes: Record<string, string> = {}) => {
    requests = [];
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      requests.push(url);
      const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
      const locations = copy ? [{ is_oa: true, landing_page_url: COPY, version: "publishedVersion", source: { type: "journal" } }] : [];
      const response =
        url in routes
          ? html(routes[url])
          : url === COPY && copy
            ? html(copy)
            : url === FILE
              ? html(fullHtml)
              : url.includes("/idconv/")
                ? new Response(JSON.stringify({ records: [{}] }))
                : url.startsWith("https://api.openalex.org/")
                  ? new Response(JSON.stringify({ locations }))
                  : url.startsWith("https://api.figshare.com/")
                    ? new Response("[]")
                    : url.startsWith("https://api.datacite.org/")
                      ? new Response(JSON.stringify({ data: [], meta: { total: 0 } }))
                      : url.startsWith("https://api.crossref.org/")
                        ? new Response(JSON.stringify({ message: {} }))
                        : new Response("Not found", { status: 404 });
      return Object.defineProperty(response, "url", { value: url });
    };
  };

  /** Returns a library that has every paper it is searched for, with `hit`, and records the keys of each search in `searches`. */
  const library = (name: string, hit: Partial<LibraryHit>, searches: LibraryKeys[] = []): PaperLibrary => ({
    name,
    async find(keys) {
      searches.push(keys);
      return { hit: { title: "", ids: {}, copy: `${name} copy`, ...hit } };
    },
  });
  const options = (...libraries: ConfiguredLibrary[]) => ({ dir, convertMs: 60_000, libraries });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("a first library's file is read instead of the open-access copies", async () => {
    serve(fullHtml);
    const result = await webFetch("10.1234/first", options({ library: library("Lab", { ids: { doi: "10.1234/first" }, file: { target: fullFile, contentType: "text/html" } }), position: "first" }));
    assert.equal(result.doc.copy, "Lab copy");
    assert.equal(result.doc.step, "Lab library");
    assert.equal(result.doc.url, "https://doi.org/10.1234/first");
    assert.ok(!requests.some((url) => url.startsWith("https://api.openalex.org/")), requests.join("\n"));
  });

  test("a fallback library's file is read when the open-access copy holds no full text, and not when it holds the full text", async () => {
    const fallback = { library: library("Lab", { file: { target: FILE, contentType: "" }, pageUrl: "https://pub.org/page" }), position: "fallback" as const };
    serve(abstractHtml);
    const partial = await webFetch("10.1234/fallback", options(fallback));
    assert.equal(partial.doc.copy, "Lab copy");
    assert.equal(partial.doc.step, "plain fetch");
    assert.equal(partial.doc.url, "https://pub.org/page");
    assert.match(partial.doc.notes.join("\n"), /^Copy https:\/\/pub\.org\/a holds no full text/m);
    serve(fullHtml);
    const full = await webFetch("10.1234/fallback", options(fallback));
    assert.match(full.doc.copy ?? "", /at the publisher/);
    assert.ok(!requests.includes(FILE));
  });

  test("a paywalled URL with the DOI in its URL that fails reads a fallback library's file, before the publisher page", async () => {
    serve();
    const result = await webFetch("https://pub.org/doi/10.1234/pay", options({ library: library("Lab", { file: { target: fullFile, contentType: "text/html" } }), position: "fallback" }));
    assert.equal(result.doc.copy, "Lab copy");
    assert.match(result.doc.notes.join("\n"), /^https:\/\/pub\.org\/doi\/10\.1234\/pay failed \(HTTP 404 .*\); read through DOI 10\.1234\/pay\.$/m);
    assert.ok(!requests.includes("https://doi.org/10.1234/pay"), requests.join("\n"));
  });

  test("a paywalled page that loads, with no open-access copy, gives a fallback library's file", async () => {
    const PAGE = "https://pub.org/article";
    serve(undefined, { [PAGE]: `<html><head><meta name="citation_doi" content="10.1234/paid"></head><body><p>Abstract.</p></body></html>` });
    const result = await webFetch(PAGE, options({ library: library("Lab", { file: { target: fullFile, contentType: "text/html" } }), position: "fallback" }));
    assert.equal(result.doc.copy, "Lab copy");
    assert.equal(result.doc.paper?.doi, "10.1234/paid");
  });

  test("a first library's file that fails is read once, with one note, for a page whose DOI is in its URL", async () => {
    const PAGE = "https://pub.org/doi/10.1234/twice";
    serve(undefined, { [PAGE]: `<html><head><meta name="citation_doi" content="10.1234/twice"></head><body><p>Abstract.</p></body></html>` });
    const result = await webFetch(PAGE, options({ library: library("Lab", { file: { target: join(dir, "none.pdf"), contentType: "application/pdf" } }), position: "first" }));
    assert.equal(result.doc.url, PAGE);
    assert.deepEqual(
      result.doc.notes.filter((note) => note.startsWith("Lab copy was not read")).length,
      1,
    );
  });

  test("a fallback file that fails gives a note, and the publisher page is read", async () => {
    serve(undefined, { "https://doi.org/10.1234/gone": abstractHtml });
    const result = await webFetch("10.1234/gone", options({ library: library("Lab", { file: { target: join(dir, "none.pdf"), contentType: "application/pdf" } }), position: "fallback" }));
    assert.equal(result.doc.copy, "publisher page");
    assert.match(result.doc.notes.join("\n"), /^Lab copy was not read: ENOENT/m);
  });

  test("the sections of the libraries are appended to any copy read, except a section bound to a file not read", async () => {
    serve(fullHtml);
    const result = await webFetch(
      "10.1234/sections",
      options(
        { library: library("Bound", { file: { target: fullFile, contentType: "text/html" }, section: "## Bound notes\n\nBound.", fileBound: true }), position: "fallback" },
        { library: library("Curated", { section: "## Curated notes\n\nSee https://github.com/a/b." }), position: "fallback" },
      ),
    );
    assert.match(result.doc.copy ?? "", /at the publisher/);
    assert.match(result.text!.content, /Text of the paper\.\n\n## Curated notes\n\nSee https:\/\/github\.com\/a\/b\.\n$/);
    assert.doesNotMatch(result.text!.content, /Bound notes/);
    // A section that is not bound to the file is not searched for connections.
    assert.deepEqual(result.doc.connections, []);
  });

  test("a section bound to the file read is appended and searched for connections; the sections of other libraries follow", async () => {
    serve(fullHtml);
    const result = await webFetch(
      "10.1234/bound",
      options(
        { library: library("Bound", { file: { target: fullFile, contentType: "text/html" }, section: "## Bound notes\n\nSee https://github.com/a/b.", fileBound: true }), position: "first" },
        { library: library("Curated", { section: "## Curated notes\n\nCurated." }), position: "fallback" },
      ),
    );
    assert.equal(result.doc.copy, "Bound copy");
    assert.match(result.text!.content, /\n\n## Bound notes\n\nSee https:\/\/github\.com\/a\/b\.\n\n## Curated notes\n\nCurated\.\n$/);
    assert.deepEqual(
      result.doc.connections?.map((connection) => connection.url),
      ["https://github.com/a/b"],
    );
  });

  test("the attachments of a library whose file is not read are supplements", async () => {
    serve(fullHtml);
    const attachments = [{ path: "/lab/si.csv", contentType: "text/csv", title: "Table S1" }];
    const result = await webFetch("10.1234/attached", options({ library: library("Lab", { attachments }), position: "fallback" }));
    assert.match(result.doc.copy ?? "", /at the publisher/);
    assert.deepEqual(result.doc.supplements, [{ name: "si.csv", target: "/lab/si.csv", label: "Table S1", type: "text/csv", source: "Lab attachment" }]);
  });

  test("a library whose search throws gives a note, and the fetch goes on", async () => {
    serve(fullHtml);
    const broken: PaperLibrary = {
      name: "Broken",
      find: async () => {
        throw new Error("server down");
      },
    };
    const result = await webFetch("10.1234/broken", options({ library: broken, position: "first" }));
    assert.match(result.doc.copy ?? "", /at the publisher/);
    assert.deepEqual(
      result.doc.notes.filter((note) => note.includes("Broken")),
      ["Broken library lookup failed: server down"],
    );
  });

  test("the libraries are searched once for the same keys, and a note is given once", async () => {
    serve(abstractHtml);
    const searches: LibraryKeys[] = [];
    const noted: PaperLibrary = {
      name: "Lab",
      async find(keys) {
        searches.push(keys);
        return { note: "Lab note." };
      },
    };
    const result = await webFetch("10.48550/arXiv.2401.01234", options({ library: noted, position: "first" }, { library: library("Other", {}), position: "fallback" }));
    assert.deepEqual(searches, [{ doi: "10.48550/arXiv.2401.01234", arxiv: "2401.01234" }]);
    assert.deepEqual(
      result.doc.notes.filter((note) => note === "Lab note."),
      ["Lab note."],
    );
  });
});

describe("webFetch: repository URLs", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-repos-"));
  const realFetch = globalThis.fetch;
  const API = "https://api.github.com/repos/o/r";
  const PAGE = "https://github.com/o/r";
  let requests: { url: string; headers: Headers }[];

  /** Replaces `fetch`: the repository request gives `metadata`, the web page gives HTML unless `page` is false, other URLs HTTP 404. */
  const serve = (metadata: () => Response, page = true) => {
    requests = [];
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, headers: new Headers(init?.headers) });
      const response =
        url === API ? metadata() : url === PAGE && page ? new Response(`<html><head><title>o/r</title></head><body><article><h1>o/r</h1><p>${"Readme text. ".repeat(50)}</p></article></body></html>`, { headers: { "content-type": "text/html" } }) : new Response("Not found", { status: 404 });
      return Object.defineProperty(response, "url", { value: url });
    };
  };
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("a rate limit on the repository request reads the web page with a note, without the token", async () => {
    serve(() => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } }));
    const result = await webFetch(PAGE, { dir, convertMs: 60_000, githubToken: "T" });
    assert.match(result.text!.content, /Readme text\./);
    assert.match(result.doc.notes.join("\n"), /^The repository API failed \(api\.github\.com: HTTP 403 \(rate limit\)\); read the web page instead\.$/m);
    assert.equal(requests.find((r) => r.url === API)?.headers.get("authorization"), "Bearer T");
    const page = requests.filter((r) => r.url === PAGE);
    assert.ok(page.length > 0);
    assert.ok(page.every((r) => !r.headers.has("authorization")));
  });

  test("a 404 on the repository request reads the web page: the URL can be a GitHub page that is no repository", async () => {
    serve(() => new Response("{}", { status: 404 }));
    const result = await webFetch(PAGE, { dir, convertMs: 60_000, githubToken: "T" });
    assert.match(result.text!.content, /Readme text\./);
    assert.match(result.doc.notes.join("\n"), /^GitHub has no repository o\/r, or it is private: .*; read the web page instead\.$/m);
  });

  test("a 404 on the repository request and a failed web page is an error that says whether a token was sent", async () => {
    serve(() => new Response("{}", { status: 404 }), false);
    await assert.rejects(() => webFetch(PAGE, { dir, convertMs: 60_000, githubToken: "T" }), /GitHub has no repository o\/r, or it is private: the token of `gh auth token` was sent.*\nThe web page failed too: .*HTTP 404/);
    await assert.rejects(() => webFetch(PAGE, { dir, convertMs: 60_000 }), /or it is private: no token was sent/);
  });
});

describe("webFetch: the other format of a paper", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-formats-"));
  const lib = zoteroLibrary();
  const realFetch = globalThis.fetch;
  // paper.pdf, then the body sections "Rate constants" and "Arrhenius equation" with a full text.
  const pdf = readFileSync(join(import.meta.dirname, "..", "documents", "fixtures", "full-paper.pdf"));
  // A PDF of a section without full text.
  const shortPdf = readFileSync(join(import.meta.dirname, "..", "documents", "fixtures", "paper.pdf"));
  // A PDF of one empty page: no text layer, no image.
  const blankPdf = Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );
  const filler = "Text of the paper. ".repeat(40);
  const paragraphs = `<p>${filler}</p>`.repeat(4);
  // The body sections "Rate constants" and "Arrhenius equation" occur in the text of the PDFs.
  const fullPage = (head = "") =>
    `<html><head><title>Rate constants of two variants</title>${head}</head><body><article><h1>Rate constants of two variants</h1><h2>Rate constants</h2>${paragraphs}<h2>Arrhenius equation</h2>${paragraphs}</article></body></html>`;
  const abstractPage = (head = "") => `<html><head><title>Rate constants of two variants</title>${head}</head><body><article><h1>Rate constants of two variants</h1><h2>Abstract</h2><p>${filler}</p></article></body></html>`;
  const jats = (manuscript = false, sections = ["Rate constants", "Arrhenius equation"]) =>
    `<pmc-articleset><article><front><article-meta>${manuscript ? '<article-id pub-id-type="manuscript-id">M1</article-id>' : ""}<title-group><article-title>Rate constants of two variants</article-title></title-group></article-meta></front><body>${sections.map((title) => `<sec><title>${title}</title>${paragraphs}</sec>`).join("")}</body></article></pmc-articleset>`;
  const PAGE = "https://pub.org/a";
  const PDF = "https://pub.org/a.pdf";
  const meta = (pdfUrl = PDF) => `<meta name="citation_doi" content="10.1234/fmt"><meta name="citation_pdf_url" content="${pdfUrl}">`;
  const BUCKET = "https://pmc-oa-opendata.s3.amazonaws.com";
  let requests: string[];

  /** Replaces `fetch`: `routes` by URL, or by URL prefix for a key that ends in `/` or `?`; the ID converter with `pmcid`, OpenAlex with the publisher copy at PAGE, figshare with no files, else HTTP 404. */
  const serve = (routes: Record<string, () => Response>, pmcid?: string) => {
    requests = [];
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      requests.push(url);
      const route = routes[url] ?? Object.entries(routes).find(([prefix]) => /[/?]$/.test(prefix) && url.startsWith(prefix))?.[1];
      const response = route
        ? route()
        : url.includes("/idconv/")
          ? new Response(JSON.stringify({ records: [pmcid ? { pmcid } : {}] }))
          : url.startsWith("https://api.openalex.org/")
            ? new Response(JSON.stringify({ locations: [{ is_oa: true, landing_page_url: PAGE, version: "publishedVersion", source: { type: "journal" } }] }))
            : url.startsWith("https://api.figshare.com/")
              ? new Response("[]")
              : new Response("Not found", { status: 404 });
      return Object.defineProperty(response, "url", { value: url });
    };
  };
  const html = (body: string) => () => new Response(body, { headers: { "content-type": "text/html" } });
  const pdfResponse = (body: Buffer<ArrayBuffer>) => () => new Response(body, { headers: { "content-type": "application/pdf" } });
  const xml = (body: string) => () => new Response(body);
  const options = { dir, convertMs: 60_000 };
  const libraryOptions = { ...options, libraries: [{ library: zotero(lib.dir), position: "first" as const }] };
  const storage = (id: number, file: string) => join(lib.dir, "storage", lib.key(id), file);

  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(() => {
    lib.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("a Zotero PDF gets its full-text snapshot, which is no longer a supplement", async () => {
    const id = lib.item({ title: "Snapshot paper", DOI: "10.1234/snap" });
    const main = lib.attachment(id, { content: pdf });
    lib.annotation(main, { pageIndex: 0, text: "Marked" });
    const snapshot = lib.attachment(id, { contentType: "text/html", file: "snapshot.html", content: fullPage() });
    lib.attachment(id, { contentType: "text/csv", file: "data.csv", content: "x\n1\n" });
    serve({});
    const result = await webFetch("10.1234/snap", libraryOptions);
    assert.equal(result.original.kind, "pdf");
    const base = result.text!.path.replace(/\.md$/, "");
    assert.deepEqual({ ...result.other, text: undefined }, {
      kind: "html",
      source: "Zotero attachment",
      original: { path: storage(snapshot, "snapshot.html"), kind: "html", size: Buffer.byteLength(fullPage()) },
      text: undefined,
    });
    assert.equal(result.other?.text?.path, `${base}-html.md`);
    assert.match(readFileSync(`${base}-html.md`, "utf8"), /## Arrhenius equation/);
    assert.match(result.text!.content, /\n\n## Zotero annotations\n\n- p\. 1, highlight: “Marked”\n$/);
    assert.deepEqual(
      result.doc.supplements?.map((supplement) => supplement.name),
      ["data.csv"],
    );
    assert.match(resultText(result), new RegExp(`\nOther format: ${base}-html\\.md \\(html, \\d+ lines, \\d+ kB, Zotero attachment\\)\n`));
  });

  test("an abstract-only snapshot gives a note with its path; each other source tried gives a note", async () => {
    const id = lib.item({ title: "Abstract paper", DOI: "10.1234/abs" });
    lib.attachment(id, { content: pdf });
    const snapshot = lib.attachment(id, { contentType: "text/html", file: "snapshot.html", content: abstractPage() });
    serve({});
    const result = await webFetch("10.1234/abs", libraryOptions);
    assert.equal(result.other, undefined);
    const notes = result.doc.notes.join("\n");
    assert.match(notes, new RegExp(`^Other format: ${storage(snapshot, "snapshot.html")} \\(Zotero attachment\\) holds no full text \\(prose paragraphs: 1\\)\\.$`, "m"));
    assert.match(notes, /^Other format: PMC XML of DOI 10\.1234\/abs \(PMC\) failed: NCBI knows no PMC article of DOI 10\.1234\/abs\.$/m);
    assert.match(notes, /^Other format: https:\/\/doi\.org\/10\.1234\/abs \(doi\.org page\) failed: HTTP 404 /m);
    assert.ok(result.doc.supplements?.some((supplement) => supplement.target === storage(snapshot, "snapshot.html")));
  });

  test("a Zotero PDF without full text looks for no other format", async () => {
    const id = lib.item({ title: "Short paper", DOI: "10.1234/short" });
    lib.attachment(id, { content: shortPdf });
    lib.attachment(id, { contentType: "text/html", file: "snapshot.html", content: fullPage() });
    serve({});
    const result = await webFetch("10.1234/short", libraryOptions);
    assert.equal(result.other, undefined);
    assert.match(result.doc.notes.join("\n"), /^Other format: not looked for, as the main document holds no full text \(prose paragraphs: 0\)\.$/m);
    assert.doesNotMatch(result.doc.notes.join("\n"), /^Other format: .*\(Zotero attachment\)/m);
  });

  test("a Zotero PDF of a paper in PMC gets the PMC XML; an author manuscript is no other format", async () => {
    const id = lib.item({ title: "PMC paper", DOI: "10.1234/pmc" });
    lib.attachment(id, { content: pdf });
    serve({ "https://eutils.ncbi.nlm.nih.gov/": xml(jats()) }, "PMC5");
    const result = await webFetch("10.1234/pmc", libraryOptions);
    assert.equal(result.other?.kind, "jats");
    assert.equal(result.other?.source, "PMC");
    assert.match(readFileSync(result.other!.text!.path, "utf8"), /## Rate constants/);
    serve({ "https://eutils.ncbi.nlm.nih.gov/": xml(jats(true)) }, "PMC5");
    const manuscript = await webFetch("10.1234/pmc", libraryOptions);
    assert.equal(manuscript.other, undefined);
    assert.match(manuscript.doc.notes.join("\n"), /^Other format: PMC XML of DOI 10\.1234\/pmc \(PMC\) is an author manuscript, not the copy read\.$/m);
  });

  test("a PMC article read as XML gets the PDF of the PMC Cloud bucket, with its images", async () => {
    const listing = `<ListBucketResult><Contents><Key>PMC1.1/PMC1.1.pdf</Key><Size>7</Size></Contents></ListBucketResult>`;
    serve({ "https://eutils.ncbi.nlm.nih.gov/": xml(jats()), [`${BUCKET}/?`]: xml(listing), [`${BUCKET}/PMC1.1/PMC1.1.pdf`]: pdfResponse(pdf) });
    const result = await webFetch("PMC1", options);
    const base = result.text!.path.replace(/\.md$/, "");
    assert.equal(result.other?.kind, "pdf");
    assert.equal(result.other?.source, "PMC Cloud bucket");
    assert.equal(result.other?.original.path, `${base}-pdf.pdf`);
    assert.deepEqual(result.other?.images, { dir: `${base}-pdf-images`, count: 2 });
    assert.match(result.other!.text!.content, /^Source: https:\/\/pmc-oa-opendata\.s3\.amazonaws\.com\/PMC1\.1\/PMC1\.1\.pdf\n\n<!-- page 1 -->\n/);
    assert.match(resultText(result), new RegExp(`\nOther format original: ${base}-pdf\\.pdf \\(pdf, \\d+ kB\\)\nOther format images: ${base}-pdf-images \\(2 files\\)\n`));
    assert.match(result.doc.notes.join("\n"), /^Other format: Pages without a text layer, given as page images: 2\.$/m);
  });

  test("a PMC article with a body keeps it as the main document when the bucket PDF shares too few sections", async () => {
    const listing = `<ListBucketResult><Contents><Key>PMC2.1/PMC2.1.pdf</Key><Size>7</Size></Contents></ListBucketResult>`;
    serve({ "https://eutils.ncbi.nlm.nih.gov/": xml(jats(false, ["Results", "Discussion"])), [`${BUCKET}/?`]: xml(listing), [`${BUCKET}/PMC2.1/PMC2.1.pdf`]: pdfResponse(pdf) });
    const result = await webFetch("PMC2", options);
    assert.equal(result.doc.step, "E-utilities (PMC XML)");
    assert.equal(result.other, undefined);
    assert.match(result.doc.notes.join("\n"), /^Other format: PDF of PMC2 \(PMC Cloud bucket\) shares fewer than 2 body-section headings with the main document\.$/m);
  });

  test("a full-text page gets its citation_pdf_url", async () => {
    serve({ [PAGE]: html(fullPage(meta())), [PDF]: pdfResponse(pdf) });
    const result = await webFetch(PAGE, options);
    assert.equal(result.original.kind, "html");
    assert.equal(result.other?.kind, "pdf");
    assert.equal(result.other?.source, "citation_pdf_url");
  });

  test("an abstract-only page with a full PDF gives the PDF as the main document", async () => {
    serve({ [PAGE]: html(abstractPage(meta())), [PDF]: pdfResponse(pdf) });
    const result = await webFetch(PAGE, options);
    assert.equal(result.original.kind, "pdf");
    assert.equal(result.doc.url, PDF);
    assert.equal(result.doc.title, "Rate constants of two variants");
    assert.equal(result.other, undefined);
    assert.match(result.doc.notes.join("\n"), /^https:\/\/pub\.org\/a holds no full text \(prose paragraphs: 1\); the main document is its PDF, https:\/\/pub\.org\/a\.pdf \(citation_pdf_url\)\.$/m);
  });

  test("an abstract-only page keeps its place when its PDF holds no full text either", async () => {
    serve({ [PAGE]: html(abstractPage(meta())), [PDF]: pdfResponse(shortPdf) });
    const result = await webFetch(PAGE, options);
    assert.equal(result.original.kind, "html");
    assert.equal(result.other, undefined);
    assert.match(result.doc.notes.join("\n"), /^Other format: https:\/\/pub\.org\/a\.pdf \(citation_pdf_url\) holds no full text \(prose paragraphs: 0\)\.$/m);
  });

  test("a PDF without letters skips the check", async () => {
    serve({ [PAGE]: html(abstractPage(meta())), [PDF]: pdfResponse(blankPdf) });
    const result = await webFetch(PAGE, options);
    assert.equal(result.original.kind, "html");
    assert.equal(result.other?.kind, "pdf");
  });

  test("a citation_pdf_url that gives HTML is no other format", async () => {
    serve({ [PAGE]: html(fullPage(meta("https://pub.org/login"))), "https://pub.org/login": html("<html><body><p>Log in.</p></body></html>") });
    const result = await webFetch(PAGE, options);
    assert.equal(result.other, undefined);
    assert.match(result.doc.notes.join("\n"), /^Other format: https:\/\/pub\.org\/login \(citation_pdf_url\) is html, not pdf\.$/m);
  });
});

describe("webFetch: the connections of a paper", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-connections-"));
  const lib = zoteroLibrary();
  const realFetch = globalThis.fetch;
  const DOI = "10.1234/conn";
  const json = (value: unknown) => new Response(JSON.stringify(value));
  const dataciteRecord = (doi: string) => ({ id: doi, attributes: { relatedIdentifiers: [{ relationType: "IsSupplementTo", relatedIdentifier: DOI }] } });

  /** Replaces `fetch`: the ID converter knows no PMCID; figshare lists article 222 for the DOI, with one file; DataCite gives `records`; other URLs give HTTP 404. */
  const serve = (records: unknown[]) => {
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      const response = url.includes("/idconv/")
        ? json({ records: [{}] })
        : url === "https://api.figshare.com/v2/articles/search"
          ? json([{ id: 222, resource_doi: DOI }])
          : url === "https://api.figshare.com/v2/articles/222"
            ? json({ files: [{ name: "d.csv", download_url: "https://d/1" }] })
            : url.startsWith("https://api.datacite.org/")
              ? json({ data: records, meta: { total: records.length } })
              : url.startsWith("https://api.openalex.org/")
                ? json({ locations: [] })
                : new Response("Not found", { status: 404 });
      return Object.defineProperty(response, "url", { value: url });
    };
  };
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(() => {
    lib.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("a figshare deposit found by the figshare search and DataCite is listed once, as its files; another deposit in the text stays under Data", async () => {
    const id = lib.item({ title: "Connected paper", DOI });
    lib.attachment(id, { contentType: "text/html", file: "paper.html", content: "<html><body><h2>Data availability</h2><p>Also see 10.6084/m9.figshare.111.</p></body></html>" });
    serve([dataciteRecord("10.6084/m9.figshare.222")]);
    const result = await webFetch(DOI, { dir, libraries: [{ library: zotero(lib.dir), position: "first" as const }], convertMs: 60_000 });
    assert.deepEqual(
      result.doc.connections?.map((connection) => connection.key),
      ["figshare:111"],
    );
    assert.deepEqual(result.doc.depositEvidence, { "222": [{ kind: "registry", source: "DataCite", record: "10.6084/m9.figshare.222" }] });
    assert.match(resultText(result), /\n- d\.csv \[figshare\]: https:\/\/d\/1\n {2}Evidence of this deposit: DataCite: 10\.6084\/m9\.figshare\.222 IsSupplementTo the paper\nData:\n- https:\/\/doi\.org\/10\.6084\/m9\.figshare\.111 \[/);
  });

  test("a failed read of a paper with a DOI lists its registry connections and supplementary files in the error", async () => {
    serve([dataciteRecord("10.5281/zenodo.5")]);
    await assert.rejects(
      () => webFetch("10.1234/conn", { dir, convertMs: 60_000 }),
      /\nConnections of the paper 10\.1234\/conn \(web_fetch reads each one by its URL or path\):\nSupplementary files:\n- d\.csv \[figshare\]: https:\/\/d\/1\nData:\n- https:\/\/zenodo\.org\/records\/5 \[evidence: DataCite: 10\.5281\/zenodo\.5 IsSupplementTo the paper\]/,
    );
  });
});

describe("webFetch: a PMID outside PMC", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-pubmed-"));
  const realFetch = globalThis.fetch;
  const record = (ids = "") =>
    `<?xml version="1.0" ?><PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>777</PMID><Article><Journal><Title>J</Title></Journal><ArticleTitle>A record.</ArticleTitle><Abstract><AbstractText>The abstract.</AbstractText></Abstract></Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="pubmed">777</ArticleId>${ids}</ArticleIdList></PubmedData></PubmedArticle></PubmedArticleSet>`;
  let requests: string[];

  /** Replaces `fetch`: the ID converter knows no PMC article; E-utilities gives `xml` for PubMed; `other` answers other URLs, else HTTP 404. */
  const serve = (xml: string, other?: (url: string) => Promise<Response> | undefined) => {
    requests = [];
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      requests.push(url);
      const response = url.includes("/idconv/")
        ? new Response(JSON.stringify({ records: [{}] }))
        : url.startsWith("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&")
          ? new Response(xml)
          : ((await other?.(url)) ?? new Response("Not found", { status: 404 }));
      return Object.defineProperty(response, "url", { value: url });
    };
  };

  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("a record without PMCID or DOI is read from E-utilities, not the PubMed page", async () => {
    serve(record());
    const result = await webFetch("https://pubmed.ncbi.nlm.nih.gov/777/", { dir, convertMs: 60_000 });
    assert.equal(result.doc.url, "https://pubmed.ncbi.nlm.nih.gov/777/");
    assert.match(result.text!.content, /\n## Abstract\n\nThe abstract\.\n$/);
    assert.ok(!requests.some((url) => url.startsWith("https://pubmed.ncbi.nlm.nih.gov/")));
    // The record is no format that has another format.
    assert.ok(!result.doc.notes.some((note) => note.startsWith("Other format")), result.doc.notes.join("\n"));
  });

  test("a record without DOI is read from a fallback library that has the PMID", async () => {
    serve(record());
    const file = join(dir, "lab.html");
    writeFileSync(file, `<html><body>${"<p>Text of the paper. Text of the paper.</p>".repeat(10)}</body></html>`);
    const lab: PaperLibrary = {
      name: "Lab",
      async find(keys) {
        return keys.pmid === "777" ? { hit: { title: "A record.", ids: { pmid: "777" }, copy: "Lab copy", file: { target: file, contentType: "text/html" } } } : {};
      },
    };
    const result = await webFetch("PMID: 777", { dir, convertMs: 60_000, libraries: [{ library: lab, position: "fallback" }] });
    assert.equal(result.doc.copy, "Lab copy");
    assert.equal(result.doc.paper?.pmid, "777");
  });

  test("the note of a library whose search throws stays when the read through the DOI fails", async () => {
    serve(record('<ArticleId IdType="doi">10.1234/rec</ArticleId>'));
    const broken: PaperLibrary = {
      name: "Broken",
      find: async () => {
        throw new Error("server down");
      },
    };
    const result = await webFetch("PMID: 777", { dir, convertMs: 60_000, libraries: [{ library: broken, position: "fallback" }] });
    assert.equal(result.doc.url, "https://pubmed.ncbi.nlm.nih.gov/777/");
    assert.ok(result.doc.notes.includes("Broken library lookup failed: server down"), result.doc.notes.join("\n"));
  });

  test("a PMID without record is an error that names it", async () => {
    serve('<?xml version="1.0" ?><PubmedArticleSet></PubmedArticleSet>');
    await assert.rejects(() => webFetch("PMID: 777", { dir, convertMs: 60_000 }), /PubMed has no record of PMID 777/);
  });

  test("the PMCID of a record is read from PMC", async () => {
    serve(record('<ArticleId IdType="pmc">PMC55</ArticleId>'));
    await webFetch("PMID: 777", { dir, convertMs: 60_000 }).catch(() => undefined);
    assert.ok(requests.some((url) => url.startsWith("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=55&")), requests.join("\n"));
  });

  test("a record with a DOI is read by its DOI; when that fails, the record is the document, with a note", async () => {
    serve(record('<ArticleId IdType="doi">10.1234/rec</ArticleId>'));
    const result = await webFetch("PMID: 777", { dir, convertMs: 60_000 });
    assert.ok(requests.includes("https://doi.org/10.1234/rec"));
    assert.equal(result.doc.url, "https://pubmed.ncbi.nlm.nih.gov/777/");
    assert.equal(result.doc.paper?.doi, "10.1234/rec");
    assert.match(result.doc.notes.join("\n"), /^Reading DOI 10\.1234\/rec failed, so the document is the PubMed record: HTTP 404 /m);
  });

  test("an abort while the DOI is read is not taken as a failed read", async () => {
    const controller = new AbortController();
    serve(record('<ArticleId IdType="doi">10.1234/rec</ArticleId>'), (url) => {
      if (url !== "https://doi.org/10.1234/rec") return undefined;
      controller.abort();
      return Promise.reject(controller.signal.reason);
    });
    await assert.rejects(() => webFetch("PMID: 777", { dir, convertMs: 60_000, signal: controller.signal }), { name: "AbortError" });
  });
});
