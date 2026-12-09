import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { resultText, slug, webFetch, writeImages } from "./fetch.ts";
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

  test("supplementary files after the notes, one line each", () => {
    const supplements = [
      { name: "s1.xlsx", target: "https://d/1", type: "text/csv", size: 2048, license: "CC BY 4.0", source: "figshare" as const },
      { name: "s2.mp4", target: "https://pmc/bin/s2.mp4", label: "Video 1", source: "PMC" as const, mayBeBlocked: true },
    ];
    const text = resultText({ input: "x", original: { ...original, kind: "binary" }, doc: { ...doc, supplements } });
    assert.match(
      text,
      /Note: N1\nSupplementary files \(web_fetch reads each one by its URL or path\):\n- s1\.xlsx \[text\/csv, 2 kB, CC BY 4\.0, figshare\]: https:\/\/d\/1\n- s2\.mp4 \(Video 1\) \[PMC, can be blocked\]: https:\/\/pmc\/bin\/s2\.mp4\nNo markdown/,
    );
  });

  test("code repositories after the supplementary files, one line each", () => {
    const supplements = [{ name: "s1.csv", target: "https://d/1", source: "figshare" as const }];
    const repositories = [
      { url: "https://github.com/a/b", paths: ["src/x.py", "data"], where: "Code availability", mentions: 2 },
      { url: "https://gitlab.com/c/d", paths: [], mentions: 1 },
    ];
    const text = resultText({ input: "x", original: { ...original, kind: "binary" }, doc: { ...doc, supplements, repositories } });
    assert.match(
      text,
      /\]: https:\/\/d\/1\nCode repositories mentioned \(web_fetch reads each one by its URL\):\n- https:\/\/github\.com\/a\/b \[paths: src\/x\.py, data; first in: Code availability; mentions: 2\]\n- https:\/\/gitlab\.com\/c\/d \[mentions: 1\]\nNo markdown/,
    );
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

  // The network: one HTML page; NCBI's ID converter gives the DOI of the request's `ids` when it is a PMID; the indexes know no copy.
  beforeEach(() => {
    requests = [];
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      requests.push(url);
      const ids = new URL(url).searchParams.get("ids");
      const response =
        url === PAGE
          ? new Response("<html><head><title>Page</title></head><body><p>Text.</p></body></html>", { headers: { "content-type": "text/html" } })
          : url.includes("/idconv/")
            ? new Response(JSON.stringify({ records: [ids === "1" ? { doi: "10.1234/../x" } : ids === "2" ? { doi: "10.1234/a:b<c>" } : {}] }))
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
    await assert.rejects(() => webFetch("PMID: 1", options(join(root, "doi"))), /DOI/);
    assert.ok(!requests.some((url) => url.startsWith("https://doi.org/")));
    await assert.rejects(() => webFetch("PMID: 2", options(join(root, "doi"))));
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

  // The network: NCBI's ID converter knows the paper, its PMC XML and figshare list no supplements; every other request aborts the fetch.
  beforeEach(() => {
    requests = [];
    controller = new AbortController();
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      requests.push(url);
      if (url.includes("/idconv/") && !url.includes("nofile")) return new Response(JSON.stringify({ records: [{ pmid: 12345, pmcid: "PMC99", doi: "10.1234/lib" }] }));
      if (url.startsWith("https://eutils.ncbi.nlm.nih.gov/")) return new Response("<pmc-articleset><article/></pmc-articleset>");
      if (url.startsWith("https://api.figshare.com/")) return new Response("[]");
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

  const fetchOptions = () => ({ dir, zoteroDir: lib.dir, convertMs: 60_000, signal: controller.signal });

  // The requests of the read, then of the supplement lookups: the ID converter when the PMCID is unknown, PMC, figshare.
  const lookups = ["eutils", "figshare"];
  const hits: [string, string, string[]][] = [
    ["DOI", "10.1234/LIB", ["idconv", ...lookups]],
    ["URL", "http://journal.org/article/lib/", ["idconv", ...lookups]],
    ["PMID", "12345", ["idconv", ...lookups]],
    ["PMCID", "PMC99", ["idconv", ...lookups]],
    ["URL of a page with the DOI in its meta tags", "https://mirror.org/lib", ["mirror.org", "idconv", ...lookups]],
  ];
  for (const [kind, input, apis] of hits)
    test(`a ${kind} of a library item reads the item, with its annotations and its other files as supplements`, async () => {
      const result = await webFetch(input, fetchOptions());
      assert.equal(result.doc.copy, `Zotero library (item ${lib.key(id)})`);
      assert.equal(result.doc.step, "Zotero library");
      assert.equal(result.doc.url, "https://journal.org/article/lib");
      assert.match(result.text?.content ?? "", /Library text\.\n\n## Zotero annotations\n\n- p\. 1, highlight: “Marked”\n$/);
      assert.deepEqual(
        requests.map((url) => apis.find((api) => url.includes(api))),
        apis,
      );
      const path = join(lib.dir, "storage", lib.key(data), "Data S1.csv");
      assert.deepEqual(result.doc.supplements, [{ name: "Data S1.csv", target: path, label: "Table S1", type: "text/csv", source: "Zotero attachment" }]);
      assert.match(resultText(result), new RegExp(`\nSupplementary files \\(web_fetch reads each one by its URL or path\\):\n- Data S1\\.csv \\(Table S1\\) \\[text/csv, Zotero attachment\\]: ${path}\n`));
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
