import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { CITATION_CHECKS, citesPaper, type Connection, connectionMentions, listConnections, parseConnection, registryConnections } from "./connections.ts";

const realFetch = globalThis.fetch;

/** Replaces `fetch`: the first route whose key starts the URL gives the response; other URLs give HTTP 404. Returns the requested URLs. */
function serve(routes: Record<string, () => Response>): string[] {
  const requests: string[] = [];
  globalThis.fetch = async (input: string | URL | Request) => {
    const url = String(input);
    requests.push(url);
    const route = Object.entries(routes).find(([prefix]) => url.startsWith(prefix))?.[1];
    return route?.() ?? new Response("Not found", { status: 404 });
  };
  return requests;
}

const json = (value: unknown) => () => new Response(JSON.stringify(value));
const DATACITE = "https://api.datacite.org/dois?";
const CROSSREF = "https://api.crossref.org/works/";

/** Returns a DataCite record of a DOI with relations, each `[relationType, relatedIdentifier]`. */
const record = (doi: string, relations: [string, string][], url = `https://doi.org/${doi}`) => ({
  id: doi,
  attributes: { url, publisher: "Zenodo", relatedIdentifiers: relations.map(([relationType, relatedIdentifier]) => ({ relationType, relatedIdentifier })) },
});

/** Returns the fields of connections that the text and registries decide. */
const facts = (connections: Connection[]) => connections.map(({ kind, key, url, paths, where, mentions, evidence }) => ({ kind, key, url, paths, ...(where ? { where } : {}), mentions, evidence }));

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("parseConnection", () => {
  test("each host's URL forms and the bare DOIs of data hosts", () => {
    const cases: [string, object][] = [
      ["https://github.com/Lab/Tool/tree/main/src", { kind: "code", host: "GitHub", key: "github:lab/tool", url: "https://github.com/Lab/Tool", path: "src" }],
      ["https://archive.softwareheritage.org/swh:1:dir:0123456789ABCDEF0123456789abcdef01234567;origin=https://github.com/o/r", { kind: "code", key: "swh:swh:1:dir:0123456789abcdef0123456789abcdef01234567" }],
      ["https://huggingface.co/spaces/o/demo", { kind: "code", host: "Hugging Face", key: "huggingface:space:o/demo" }],
      ["https://huggingface.co/O/Model/blob/main/config.json", { kind: "model", key: "huggingface:model:o/model", url: "https://huggingface.co/O/Model", path: "config.json", id: "O/Model" }],
      ["https://hf.co/datasets/o/set", { kind: "data", key: "huggingface:dataset:o/set", url: "https://huggingface.co/datasets/o/set", id: "o/set" }],
      ["https://figshare.com/articles/dataset/LocalMapper/25046471/1", { kind: "data", host: "figshare", key: "figshare:25046471" }],
      ["https://springernature.figshare.com/articles/journal_contribution/x/22612870", { key: "figshare:22612870" }],
      ["https://figshare.com/collections/Set/6543210", { key: "figshare:c.6543210" }],
      ["10.6084/m9.figshare.25046471.v1[54", { key: "figshare:25046471", url: "https://doi.org/10.6084/m9.figshare.25046471.v1" }],
      ["https://doi.org/10.6084/M9.FIGSHARE.C.6543210.V2", { key: "figshare:c.6543210" }],
      ["https://zenodo.org/records/1234567/files/data.csv?download=1", { kind: "data", host: "Zenodo", key: "zenodo:1234567", url: "https://zenodo.org/records/1234567", path: "data.csv" }],
      ["https://zenodo.org/record/1234567", { key: "zenodo:1234567" }],
      ["https://zenodo.org/records/1/files/50%.csv", { key: "zenodo:1", path: "50%.csv" }],
      ["10.5281/zenodo.1234567", { key: "zenodo:1234567" }],
      ["https://datadryad.org/stash/dataset/doi:10.5061/dryad.AB12cd", { kind: "data", host: "Dryad", key: "dryad:ab12cd" }],
      ["10.5061/dryad.ab12cd", { key: "dryad:ab12cd" }],
      ["https://osf.io/AB3CD/files/", { kind: "data", host: "OSF", key: "osf:ab3cd", url: "https://osf.io/ab3cd" }],
      ["10.17605/OSF.IO/ab3cd", { key: "osf:ab3cd" }],
      ["https://www.rcsb.org/structure/1abc", { kind: "entry", host: "PDB", key: "entry:pdb", id: "1ABC", url: "https://www.rcsb.org/structure/1ABC" }],
      ["https://www.ebi.ac.uk/pdbe/entry/pdb/2xyz", { key: "entry:pdb", id: "2XYZ" }],
      ["https://files.rcsb.org/download/3DEF.cif", { key: "entry:pdb", id: "3DEF" }],
      ["10.2210/pdb4ghi/pdb", { key: "entry:pdb", id: "4GHI" }],
      ["https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=gse12345", { kind: "entry", host: "GEO", key: "entry:geo", id: "GSE12345" }],
      ["https://www.uniprot.org/uniprotkb/p69905/entry", { kind: "entry", host: "UniProt", key: "entry:uniprot", id: "P69905", url: "https://www.uniprot.org/uniprotkb/P69905" }],
      ["https://rest.uniprot.org/uniprotkb/A0A023GPI8.fasta", { key: "entry:uniprot", id: "A0A023GPI8" }],
    ];
    for (const [text, expected] of cases) assert.partialDeepStrictEqual(parseConnection(text), expected, text);
  });

  test("other URLs and DOIs, and search or non-repository pages, are none", () => {
    const texts = [
      "https://example.com/o/r",
      "https://github.com/topics/protein",
      "https://huggingface.co/docs/transformers",
      "https://huggingface.co/models?search=esm",
      "https://huggingface.co/papers/2401.00001",
      "https://figshare.com/search?q=x",
      "https://ndownloader.figshare.com/files/27546860",
      "https://zenodo.org/search?q=x",
      "https://zenodo.org/communities/x",
      "https://osf.io/preprints/psyarxiv/ab3cd",
      "https://osf.io/login",
      "https://www.ncbi.nlm.nih.gov/geo/",
      "https://www.rcsb.org/search",
      "https://www.uniprot.org/help/about",
      "10.1038/s41467-024-46364-y",
      "ftp://ftp.ebi.ac.uk/pub/x",
    ];
    for (const text of texts) assert.equal(parseConnection(text), undefined, text);
  });
});

describe("connectionMentions", () => {
  const repositories = (markdown: string) => connectionMentions(markdown).map(({ url, paths, where, mentions }) => ({ url, paths, ...(where ? { where } : {}), mentions }));

  test("groups the forms of one repository, in order of first appearance, with the heading above it", () => {
    const markdown = [
      "# Abstract",
      "Code: github.com/Lab/Tool.",
      "## Methods",
      "We compare with https://gitlab.com/g/sub/base (see [https://github.com/lab/tool](https://github.com/lab/tool)).",
      "Scripts: <https://www.github.com/LAB/tool.git>, http://github.com/lab/tool/tree/main/scripts and https://github.com/lab/tool/blob/v1/src/model.py;",
      "```",
      "git clone https://github.com/other/repo",
      "```",
      "Docs at https://lab.github.io/tool and https://github.com/lab/tool/issues/3, api.github.com/repos/x/y.",
    ].join("\n");
    assert.deepEqual(repositories(markdown), [
      { url: "https://github.com/Lab/Tool", paths: ["scripts", "src/model.py"], where: "Abstract", mentions: 5 },
      { url: "https://gitlab.com/g/sub/base", paths: [], where: "Methods", mentions: 1 },
    ]);
  });

  test("a link is one mention of each repository in its text and URL; PDF text gives the page", () => {
    const markdown = [
      "<!-- page 1 -->",
      "text",
      "<!-- page 12 -->",
      "[our code](https://codeberg.org/a/b) and [**gitlab.com/c/d**](https://gitlab.com/c/d/)",
      "[see github.com/e/f](https://github.com/e/f/tree/main/x) *https://github.com/e/f* [github.com/g/h](https://github.com/g/h.git)",
    ].join("\n");
    assert.deepEqual(repositories(markdown), [
      { url: "https://codeberg.org/a/b", paths: [], where: "page 12", mentions: 1 },
      { url: "https://gitlab.com/c/d", paths: [], where: "page 12", mentions: 1 },
      { url: "https://github.com/e/f", paths: ["x"], where: "page 12", mentions: 2 },
      { url: "https://github.com/g/h", paths: [], where: "page 12", mentions: 1 },
    ]);
  });

  test("markdown escapes, quotes and braces are not part of a URL; any host ignores case", () => {
    const markdown = [
      "## **Code availability**",
      "Code: https://github.com/a/my\\_tool and “https://gitlab.com/Grp/Proj”, see 'codeberg.org/c/d' {https://gitlab.com/grp/proj}.",
    ].join("\n");
    assert.deepEqual(repositories(markdown), [
      { url: "https://github.com/a/my_tool", paths: [], where: "Code availability", mentions: 1 },
      { url: "https://gitlab.com/Grp/Proj", paths: [], where: "Code availability", mentions: 2 },
      { url: "https://codeberg.org/c/d", paths: [], where: "Code availability", mentions: 1 },
    ]);
  });

  test("before any heading or page, no place", () => {
    assert.deepEqual(repositories("See https://github.com/a/b"), [{ url: "https://github.com/a/b", paths: [], mentions: 1 }]);
  });

  test("database entries group per database; a mention under an availability heading that is not the first gives section evidence", () => {
    const markdown = [
      "## Introduction",
      "We build on https://github.com/o/r and https://www.rcsb.org/structure/1abc.",
      "<!-- page 9 -->",
      "## Data availability",
      "Structures: https://www.rcsb.org/structure/1ABC, https://www.ebi.ac.uk/pdbe/entry/pdb/2xyz.",
      "Deposit: (10.6084/m9.figshare.25046471.v1\\[54\\]); code https://github.com/O/R.",
      "## Code Availability",
      "https://github.com/o/r",
    ].join("\n");
    const connections = connectionMentions(markdown);
    assert.deepEqual(facts(connections), [
      {
        kind: "code",
        key: "github:o/r",
        url: "https://github.com/o/r",
        paths: [],
        where: "Introduction",
        mentions: 3,
        evidence: [
          { kind: "section", heading: "Data availability" },
          { kind: "section", heading: "Code Availability" },
        ],
      },
      { kind: "entry", key: "entry:pdb", url: "https://www.rcsb.org/structure/<ID>", paths: [], where: "Introduction", mentions: 3, evidence: [{ kind: "section", heading: "Data availability" }] },
      { kind: "data", key: "figshare:25046471", url: "https://doi.org/10.6084/m9.figshare.25046471.v1", paths: [], where: "Data availability", mentions: 1, evidence: [{ kind: "section", heading: "Data availability" }] },
    ]);
    assert.deepEqual(connections[1].entries, ["1ABC", "2XYZ"]);
  });
});

describe("registryConnections", () => {
  const DOI = "10.1234/Paper";

  test("keeps DataCite records that are IsSupplementTo the DOI; folds versions; adds Crossref's is-supplemented-by", async () => {
    const requests = serve({
      [DATACITE]: json({
        meta: { total: 4 },
        data: [
          record("10.5281/zenodo.11", [
            ["IsSupplementTo", "https://doi.org/10.1234/paper"],
            ["IsVersionOf", "10.5281/zenodo.10"],
          ]),
          record("10.5281/zenodo.12", [
            ["IsVersionOf", "10.5281/zenodo.10"],
            ["IsSupplementTo", "10.1234/PAPER"],
          ]),
          record("10.5281/zenodo.20", [
            ["IsSupplementTo", "10.1234/other"],
            ["References", "10.1234/paper"],
          ]),
          record("10.25345/c5x", [["IsSupplementTo", "10.1234/paper"]], "https://massive.ucsd.edu/x"),
        ],
      }),
      [CROSSREF]: json({ message: { relation: { "is-supplemented-by": [{ "id-type": "doi", id: "10.6084/m9.figshare.7" }] } } }),
    });
    const { connections, notes } = await registryConnections(DOI, {});
    assert.deepEqual(notes, []);
    assert.deepEqual(facts(connections), [
      {
        kind: "data",
        key: "zenodo:10",
        url: "https://zenodo.org/records/10",
        paths: [],
        mentions: 0,
        evidence: [
          { kind: "registry", source: "DataCite", record: "10.5281/zenodo.11" },
          { kind: "registry", source: "DataCite", record: "10.5281/zenodo.12" },
        ],
      },
      { kind: "data", key: "doi:10.25345/c5x", url: "https://doi.org/10.25345/c5x", paths: [], mentions: 0, evidence: [{ kind: "registry", source: "DataCite", record: "10.25345/c5x" }] },
      { kind: "data", key: "figshare:7", url: "https://doi.org/10.6084/m9.figshare.7", paths: [], mentions: 0, evidence: [{ kind: "registry", source: "Crossref", record: "10.6084/m9.figshare.7" }] },
    ]);
    const query = new URL(requests.find((url) => url.startsWith(DATACITE))!).searchParams;
    assert.equal(query.get("query"), 'relatedIdentifiers.relationType:IsSupplementTo AND relatedIdentifiers.relatedIdentifier:"10.1234/Paper"');
    assert.equal(query.get("page[size]"), "1000");
    assert.ok(requests.includes(`${CROSSREF}10.1234%2FPaper`), requests.join("\n"));
  });

  test("more DataCite records than one page gives a note; a failed registry gives a note", async () => {
    serve({ [DATACITE]: json({ meta: { total: 1500 }, data: [] }), [CROSSREF]: () => new Response("", { status: 500 }) });
    const { connections, notes } = await registryConnections(DOI, {});
    assert.deepEqual(connections, []);
    assert.deepEqual(notes, ["DataCite lists 1500 records that may relate to 10.1234/Paper; only the first 1000 were checked.", "Crossref lookup failed: api.crossref.org: HTTP 500"]);
  });
});

describe("citesPaper", () => {
  const connection = (url: string, kind: Connection["kind"]): Connection => ({ ...parseConnection(url)!, kind, paths: [], entries: [], mentions: 1, evidence: [] });

  test("a CITATION.cff that holds the DOI; one request, and none for its absence", async () => {
    const requests = serve({ "https://api.github.com/repos/o/r/contents/CITATION.cff?ref=HEAD": () => new Response("doi: 10.1234/PAPER\n") });
    assert.deepEqual(await citesPaper(connection("https://github.com/o/r", "code"), "10.1234/paper", {}), { kind: "citation", source: "CITATION.cff" });
    assert.equal(requests.length, 1);
    assert.equal(await citesPaper(connection("https://github.com/o/none", "code"), "10.1234/paper", {}), undefined);
    assert.equal(requests.length, 2);
  });

  test("a CITATION.cff cites the DOI as a doi.org URL, not as the start of a longer DOI", async () => {
    const cff = (text: string) => serve({ "https://api.github.com/repos/o/r/contents/CITATION.cff": () => new Response(text) });
    cff("url: https://doi.org/10.1234/paper.\n");
    assert.ok(await citesPaper(connection("https://github.com/o/r", "code"), "10.1234/paper", {}));
    for (const text of ["doi: 10.1234/paper2", "doi: 10.1234/paper.v2", "doi: 10.1234/paper/sub"]) {
      cff(text);
      assert.equal(await citesPaper(connection("https://github.com/o/r", "code"), "10.1234/paper", {}), undefined, text);
    }
  });

  test("a Hugging Face model with the arXiv tag of a 10.48550/arXiv DOI; other hosts make no request", async () => {
    const requests = serve({ "https://huggingface.co/api/models/o/m": json({ tags: ["license:mit", "arxiv:2401.00001"] }) });
    assert.deepEqual(await citesPaper(connection("https://huggingface.co/o/m", "model"), "10.48550/arXiv.2401.00001", {}), { kind: "citation", source: "Hugging Face tag arxiv:2401.00001" });
    assert.equal(await citesPaper(connection("https://zenodo.org/records/1", "data"), "10.48550/arXiv.2401.00001", {}), undefined);
    assert.deepEqual(requests, ["https://huggingface.co/api/models/o/m"]);
  });
});

describe("listConnections", () => {
  const DOI = "10.1234/paper";

  test("a registry record merges into the text mention of its deposit; a CITATION.cff with the DOI adds citation evidence", async () => {
    serve({
      [DATACITE]: json({ meta: { total: 1 }, data: [record("10.5281/zenodo.5", [["IsSupplementTo", DOI]])] }),
      "https://api.github.com/repos/o/r/contents/CITATION.cff": () => new Response(`doi: ${DOI}`),
    });
    const markdown = "# Code availability\nhttps://github.com/o/r and https://zenodo.org/records/5";
    const { connections, notes } = await listConnections(markdown, { doi: DOI }, {});
    assert.deepEqual(notes, []);
    assert.deepEqual(
      connections.map(({ key, evidence }) => ({ key, evidence })),
      [
        {
          key: "github:o/r",
          evidence: [
            { kind: "section", heading: "Code availability" },
            { kind: "citation", source: "CITATION.cff" },
          ],
        },
        {
          key: "zenodo:5",
          evidence: [
            { kind: "section", heading: "Code availability" },
            { kind: "registry", source: "DataCite", record: "10.5281/zenodo.5" },
          ],
        },
      ],
    );
  });

  test("a registry record of a version merges into the text mention of that version", async () => {
    serve({ [DATACITE]: json({ meta: { total: 1 }, data: [record("10.5281/zenodo.11", [["IsSupplementTo", DOI], ["IsVersionOf", "10.5281/zenodo.10"]])] }) });
    const { connections } = await listConnections("Data: 10.5281/zenodo.11", { doi: DOI }, {});
    assert.deepEqual(
      connections.map(({ key, mentions, evidence }) => ({ key, mentions, evidence })),
      [{ key: "zenodo:11", mentions: 1, evidence: [{ kind: "registry", source: "DataCite", record: "10.5281/zenodo.11" }] }],
    );
  });

  test(`at most ${CITATION_CHECKS} checks, those with evidence first; a failed registry gives a note`, async () => {
    const requests = serve({ [DATACITE]: () => new Response("", { status: 503 }) });
    const repositories = Array.from({ length: CITATION_CHECKS + 2 }, (_, i) => `https://github.com/o/r${i}`);
    const markdown = ["# Introduction", ...repositories.slice(1), "# Code availability", repositories[0]].join("\n");
    const { notes } = await listConnections(markdown, { doi: DOI }, {});
    const checked = requests.filter((url) => url.startsWith("https://api.github.com/")).map((url) => url.match(/\/(r\d+)\//)![1]);
    assert.deepEqual(checked, ["r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7"]);
    assert.deepEqual(notes, ["DataCite lookup failed: api.datacite.org: HTTP 503"]);
  });

  test("without a DOI, text mentions only, and no request", async () => {
    const requests = serve({});
    const { connections } = await listConnections("https://github.com/o/r", { pmcid: "PMC1" }, {});
    assert.equal(connections.length, 1);
    assert.deepEqual(requests, []);
  });
});
