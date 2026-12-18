import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { addedTokens, expand, inScope, resolveInclusion, tokenTarget, truncate, type ExpandOptions } from "./expand.ts";
import { findTokens } from "./markdown-paths.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "expand-")));
const repo = join(root, "repo");
const other = join(root, "other");
const docs = join(root, "docs");
const loose = join(root, "loose");
for (const dir of [repo, other, docs, loose]) mkdirSync(dir);
for (const dir of [repo, other]) execFileSync("git", ["init", "-q", dir]);
after(() => rmSync(root, { recursive: true }));

/** Writes `text` to `path`, creating its directory. */
function put(path: string, text: string | Buffer): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

const opts: ExpandOptions = { trustedDirs: [docs], fileLimit: 5000, totalLimit: 8000 };
const ALL = { first: 1, last: Infinity };

describe("resolveInclusion", () => {
  const dir = join(repo, "res");
  put(join(dir, "lines.txt"), "one\ntwo\nthree\nfour\n");
  put(
    join(dir, "doc.md"),
    "---\ntitle: x\n---\n# Top\nintro\n## Usage\nu1\n### Deep\nd1\n## Usage\nu2\n```\n# not a heading\n```\n## End\ne1\n",
  );
  put(join(dir, "bin.dat"), Buffer.from([0xff, 0xfe, 0x00, 0x80]));
  const res = (raw: string) => {
    const inc = resolveInclusion(findTokens(raw)[0], dir);
    return inc && { first: inc.first, last: inc.last, text: inc.text };
  };
  test("whole file", () => assert.deepEqual(res("@./lines.txt"), { first: 1, last: 4, text: "one\ntwo\nthree\nfour" }));
  test("real path", () => assert.equal(resolveInclusion(findTokens("@./lines.txt")[0], dir)?.realPath, join(dir, "lines.txt")));
  test("line range", () => assert.deepEqual(res("@./lines.txt#L2-3"), { first: 2, last: 3, text: "two\nthree" }));
  test("one line", () => assert.deepEqual(res("@./lines.txt#L4"), { first: 4, last: 4, text: "four" }));
  test("range clipped to the end", () => assert.deepEqual(res("@./lines.txt#L3-99"), { first: 3, last: 4, text: "three\nfour" }));
  test("reversed range", () => assert.equal(res("@./lines.txt#L3-2"), undefined));
  test("range past the end", () => assert.equal(res("@./lines.txt#L5"), undefined));
  test("section runs to the next heading of the same level", () =>
    assert.deepEqual(res("@./doc.md#usage"), { first: 6, last: 9, text: "## Usage\nu1\n### Deep\nd1" }));
  test("duplicate heading slug", () =>
    assert.deepEqual(res("@./doc.md#usage-1"), { first: 10, last: 14, text: "## Usage\nu2\n```\n# not a heading\n```" }));
  test("section to the end", () => assert.deepEqual(res("@./doc.md#end"), { first: 15, last: 16, text: "## End\ne1" }));
  test("heading in fenced code", () => assert.equal(res("@./doc.md#not-a-heading"), undefined));
  test("frontmatter is no heading", () => assert.equal(res("@./doc.md#title-x"), undefined));
  test("missing section", () => assert.equal(res("@./doc.md#nothing"), undefined));
  test("missing file", () => assert.equal(res("@./nothing.md"), undefined));
  test("directory", () => assert.equal(res("@./"), undefined));
  test("not UTF-8", () => assert.equal(res("@./bin.dat"), undefined));
  test("a bare path is relative to the git root", () =>
    assert.deepEqual(res("@res/lines.txt#L1"), { first: 1, last: 1, text: "one" }));
  test("a bare path is not relative to the file", () => assert.equal(res("@lines.txt"), undefined));
});

describe("tokenTarget", () => {
  const target = (raw: string, fileDir: string) => tokenTarget(findTokens(raw)[0], fileDir);
  const sub = join(repo, "a", "b");
  test("./ is relative to the file", () => assert.equal(target("@./x.md", sub), join(sub, "x.md")));
  test("../ is relative to the file", () => assert.equal(target("@../x.md", sub), join(repo, "a", "x.md")));
  test("bare is relative to the git root", () => assert.equal(target("@x/y.md", sub), join(repo, "x", "y.md")));
  test("bare outside a repo is relative to the file", () => assert.equal(target("@y.md", loose), join(loose, "y.md")));
  test("home", () => assert.equal(target("@~/x.md", sub), join(homedir(), "x.md")));
  test("absolute", () => assert.equal(target("@/x.md", sub), "/x.md"));
  test("command", () => assert.equal(target("!`ls`", sub), undefined));
});

describe("truncate", () => {
  const inclusion = { realPath: "/x/f.md", first: 3, last: 5, text: "aaaa\nbbbb\ncccc" };
  test("fits", () => assert.deepEqual(truncate(inclusion, 14), { inclusion }));
  test("cut at the last newline", () =>
    assert.deepEqual(truncate(inclusion, 12), {
      inclusion: { ...inclusion, last: 4, text: "aaaa\nbbbb" },
      note: "[truncated: /x/f.md lines 3-5 are 14 chars; showed lines 3-4. Read /x/f.md with offset=5 limit=1 for the rest.]",
    }));
  test("newline at the limit", () => assert.equal(truncate(inclusion, 4).inclusion.text, "aaaa"));
  test("first line longer than the limit", () =>
    assert.deepEqual(truncate(inclusion, 2), {
      inclusion: { ...inclusion, last: 2, text: "aa" },
      note: "[truncated: /x/f.md lines 3-5 are 14 chars; showed 2 chars of line 3. Read /x/f.md with offset=3 limit=3 for the rest.]",
    }));
});

describe("inScope", () => {
  const file = put(join(repo, "scope", "f.md"), "");
  put(join(repo, ".gitignore"), "ignored.md\n");
  const ignored = put(join(repo, "scope", "ignored.md"), "x");
  const sibling = put(join(repo, "scope", "g.md"), "x");
  const foreign = put(join(other, "o.md"), "x");
  const doc = put(join(docs, "d.md"), "x");
  put(join(repo, "scope", "deep", ".gitignore"), "*.log\n");
  const nestedIgnored = put(join(repo, "scope", "deep", "x.log"), "x");
  put(join(repo, ".git", "info", "exclude"), "excluded.md\n");
  const excluded = put(join(repo, "scope", "excluded.md"), "x");
  const excludesFile = put(join(root, "global-ignore"), "global.md\n");
  execFileSync("git", ["-C", repo, "config", "core.excludesFile", excludesFile]);
  const globallyIgnored = put(join(repo, "scope", "global.md"), "x");
  test("same repo", async () => assert.ok(await inScope(file, sibling, [docs])));
  test("git-ignored", async () => assert.ok(!(await inScope(file, ignored, [docs]))));
  test("ignored by a nested .gitignore", async () => assert.ok(!(await inScope(file, nestedIgnored, [docs]))));
  test("excluded by .git/info/exclude", async () => assert.ok(!(await inScope(file, excluded, [docs]))));
  test("ignored by core.excludesFile", async () => assert.ok(!(await inScope(file, globallyIgnored, [docs]))));
  test("git internals", async () => assert.ok(!(await inScope(file, join(repo, ".git", "config"), [docs]))));
  test("another repo", async () => assert.ok(!(await inScope(file, foreign, [docs]))));
  test("home directory", async () => assert.ok(!(await inScope(file, join(homedir(), ".ssh", "id_ed25519"), [docs]))));
  test("docs directory", async () => assert.ok(await inScope(file, doc, [docs])));
  test("outside a repo: the file's directory", async () => {
    const f = put(join(loose, "f.md"), "");
    assert.ok(await inScope(f, put(join(loose, "sub", "g.md"), "x"), [docs]));
    assert.ok(!(await inScope(f, put(join(root, "h.md"), "x"), [docs])));
  });
});

describe("expand", () => {
  const dir = join(repo, "exp");
  test("nested inclusion and chain", async () => {
    const a = put(join(dir, "nest", "a.md"), "# A\n@./b.md\n");
    put(join(dir, "nest", "b.md"), "B text\n@./c.txt#L2\n");
    put(join(dir, "nest", "c.txt"), "c1\nc2\n");
    assert.equal(
      await expand(a, ALL, opts),
      [
        `==> ${a} > @./b.md (${join(dir, "nest", "b.md")} lines 1-2) <==\nB text\n@./c.txt#L2`,
        `==> ${a} > @./b.md > @./c.txt#L2 (${join(dir, "nest", "c.txt")} lines 2-2) <==\nc2`,
      ].join("\n\n"),
    );
  });
  test("non-markdown text is not expanded", async () => {
    const a = put(join(dir, "code", "a.md"), "@./b.lua\n");
    put(join(dir, "code", "b.lua"), "-- @./c.md\n");
    put(join(dir, "code", "c.md"), "C\n");
    assert.ok(!(await expand(a, ALL, opts)).includes("@./c.md ("));
  });
  test("nothing to include", async () => assert.equal(await expand(put(join(dir, "none.md"), "@./missing.md @word\n"), ALL, opts), ""));
  test("two-file cycle", async () => {
    const a = put(join(dir, "cycle", "a.md"), "@./b.md\n");
    put(join(dir, "cycle", "b.md"), "@./a.md\n");
    const out = await expand(a, ALL, opts);
    assert.match(out, /> @\.\/b\.md \(/);
    assert.match(out, /==> .* > @\.\/b\.md > @\.\/a\.md <== cycle/);
  });
  test("self-inclusion", async () => {
    const a = put(join(dir, "self.md"), "@./self.md\n");
    assert.match(await expand(a, ALL, opts), /^==> .* > @\.\/self\.md <== cycle/);
  });
  test("a part of the expanded file is no cycle", async () => {
    const a = put(join(dir, "part.md"), "# Top\n@./part.md#more\n## More\nm\n");
    assert.match(await expand(a, { first: 2, last: 2 }, opts), /> @\.\/part\.md#more \(.* lines 3-4\) <==\n## More\nm/);
  });
  test("repeat", async () => {
    const a = put(join(dir, "rep", "a.md"), "@./b.md\n@./c.md\n");
    put(join(dir, "rep", "b.md"), "@./c.md\n");
    put(join(dir, "rep", "c.md"), "C\n");
    const out = await expand(a, ALL, opts);
    assert.equal(out.match(/\nC(\n|$)/g)?.length, 1);
    assert.match(out, /==> [^\n]* > @\.\/c\.md <== repeat/);
  });
  test("read range", async () => {
    const a = put(join(dir, "range", "a.md"), "@./b.md\n@./c.md\n");
    put(join(dir, "range", "b.md"), "B\n");
    put(join(dir, "range", "c.md"), "C\n");
    const out = await expand(a, { first: 2, last: 2 }, opts);
    assert.ok(!out.includes("@./b.md"));
    assert.match(out, /@\.\/c\.md/);
  });
  test("out of scope", async () => {
    const a = put(join(dir, "out.md"), `@${put(join(other, "x.md"), "X\n")}\n`);
    assert.match(await expand(a, ALL, opts), /<== outside the include scope/);
  });
  test("symlink that leaves the repo", async () => {
    symlinkSync(other, join(dir, "link"));
    const a = put(join(dir, "via-link.md"), "@./link/x.md\n");
    assert.match(await expand(a, ALL, opts), /<== outside the include scope/);
  });
  test("nested truncation", async () => {
    const a = put(join(dir, "trunc", "a.md"), "@./b.md\n");
    put(join(dir, "trunc", "b.md"), "1234\n@./c.md\n5678\n");
    put(join(dir, "trunc", "c.md"), "C\n");
    const out = await expand(a, ALL, { ...opts, fileLimit: 12 });
    assert.match(out, /lines 1-2\) <==\n1234\n@\.\/c\.md\n\[truncated: .*b\.md lines 1-3 are 17 chars; showed lines 1-2\./);
    assert.match(out, /> @\.\/c\.md \(/);
  });
  test("tokens in the cut part", async () => {
    const a = put(join(dir, "cut", "a.md"), "@./b.md\n");
    put(join(dir, "cut", "b.md"), "1234\n@./c.md\n");
    put(join(dir, "cut", "c.md"), "C\n");
    assert.ok(!(await expand(a, ALL, { ...opts, fileLimit: 6 })).includes("> @./c.md"));
  });
  test("tokens in the cut part of a cut first line", async () => {
    const a = put(join(dir, "cutline", "a.md"), "@./b.md\n");
    put(join(dir, "cutline", "b.md"), `${"x".repeat(20)} @./c.md\n`);
    put(join(dir, "cutline", "c.md"), "C\n");
    assert.ok(!(await expand(a, ALL, { ...opts, fileLimit: 10 })).includes("> @./c.md"));
  });
  test("total limit reached in a nested inclusion", async () => {
    const a = put(join(dir, "total", "a.md"), "@./b.md\n@./d.md\n");
    put(join(dir, "total", "b.md"), "@./c.md\n");
    put(join(dir, "total", "c.md"), `${"c".repeat(20)}\n`);
    put(join(dir, "total", "d.md"), "D\n");
    const out = await expand(a, ALL, { ...opts, fileLimit: 20, totalLimit: 20 });
    assert.match(out, /> @\.\/b\.md > @\.\/c\.md \(.* line 1\) <==\nc{13}\n\[truncated:/);
    assert.match(out, /> @\.\/d\.md <== not included: total limit/);
  });
  test("command under the docs directory", async () => {
    const d = put(join(docs, "cmd.md"), "!`print -r -- $PWD @x.md`\n");
    put(join(docs, "x.md"), "X\n");
    assert.equal(await expand(d, ALL, opts), `==> ${d} > !\`print -r -- $PWD @x.md\` <==\n${docs} @x.md`);
  });
  test("command outside the docs directory", async () =>
    assert.equal(await expand(put(join(dir, "cmd.md"), "!`echo hi`\n"), ALL, opts), ""));
  test("command output capped", async () => {
    const d = put(join(docs, "long.md"), "!`printf 'x%.0s' {1..2000}`\n");
    assert.equal((await expand(d, ALL, opts)).split("\n")[1].length, 1000);
  });
  test("command timeout and budget", async () => {
    const d = put(join(docs, "slow.md"), "!`sleep 5 && echo late`\n".repeat(5));
    const start = Date.now();
    const out = await expand(d, ALL, opts);
    assert.ok(Date.now() - start < 4500);
    assert.equal(out.match(/<== timed out/g)?.length, 3);
    assert.equal(out.match(/<== not run/g)?.length, 2);
  });
  test("a detached grandchild that holds stdout", async () => {
    const d = put(join(docs, "daemon.md"), '!`perl -MPOSIX -e "setsid(); sleep 3" & echo hi`\n');
    const start = Date.now();
    assert.match(await expand(d, ALL, opts), /<==\nhi$/);
    assert.ok(Date.now() - start < 1500);
  });
  test("output of a timed-out command uses no budget", async () => {
    const d = put(join(docs, "partial.md"), "!`echo 12345; sleep 5`\n@x.md\n");
    assert.match(await expand(d, ALL, { ...opts, fileLimit: 2, totalLimit: 2 }), /> @x\.md \(.*\) <==\nX$/);
  });
  test("output cut by the total limit", async () => {
    const d = put(join(docs, "over.md"), "!`echo 12345`\n");
    assert.match(await expand(d, ALL, { ...opts, totalLimit: 3 }), /<==\n123\n\[truncated: output past the total limit\]$/);
  });
});

describe("addedTokens", () => {
  const raws = (before: string, after: string) => addedTokens(before, after).map((t) => t.raw);
  test("a new token", () => assert.deepEqual(raws("@a.md", "@a.md\n@b.md"), ["@b.md"]));
  test("an existing token", () => assert.deepEqual(raws("@a.md", "text\n@a.md"), []));
  test("a second copy", () => assert.deepEqual(raws("@a.md", "@a.md @a.md"), ["@a.md"]));
  test("in code", () => assert.deepEqual(raws("", "`@a.md`"), []));
  test("a command", () => assert.deepEqual(raws("", "!`ls`"), []));
});
