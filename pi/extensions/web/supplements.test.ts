import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { bucketPdf, figshareSupplements, jatsSupplements, listSupplements, pageSupplements, pmcSupplements, supplementName } from "./supplements.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", "supplements", name), "utf8");
const jats = fixture("PMC8371605.xml");
const BUCKET = "https://pmc-oa-opendata.s3.amazonaws.com";
const ACS_DOI = "10.1021/acs.jcim.1c00201";
const realFetch = globalThis.fetch;

type Route = (url: string, init?: RequestInit) => Response | undefined;

/** Replaces `fetch` with routes: the first response a route returns, else HTTP 404. Returns the requested URLs. */
function serve(...routes: Route[]): string[] {
  const requests: string[] = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push(url);
    return routes.map((route) => route(url, init)).find(Boolean) ?? new Response("Not found", { status: 404 });
  };
  return requests;
}

/** figshare with the fixtures of the ACS paper. Its search ignores the case of the DOI. */
const figshare: Route = (url, init) => {
  if (url === "https://api.figshare.com/v2/articles/search") {
    const { resource_doi } = JSON.parse(String(init?.body));
    return new Response(resource_doi.toLowerCase() === ACS_DOI ? fixture("figshare-search.json") : "[]");
  }
  const id = url.match(/^https:\/\/api\.figshare\.com\/v2\/articles\/(\d+)$/)?.[1];
  return id ? new Response(fixture(`figshare-${id}.json`)) : undefined;
};

/** PMC with the fixtures of PMC8371605. */
const pmc: Route = (url) => {
  if (url.startsWith("https://eutils.ncbi.nlm.nih.gov/")) return new Response(jats);
  if (url === `${BUCKET}/?list-type=2&prefix=PMC8371605.`) return new Response(fixture("PMC8371605-bucket.xml"));
  return undefined;
};

const ACS_FILES = [
  {
    name: "ci1c00201_si_002.xlsx",
    target: "https://ndownloader.figshare.com/files/27546860",
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: 232753,
    license: "CC BY-NC 4.0",
    source: "figshare",
    figshareItem: 14410457,
  },
  {
    name: "ci1c00201_si_001.pdf",
    target: "https://ndownloader.figshare.com/files/27546857",
    type: "application/pdf",
    size: 1137436,
    license: "CC BY-NC 4.0",
    source: "figshare",
    figshareItem: 14410454,
  },
];

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("figshareSupplements", () => {
  test("the files of the items of the DOI, with download URL, MIME type, size and licence", async () => {
    serve(figshare);
    assert.deepEqual(await figshareSupplements(ACS_DOI.toUpperCase()), ACS_FILES);
  });

  test("only items whose resource_doi is the DOI; no link-only files", async () => {
    serve((url) => {
      if (url.endsWith("/search")) return new Response(JSON.stringify([{ id: 1, resource_doi: "10.1/A" }, { id: 2, resource_doi: "10.1/other" }, { id: 3, resource_doi: null }]));
      if (url.endsWith("/articles/1"))
        return new Response(JSON.stringify({ files: [{ name: "a.csv", download_url: "https://d/1" }, { name: "link", download_url: "https://d/2", is_link_only: true }] }));
      return new Response("{}", { status: 500 });
    });
    assert.deepEqual(await figshareSupplements("10.1/a"), [{ name: "a.csv", target: "https://d/1", source: "figshare", figshareItem: 1 }]);
  });
});

describe("jatsSupplements", () => {
  test("href, label and the caption, shortened", () => {
    const entries = jatsSupplements(jats);
    assert.deepEqual(
      entries.map((entry) => entry.href),
      [1, 2, 3, 4, 5, 6].map((n) => `41586_2021_3819_MOESM${n}_ESM.${n <= 2 ? "pdf" : "mp4"}`),
    );
    assert.equal(entries[0].label, "Supplementary Information");
    assert.equal(entries[0].caption, "Description of the method details of the AlphaFold system, model, and analysis, including data pipeline, datasets, …");
    assert.deepEqual(entries[1], { href: "41586_2021_3819_MOESM2_ESM.pdf", caption: "Reporting Summary" });
  });

  test("the caption title before its text; the href of the element itself without media", () => {
    const xml = `<article xmlns:xlink="http://www.w3.org/1999/xlink"><supplementary-material xlink:href="s1.zip"><caption><title>Data S1</title><p>All data.</p></caption></supplementary-material><supplementary-material><label>No file</label></supplementary-material></article>`;
    assert.deepEqual(jatsSupplements(xml), [{ href: "s1.zip", caption: "Data S1" }]);
  });
});

describe("pmcSupplements", () => {
  test("the JATS files at the bucket under the version of the XML, with sizes", async () => {
    serve(pmc);
    const { supplements, notes } = await pmcSupplements("PMC8371605", undefined, {});
    assert.deepEqual(notes, []);
    assert.equal(supplements.length, 6);
    assert.deepEqual(supplements[1], {
      name: "41586_2021_3819_MOESM2_ESM.pdf",
      target: `${BUCKET}/PMC8371605.2/41586_2021_3819_MOESM2_ESM.pdf`,
      size: 64711,
      label: "Reporting Summary",
      source: "PMC",
    });
    assert.deepEqual(
      supplements.map((supplement) => supplement.size),
      [7675600, 64711, 4057322, 10269391, 3070802, 4782539],
    );
    assert.equal(supplements[2].label, "Supplementary Video 1: Video of the intermediate structure trajectory of the CASP14 target T1024 (LmrP) A two-domain target (408 residues). …");
  });

  const xml = `<article xmlns:xlink="http://www.w3.org/1999/xlink"><supplementary-material><media xlink:href="a.pdf"/></supplementary-material><supplementary-material><media xlink:href="b.pdf"/></supplementary-material></article>`;
  const binUrl = (name: string) => ({ name, target: `https://pmc.ncbi.nlm.nih.gov/articles/PMC1/bin/${name}`, mayBeBlocked: true, source: "PMC" });

  test("without pmcid-ver the highest version; a file not in the bucket gets its PMC URL", async () => {
    const listing = (keys: string[]) => `<ListBucketResult>${keys.map((key) => `<Contents><Key>${key}</Key><Size>7</Size></Contents>`).join("")}</ListBucketResult>`;
    const requests = serve((url) => (url.startsWith(BUCKET) ? new Response(listing(["PMC1.2/a.pdf", "PMC1.10/a.pdf", "PMC1.9/a.pdf"])) : undefined));
    assert.deepEqual(await pmcSupplements("PMC1", xml, {}), {
      supplements: [{ name: "a.pdf", target: `${BUCKET}/PMC1.10/a.pdf`, size: 7, source: "PMC" }, binUrl("b.pdf")],
      notes: [],
    });
    assert.deepEqual(requests, [`${BUCKET}/?list-type=2&prefix=PMC1.`]);
  });

  test("no supplementary material: no bucket request", async () => {
    const requests = serve();
    assert.deepEqual(await pmcSupplements("PMC1", "<article/>", {}), { supplements: [], notes: [] });
    assert.deepEqual(requests, []);
  });

  test("a failed bucket listing: every file gets its PMC URL, with a note", async () => {
    serve((url) => (url.startsWith(BUCKET) ? new Response("", { status: 503 }) : undefined));
    assert.deepEqual(await pmcSupplements("PMC1", xml, {}), {
      supplements: [binUrl("a.pdf"), binUrl("b.pdf")],
      notes: ["PMC Cloud bucket listing failed, so the PMC supplements have their PMC site URLs: PMC Cloud bucket: HTTP 503"],
    });
  });
});

describe("bucketPdf", () => {
  test("the PDF of the version of the XML", async () => {
    serve(pmc);
    assert.equal(await bucketPdf("PMC8371605", jats, {}), `${BUCKET}/PMC8371605.2/PMC8371605.2.pdf`);
  });

  test("none when the bucket has no PDF of the version", async () => {
    serve((url) => (url.startsWith(BUCKET) ? new Response("<ListBucketResult><Contents><Key>PMC1.1/a.jpg</Key><Size>7</Size></Contents></ListBucketResult>") : undefined));
    assert.equal(await bucketPdf("PMC1", "<article/>", {}), undefined);
  });
});

describe("pageSupplements", () => {
  test("supplement links resolved against <base>, once each, with the link text", () => {
    const html = `<html><head><base href="https://pubs.acs.org/"></head><body>
            <a href="doi/suppl/10.1021/acs.jcim.1c00201/suppl_file/ci1c00201_si_001.pdf">Supporting  Information</a>
            <a href="/doi/suppl/10.1021/acs.jcim.1c00201/suppl_file/ci1c00201_si_001.pdf#page=2">PDF</a>
            <a href="https://onlinelibrary.wiley.com/action/downloadSupplement?doi=10.1002%2Fpro.4&amp;file=pro4-sup-0001.docx"></a>
            <a href="https://journals.plos.org/plosone/article/file?type=supplementary&amp;id=10.1371/journal.pone.0013397.s001">S1 Table</a>
            <a href="/doi/10.1021/acs.jcim.1c00201">Article</a>
            <a href="http://[bad">bad</a>
        </body></html>`;
    assert.deepEqual(pageSupplements(html, "https://pubs.acs.org/doi/10.1021/acs.jcim.1c00201"), [
      {
        name: "ci1c00201_si_001.pdf",
        target: "https://pubs.acs.org/doi/suppl/10.1021/acs.jcim.1c00201/suppl_file/ci1c00201_si_001.pdf",
        label: "Supporting Information",
        source: "web page",
      },
      { name: "pro4-sup-0001.docx", target: "https://onlinelibrary.wiley.com/action/downloadSupplement?doi=10.1002%2Fpro.4&file=pro4-sup-0001.docx", source: "web page" },
      {
        name: "https://journals.plos.org/plosone/article/file?type=supplementary&id=10.1371/journal.pone.0013397.s001",
        target: "https://journals.plos.org/plosone/article/file?type=supplementary&id=10.1371/journal.pone.0013397.s001",
        label: "S1 Table",
        source: "web page",
      },
    ]);
  });

  test("supplementName", () => {
    assert.equal(supplementName("https://static-content.springer.com/esm/art%3A10.1038%2Fx/MediaObjects/41586_2021_3819_MOESM1_ESM.pdf"), "41586_2021_3819_MOESM1_ESM.pdf");
    assert.equal(supplementName("https://x.org/action/downloadSupplement?file=a%20b.pdf"), "a b.pdf");
  });
});

describe("listSupplements", () => {
  let requests: string[];
  // The ID converter knows a PMCID for the ACS DOI, to merge PMC and figshare.
  const idconv: Route = (url) => (url.includes("/idconv/") ? new Response(JSON.stringify({ records: [{ pmcid: "PMC8371605" }] })) : undefined);
  beforeEach(() => {
    requests = serve(idconv, pmc, figshare);
  });

  test("library attachments, PMC, figshare, then the page; a name already listed is left out, ignoring case", async () => {
    const html = `<a href="https://pubs.acs.org/doi/suppl/x/suppl_file/CI1C00201_SI_002.XLSX">dup</a><a href="https://pubs.acs.org/doi/suppl/x/suppl_file/page.pdf">new</a>`;
    const attachments = [{ path: "/z/41586_2021_3819_MOESM1_ESM.pdf", contentType: "application/pdf", title: "SI" }];
    const { supplements, notes } = await listSupplements({ doi: ACS_DOI }, { attachments: [{ library: "Zotero", files: attachments }], html, pageUrl: "https://pubs.acs.org/doi/x" }, {});
    assert.deepEqual(notes, []);
    assert.deepEqual(
      supplements.map((supplement) => `${supplement.source}: ${supplement.name}`),
      [
        "Zotero attachment: 41586_2021_3819_MOESM1_ESM.pdf",
        ...[2, 3, 4, 5, 6].map((n) => `PMC: 41586_2021_3819_MOESM${n}_ESM.${n === 2 ? "pdf" : "mp4"}`),
        "figshare: ci1c00201_si_002.xlsx",
        "figshare: ci1c00201_si_001.pdf",
        "web page: page.pdf",
      ],
    );
    assert.equal(requests.filter((url) => url.includes("/idconv/")).length, 1);
  });

  test("a known PMCID skips the ID converter; the JATS given is used", async () => {
    await listSupplements({ pmcid: "PMC8371605" }, { jats }, {});
    assert.deepEqual(requests, [`${BUCKET}/?list-type=2&prefix=PMC8371605.`]);
  });

  test("o1: the ACS paper lists its figshare files", async () => {
    serve(figshare);
    const { supplements, notes } = await listSupplements({ doi: ACS_DOI }, {}, {});
    assert.deepEqual(supplements, ACS_FILES);
    assert.deepEqual(notes, []);
  });

  test("a failed source gives a note, the others still list", async () => {
    serve(idconv, figshare, (url) => (url.startsWith("https://eutils") ? new Response("", { status: 500 }) : undefined));
    const { supplements, notes } = await listSupplements({ doi: ACS_DOI }, {}, {});
    assert.deepEqual(supplements, ACS_FILES);
    assert.deepEqual(notes, ["PMC supplement lookup failed: E-utilities: HTTP 500"]);
  });

  test("an abort rejects", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stop"));
    await assert.rejects(() => listSupplements({ pmcid: "PMC8371605" }, {}, { signal: controller.signal }), /stop/);
  });
});
