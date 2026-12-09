import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { headerMarkdown, type Licence, licenceText, NoRepositoryError, NotFoundError, parseRepositoryUrl, type RepositoryMetadata, readRepository, repositoryMentions, treeMarkdown } from "./repositories.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", "repositories", name), "utf8");
const realFetch = globalThis.fetch;

/** Replaces `fetch` with a table of URL → response; other URLs give HTTP 404. Returns the requests. */
function serve(routes: Record<string, () => Response>): { url: string; headers: Headers }[] {
  const requests: { url: string; headers: Headers }[] = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers) });
    return routes[url]?.() ?? new Response("Not found", { status: 404 });
  };
  return requests;
}

/** Returns a response with the body of a fixture file. */
const file = (name: string, headers?: Record<string, string>) => () => new Response(fixture(name), { headers });

/** Returns the headers in a recorded `.headers` fixture. */
const recordedHeaders = (name: string) => Object.fromEntries(fixture(name).trim().split("\n").map((line) => line.split(": ") as [string, string]));

/** Returns the markdown of a read. */
const markdownOf = (read: { file: { body: Uint8Array } }) => new TextDecoder().decode(read.file.body);

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("parseRepositoryUrl", () => {
  test("root, tree, blob and raw URLs of GitHub", () => {
    const cases: [string, object][] = [
      ["https://github.com/RosettaCommons/foundry", { host: "github", path: "RosettaCommons/foundry", kind: "root", url: "https://github.com/RosettaCommons/foundry" }],
      ["https://www.github.com/o/r.git/?tab=readme#top", { host: "github", path: "o/r", kind: "root", url: "https://www.github.com/o/r.git" }],
      ["https://github.com/o/r/tree/main", { host: "github", path: "o/r", ref: "main", kind: "root" }],
      ["https://github.com/RosettaCommons/foundry/tree/production/models/rfd3/", { ref: "production", subpath: "models/rfd3", kind: "directory" }],
      ["https://github.com/o/r/blob/v1.0/docs/a%20b.pdf", { ref: "v1.0", subpath: "docs/a b.pdf", kind: "file" }],
      ["https://raw.githubusercontent.com/o/r/main/src/x.py", { host: "github", path: "o/r", ref: "main", subpath: "src/x.py", kind: "file" }],
      ["https://raw.githubusercontent.com/o/r/refs/heads/dev/x.py", { ref: "dev", subpath: "x.py", kind: "file" }],
    ];
    for (const [url, expected] of cases) assert.partialDeepStrictEqual(parseRepositoryUrl(url), expected, url);
  });

  test("GitLab subgroups and `/-/` forms; Codeberg `src` paths", () => {
    const cases: [string, object][] = [
      ["https://gitlab.com/gitlab-org/cli", { host: "gitlab", path: "gitlab-org/cli", kind: "root" }],
      ["https://gitlab.com/a/b/c/d.git", { host: "gitlab", path: "a/b/c/d", kind: "root" }],
      ["https://gitlab.com/a/b/c/-/tree/main/docs", { path: "a/b/c", ref: "main", subpath: "docs", kind: "directory" }],
      ["https://gitlab.com/a/b/-/blob/main/README.md", { path: "a/b", ref: "main", subpath: "README.md", kind: "file" }],
      ["https://codeberg.org/Codeberg/pages-server", { host: "codeberg", path: "Codeberg/pages-server", kind: "root" }],
      ["https://codeberg.org/o/r/src/branch/main/docs/x.md", { ref: "main", subpath: "docs/x.md", kind: "path" }],
      ["https://codeberg.org/o/r/src/tag/v1", { ref: "v1", kind: "root" }],
    ];
    for (const [url, expected] of cases) assert.partialDeepStrictEqual(parseRepositoryUrl(url), expected, url);
  });

  test("other URLs are none", () => {
    const urls = [
      "https://github.com/o",
      "https://github.com/orgs/o/repositories",
      "https://github.com/topics/protein",
      "https://gist.github.com/o/0123abc",
      "https://o.github.io/r/",
      "https://github.com/o/r/archive/refs/tags/v1.zip",
      "https://github.com/o/r/releases/download/v1/model.ckpt",
      "https://github.com/o/r/releases",
      "https://github.com/o/r/commit/abc123",
      "https://github.com/o/r/pull/12",
      "https://github.com/o/r/blob/main",
      "https://raw.githubusercontent.com/o/r/main",
      "https://gitlab.com/o",
      "https://gitlab.com/groups/o/sub",
      "https://gitlab.com/o/r/-/archive/main/r-main.zip",
      "https://gitlab.com/o/r/-/raw/main/x.py",
      "https://codeberg.org/o/r/raw/branch/main/x.py",
      "https://codeberg.org/o/r/issues",
      "https://bitbucket.org/o/r",
      "https://example.com/o/r",
    ];
    for (const url of urls) assert.equal(parseRepositoryUrl(url), undefined, url);
  });
});

describe("repositoryMentions", () => {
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
    assert.deepEqual(repositoryMentions(markdown), [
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
    assert.deepEqual(repositoryMentions(markdown), [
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
    assert.deepEqual(repositoryMentions(markdown), [
      { url: "https://github.com/a/my_tool", paths: [], where: "Code availability", mentions: 1 },
      { url: "https://gitlab.com/Grp/Proj", paths: [], where: "Code availability", mentions: 2 },
      { url: "https://codeberg.org/c/d", paths: [], where: "Code availability", mentions: 1 },
    ]);
  });

  test("before any heading or page, no place", () => {
    assert.deepEqual(repositoryMentions("See https://github.com/a/b"), [{ url: "https://github.com/a/b", paths: [], mentions: 1 }]);
  });
});

describe("treeMarkdown", () => {
  const paths = Array.from({ length: 302 }, (_, i) => `f${i}`);

  test("at most 300 entries, then the count of the rest", () => {
    const markdown = treeMarkdown({ paths, total: 302, truncated: false }, "GitHub");
    assert.match(markdown, /\nf299\n```\n2 more entries\.$/);
    assert.doesNotMatch(markdown, /f300/);
  });

  test("a truncated list without a count says that it is truncated", () => {
    assert.match(treeMarkdown({ paths: ["a"], truncated: true }, "GitHub"), /\na\n```\nMore entries: GitHub's list is truncated\.$/);
    assert.match(treeMarkdown({ paths, truncated: true }, "GitHub"), /\n```\nAt least 2 more entries: GitHub's list is truncated\.$/);
  });
});

describe("headerMarkdown", () => {
  test("no release or optional metadata: no line for them", () => {
    const metadata: RepositoryMetadata = { path: "o/r", url: "https://github.com/o/r", defaultBranch: "main", licence: { kind: "spdx", id: "MIT" }, topics: [] };
    assert.equal(headerMarkdown(metadata, "GitHub", "main", undefined, undefined), "# o/r\n\n- Host: GitHub, https://github.com/o/r\n- Default branch: main\n- Licence: MIT (SPDX ID, identified by GitHub)");
  });
});

test("licenceText gives each kind of licence in words", () => {
  const cases: [Licence, string, string][] = [
    [{ kind: "spdx", id: "CC-BY-4.0" }, "GitHub", "CC-BY-4.0 (SPDX ID, identified by GitHub)"],
    [{ kind: "unidentified", name: "Other" }, "GitHub", 'a licence file that GitHub cannot identify (SPDX NOASSERTION, "Other")'],
    [{ kind: "unidentified" }, "GitHub", "a licence file that GitHub cannot identify (SPDX NOASSERTION)"],
    [{ kind: "key", key: "mit", name: "MIT License" }, "GitLab", "MIT License (GitLab licence key `mit`)"],
    [{ kind: "key", key: "mit" }, "GitLab", "mit (GitLab licence key `mit`)"],
    [{ kind: "files", names: ["LICENSE", "COPYING"], ref: "main" }, "Codeberg", "not identified by Codeberg; licence file at the root: LICENSE, COPYING of main"],
    [{ kind: "files", names: [], ref: "main" }, "Codeberg", "not identified by Codeberg; no licence file at the root of main"],
    [{ kind: "none" }, "GitHub", "none that GitHub found"],
  ];
  for (const [licence, host, expected] of cases) assert.equal(licenceText(licence, host), expected);
});

describe("readRepository", () => {
  const GH = "https://api.github.com/repos";

  test("GitHub directory: default branch, NOASSERTION licence, release, capped tree, the directory's README; no CITATION.cff at the root", async () => {
    const requests = serve({
      [`${GH}/RosettaCommons/foundry`]: file("github-foundry.json"),
      [`${GH}/RosettaCommons/foundry/releases/latest`]: file("github-foundry-release.json"),
      [`${GH}/RosettaCommons/foundry/git/trees/production:models/rfd3?recursive=1`]: file("github-foundry-tree.json"),
      [`${GH}/RosettaCommons/foundry/contents/models/rfd3/README.md?ref=production`]: file("github-foundry-README.md"),
    });
    const repository = parseRepositoryUrl("https://github.com/RosettaCommons/foundry/tree/production/models/rfd3");
    const read = await readRepository(repository!, { githubToken: "T" });
    const markdown = markdownOf(read);
    assert.equal(read.title, "RosettaCommons/foundry: models/rfd3");
    assert.equal(read.step, "GitHub API");
    assert.equal(read.file.name, "RosettaCommons-foundry-models-rfd3.md");
    assert.deepEqual(read.notes, []);
    assert.match(markdown, /^# RosettaCommons\/foundry: models\/rfd3\n\nCentral repository for biomolecular/);
    assert.match(markdown, /\n- Default branch: production\n- Directory: models\/rfd3\n/);
    assert.match(markdown, /\n- Licence: a licence file that GitHub cannot identify \(SPDX NOASSERTION, "Other"\)\n/);
    assert.match(markdown, /\n- Latest release: v1\.0\.0, "rc-foundry 1\.0\.0", 2026-11-25, https:\/\/github\.com\/RosettaCommons\/foundry\/releases\/tag\/v1\.0\.0\n/);
    assert.match(markdown, /\n## Files \(520\)\n/);
    assert.match(markdown, /\n220 more entries\.\n/);
    assert.ok(markdown.includes(`\n## README.md\n\n${fixture("github-foundry-README.md").trim()}`));
    assert.doesNotMatch(markdown, /CITATION/);
    assert.ok(requests.some((r) => r.url.endsWith("/contents/CITATION.cff?ref=production")), "a directory read asks for the root CITATION.cff");
    assert.ok(requests.every((r) => r.headers.get("authorization") === "Bearer T"));
  });

  test("GitHub root: SPDX licence, README and CITATION.cff found in the tree; no release", async () => {
    const cff = `${GH}/citation-file-format/citation-file-format`;
    serve({
      [cff]: file("github-cff.json"),
      [`${cff}/git/trees/main?recursive=1`]: file("github-cff-tree.json"),
      [`${cff}/contents/README.md?ref=main`]: file("github-cff-README.md"),
      [`${cff}/contents/CITATION.cff?ref=main`]: file("github-cff-CITATION.cff"),
    });
    const markdown = markdownOf(await readRepository(parseRepositoryUrl("https://github.com/citation-file-format/citation-file-format")!, {}));
    assert.match(markdown, /\n- Licence: CC-BY-4\.0 \(SPDX ID, identified by GitHub\)\n/);
    assert.doesNotMatch(markdown, /Latest release/);
    assert.match(markdown, /\n## Files \(213\)\n/);
    assert.ok(markdown.endsWith(`## CITATION.cff\n\n\`\`\`yaml\n${fixture("github-cff-CITATION.cff").trim()}\n\`\`\``));
  });

  test("GitHub without a licence", async () => {
    const repo = { ...JSON.parse(fixture("github-cff.json")), license: null };
    serve({ [`${GH}/o/r`]: () => Response.json(repo) });
    assert.match(markdownOf(await readRepository(parseRepositoryUrl("https://github.com/o/r")!, {})), /\n- Licence: none that GitHub found\n/);
  });

  test("GitLab: licence key, three tree pages with the host's total, README.md requested when the tree is incomplete", async () => {
    const GL = "https://gitlab.com/api/v4/projects/gitlab-org%2Fcli";
    const page = (n: number) => file(`gitlab-cli-tree-${n}.json`, recordedHeaders(`gitlab-cli-tree-${n}.headers`));
    const requests = serve({
      [`${GL}?license=true`]: file("gitlab-cli.json"),
      [`${GL}/releases?per_page=1`]: file("gitlab-cli-release.json"),
      [`${GL}/repository/tree?ref=main&recursive=true&per_page=100&page=1`]: page(1),
      [`${GL}/repository/tree?ref=main&recursive=true&per_page=100&page=2`]: page(2),
      [`${GL}/repository/tree?ref=main&recursive=true&per_page=100&page=3`]: page(3),
      [`${GL}/repository/files/README.md/raw?ref=main`]: file("gitlab-cli-README.md"),
    });
    const markdown = markdownOf(await readRepository(parseRepositoryUrl("https://gitlab.com/gitlab-org/cli")!, { githubToken: "T" }));
    assert.match(markdown, /\n- Licence: MIT License \(GitLab licence key `mit`\)\n/);
    assert.match(markdown, /\n## Files \(2687\)\n/);
    assert.match(markdown, /\n2387 more entries\.\n/);
    assert.match(markdown, /\n## README\.md\n/);
    assert.ok(requests.every((r) => !r.headers.has("authorization")), "no token to GitLab");
    assert.ok(!requests.some((r) => r.url.includes("page=4")));
  });

  test("Codeberg: licence file at the root, the whole tree, README in it", async () => {
    const CB = "https://codeberg.org/api/v1/repos/Codeberg/pages-server";
    serve({
      [CB]: file("codeberg-pages-server.json"),
      [`${CB}/contents?ref=main`]: file("codeberg-pages-server-root.json"),
      [`${CB}/releases/latest`]: file("codeberg-pages-server-release.json"),
      [`${CB}/git/trees/main?recursive=true&per_page=300`]: file("codeberg-pages-server-tree.json"),
      [`${CB}/raw/README.md?ref=main`]: file("codeberg-pages-server-README.md"),
    });
    const markdown = markdownOf(await readRepository(parseRepositoryUrl("https://codeberg.org/Codeberg/pages-server")!, {}));
    assert.match(markdown, /\n- Licence: not identified by Codeberg; licence file at the root: LICENSE of main\n/);
    assert.match(markdown, /\n## Files \(114\)\n/);
    assert.doesNotMatch(markdown, /more entries/);
    assert.match(markdown, /\n## README\.md\n/);
  });

  test("a file URL gives the raw file; a Git LFS pointer gets a note", async () => {
    const pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:4d7a\nsize 12345\n";
    const requests = serve({ [`${GH}/o/r/contents/w/model.ckpt?ref=main`]: () => new Response(pointer) });
    const read = await readRepository(parseRepositoryUrl("https://github.com/o/r/blob/main/w/model.ckpt")!, {});
    assert.equal(requests.length, 1, "no metadata request");
    assert.equal(read.title, "o/r: w/model.ckpt");
    assert.equal(read.file.name, "model.ckpt");
    assert.equal(new TextDecoder().decode(read.file.body), pointer);
    assert.match(read.notes.join(), /Git LFS pointer file/);
  });

  test("a Codeberg path that is a file is read raw", async () => {
    const CB = "https://codeberg.org/api/v1/repos/o/r";
    const requests = serve({
      [`${CB}/contents/docs/x.md?ref=main`]: () => Response.json({ type: "file", name: "x.md" }),
      [`${CB}/raw/docs/x.md?ref=main`]: () => new Response("# X\n"),
    });
    const read = await readRepository(parseRepositoryUrl("https://codeberg.org/o/r/src/branch/main/docs/x.md")!, {});
    assert.equal(new TextDecoder().decode(read.file.body), "# X\n");
    assert.ok(!requests.some((r) => r.url === CB), "no metadata request");
  });

  test("a missing file is NotFoundError when the repository exists, NoRepositoryError when it does not", async () => {
    const url = parseRepositoryUrl("https://github.com/o/r/blob/main/x.py")!;
    serve({ [`${GH}/o/r`]: file("github-cff.json") });
    await assert.rejects(readRepository(url, {}), (error) => error instanceof NotFoundError && /no file x\.py at ref main of citation-file-format\/citation-file-format\./.test(error.message));
    serve({});
    await assert.rejects(readRepository(url, {}), NoRepositoryError);
  });

  test("a missing directory says that a ref can hold `/`", async () => {
    serve({ [`${GH}/o/r`]: file("github-cff.json") });
    await assert.rejects(readRepository(parseRepositoryUrl("https://github.com/o/r/tree/feature/x/docs")!, {}), (error) => {
      assert.ok(error instanceof NotFoundError);
      assert.match(error.message, /no directory x\/docs at ref feature .* the URL was read as ref `feature` and path `x\/docs`/);
      return true;
    });
  });
});
