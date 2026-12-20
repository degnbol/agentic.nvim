import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { loadSidecars, loadTable, matchCommands, matchCwd, matchPath, matchText, sidecarTriggers, type Trigger } from "./match.ts";

const LIMIT = 5000;
const root = realpathSync(mkdtempSync(join(tmpdir(), "triggers-match-")));
const docs = join(root, "docs");
const proj = join(root, "proj");
mkdirSync(join(docs, "alpha"), { recursive: true });
mkdirSync(join(docs, "beta"));
mkdirSync(join(proj, "sub"), { recursive: true });
writeFileSync(join(proj, "sub", "file.txt"), "");
symlinkSync(proj, join(root, "link"));
symlinkSync(docs, join(root, "docs-link"));

// A ~ pattern needs the tree under the home directory; elsewhere the absolute
// pattern exercises the same matcher.
const projPattern = proj.startsWith(homedir()) ? `~${proj.slice(homedir().length)}/**` : `${proj}/**`;
const alpha = join(docs, "alpha", "triggers.yaml");
const usage = join(docs, "alpha", "usage.md");
writeFileSync(alpha, `prompt: [alphatool, "c++", ".typ", ALPHA]\n`);
writeFileSync(usage, `---
path: ["${projPattern}", "*.alpha", "${root}/single/*.md"]
command: [alphacmd]
required: [edit, create, rewrite]
---
Usage notes.
`);
writeFileSync(join(docs, "beta", "README.md"), "No frontmatter.\n");

// A second root, as a skills directory: a SKILL.md with triggers, a reference
// without trigger keys, and a reference with exclusions.
const skills = join(root, "skills");
const skill = join(skills, "s", "SKILL.md");
const guide = join(skills, "s", "references", "guide.md");
mkdirSync(join(skills, "s", "references"), { recursive: true });
writeFileSync(skill, "---\nname: sname\nprompt: [skillword]\n---\nSkill.\n");
writeFileSync(join(skills, "s", "references", "other.md"), "---\nname: other\n---\nNo trigger keys.\n");
writeFileSync(guide, `---
path: ["!*.skip.gg", "*.gg", "${root}/gam/**", "!${root}/gam/no/**"]
---
Guide.
`);

after(() => rmSync(root, { recursive: true }));

const files = (triggers: Trigger[]) => triggers.map((t) => t.file);
/** Returns the table of {@link loadTable}, which must have no errors. */
const tableOf = async (...args: Parameters<typeof loadTable>) => {
  const { table, errors } = await loadTable(...args);
  assert.deepEqual(errors, []);
  return table;
};
/** Returns the one error of the root `dir`, which must hold no triggers. */
const errorOf = async (dir: string) => {
  const { table, errors } = await loadTable([{ dir }], LIMIT);
  assert.deepEqual(table, []);
  assert.equal(errors.length, 1);
  return errors[0];
};
const docsTable = await tableOf([{ dir: docs }], LIMIT);

describe("loadTable", () => {
  test("a trigger per entry", () => assert.equal(docsTable.length, 8));
  test("the actions of the content file", () => {
    const t = docsTable.find((t) => t.file === usage && t.kind === "path" && t.pattern === "*.alpha");
    assert.deepEqual(t?.actions, { cwd: "hint", prompt: "hint", search: "hint", read: "hint", edit: "required", create: "required", rewrite: "required", delete: "hint", command: "hint" });
  });
  test("a file without frontmatter has no triggers", () => assert.ok(!docsTable.some((t) => t.file.startsWith(join(docs, "beta")))));
  test("triggers.yaml gives topic triggers", () => {
    const t = matchText(docsTable, "prompt", "alphatool")[0];
    assert.equal(t.topic, true);
    assert.equal(t.scratch || t.injectable || t.skill !== undefined, false);
    assert.ok(Object.values(t.actions).every((a) => a === "hint"));
  });
  test("a markdown file gives no topic triggers", () => assert.equal(matchCommands(docsTable, "alphacmd")[0].topic, false));
});

describe("loadTable with two roots", async () => {
  const table = await tableOf([{ dir: docs }, { dir: skills }], LIMIT);
  test("the triggers of both roots", () => assert.equal(table.length, 13));
  test("a SKILL.md is not injectable", () => assert.equal(matchText(table, "prompt", "skillword")[0].injectable, false));
  test("SKILL.md is read, with its skill name", () => {
    assert.deepEqual(files(matchText(table, "prompt", "skillword")), [skill]);
    assert.equal(matchText(table, "prompt", "skillword")[0].skill, "sname");
  });
  test("other files have no skill name", () => assert.equal(matchText(table, "prompt", "alphatool")[0].skill, undefined));
  test("exclude entries are marked", () =>
    assert.deepEqual(table.filter((t) => t.exclude).map((t) => t.pattern), ["!*.skip.gg", `!${root}/gam/no/**`]));
  test("a root given twice counts once", async () =>
    assert.equal((await tableOf([{ dir: docs }, { dir: join(root, "docs-link") }, { dir: docs }], LIMIT)).length, 8));
});

describe("loadTable with guidance files beside their targets", async () => {
  const sidecars = join(root, "sidecars");
  mkdirSync(sidecars);
  for (const name of [".agents.md", ".x.agents.md"]) writeFileSync(join(sidecars, name), "---\nprompt: [sidecarword]\n---\nLocal.\n");
  test("a guidance file is not a trigger file", async () => assert.deepEqual(await tableOf([{ dir: sidecars }], LIMIT), []));
});

describe("loadTable through symlinks", async () => {
  const dir = join(root, "linked");
  mkdirSync(dir);
  symlinkSync(join(docs, "alpha"), join(dir, "alpha"));
  symlinkSync(dir, join(dir, "loop"));
  symlinkSync(join(root, "missing"), join(dir, "dangling"));
  const table = await tableOf([{ dir }], LIMIT);
  test("a symlinked directory is walked, a loop once", () => assert.deepEqual([...new Set(files(table))].sort(), [alpha, usage]));
  test("files are canonical", () => assert.ok(table.every((t) => t.file.startsWith(join(docs, "alpha")))));
});

describe("path exclusions", async () => {
  const table = await tableOf([{ dir: skills }], LIMIT);
  const p = (path: string) => files(matchPath(table, path));
  test("included", () => assert.deepEqual(p("/elsewhere/x.gg"), [guide]));
  test("excluded by an entry before the matching one", () => assert.deepEqual(p("/elsewhere/x.skip.gg"), []));
  test("excluded by an entry after the matching one", () => assert.deepEqual(p(join(root, "gam", "no", "f.txt")), []));
  test("an exclusion alone does not match", () => assert.deepEqual(p("/elsewhere/x.skip.other"), []));
  test("cwd included", () => assert.deepEqual(files(matchCwd(table, join(root, "gam", "yes"))), [guide]));
  test("cwd excluded", () => assert.deepEqual(files(matchCwd(table, join(root, "gam", "no"))), []));
});

describe("matchText prompt", () => {
  const w = (text: string) => files(matchText(docsTable, "prompt", text));
  test("plain", () => assert.deepEqual(w("use alphatool here"), [alpha]));
  test("case-insensitive entry", () => assert.deepEqual(w("AlphaTool"), [alpha]));
  test("inside a longer word", () => assert.deepEqual(w("alphatools"), []));
  test("c++ is literal", () => assert.deepEqual(w("in c++ code"), [alpha]));
  test("c++ needs a boundary", () => assert.deepEqual(w("abc++ x"), []));
  test(".typ entry after a space", () => assert.deepEqual(w("the .typ files"), [alpha]));
  test(". in .typ is literal", () => assert.deepEqual(w("the xtyp files"), []));
  test("uppercase entry is case-sensitive", () => assert.deepEqual(w("alpha"), []));
  test("uppercase entry matches its case", () => assert.deepEqual(w("ALPHA mode"), [alpha]));
  test("one trigger per file", () => assert.deepEqual(w("alphatool c++"), [alpha]));
});

describe("matchText content", async () => {
  const { dir, file } = frontmatterFile("content", "content: [pymol]\nprompt: [promptonly]");
  const table = await tableOf([{ dir }], LIMIT);
  const c = (text: string) => files(matchText(table, "content", text));
  test("an import", () => assert.deepEqual(c("import pymol\n"), [file]));
  test("a from import with a submodule", () => assert.deepEqual(c("from pymol.cgo import BEGIN"), [file]));
  test("inside a longer word", () => assert.deepEqual(c("import pymolx"), []));
  test("a prompt entry does not match content", () => assert.deepEqual(c("promptonly"), []));
  test("a content entry does not match a prompt", () => assert.deepEqual(files(matchText(table, "prompt", "import pymol")), []));
});

describe("matchPath", () => {
  const p = (path: string) => files(matchPath(docsTable, path));
  test("** pattern", () => assert.deepEqual(p(join(proj, "sub", "file.txt")), [usage]));
  test("the ** directory itself", () => assert.deepEqual(p(proj), [usage]));
  test("basename pattern", () => assert.deepEqual(p("/elsewhere/x.alpha"), [usage]));
  test("basename pattern, no match", () => assert.deepEqual(p("/elsewhere/x.alphax"), []));
  test("* does not cross /", () => assert.deepEqual(p(join(root, "single", "sub", "x.md")), []));
  test("* within one directory", () => assert.deepEqual(p(join(root, "single", "x.md")), [usage]));
  test("a symlinked path is not resolved", () => assert.deepEqual(p(join(root, "link", "sub", "file.txt")), []));
  test("unrelated", () => assert.deepEqual(p("/elsewhere/file.txt"), []));
});

describe("path through a symlinked directory", async () => {
  const dir = join(root, "via-link");
  mkdirSync(join(dir, "t"), { recursive: true });
  writeFileSync(join(dir, "t", "r.md"), `---\npath: ["${root}/link/**", "${root}/link/sub/new.txt"]\n---\n`);
  const table = await tableOf([{ dir }], LIMIT);
  test("a ** pattern matches the canonical target", () => assert.equal(matchPath(table, join(proj, "sub", "file.txt")).length, 1));
  test("a pattern without wildcard matches the canonical target", () =>
    assert.deepEqual(table.map((t) => t.resolved)[1], join(proj, "sub", "new.txt")));
  test("the pattern as written is kept", () => assert.equal(table[0].pattern, `${root}/link/**`));
});

describe("matchCwd", () => {
  test("inside a ** pattern", () => assert.deepEqual(files(matchCwd(docsTable, proj)), [usage]));
  test("basename patterns skipped", () => assert.deepEqual(files(matchCwd(docsTable, "/elsewhere/x.alpha")), []));
});

describe("matchCommands", () => {
  const c = (command: string) => files(matchCommands(docsTable, command));
  test("plain", () => assert.deepEqual(c("alphacmd -x"), [usage]));
  test("behind timeout", () => assert.deepEqual(c("timeout 5 alphacmd"), [usage]));
  test("behind env", () => assert.deepEqual(c("env FOO=1 alphacmd"), [usage]));
  test("in a pipe", () => assert.deepEqual(c("cat x | alphacmd"), [usage]));
  test("in $( )", () => assert.deepEqual(c("x=$(alphacmd y)"), [usage]));
  test("assignment prefix", () => assert.deepEqual(c("FOO=1 alphacmd"), [usage]));
  test("in -c \"…\"", () => assert.deepEqual(c('zsh -c "alphacmd y"'), [usage]));
  test("as an argument", () => assert.deepEqual(c("rg alphacmd src"), []));
  test("in a single-quoted string", () => assert.deepEqual(c("echo 'alphacmd'"), []));
  test("in a multi-line single-quoted string", () => assert.deepEqual(c("jq '\nalphacmd x\n' f"), []));
  test("in a heredoc body", () => assert.deepEqual(c("cat <<EOF > f\nalphacmd\nEOF"), []));
});

/** Writes `frontmatter` and a body to `<dir>/t/README.md` under the test root, and returns `dir` and the file. */
function frontmatterFile(name: string, frontmatter: string, body = "body\n"): { dir: string; file: string } {
  const dir = join(root, name);
  mkdirSync(join(dir, "t"), { recursive: true });
  const file = join(dir, "t", "README.md");
  writeFileSync(file, `---\n${frontmatter}\n---\n${body}`);
  return { dir, file };
}

describe("frontmatter errors", () => {
  const cases = [
    "prompt: []",
    "prompt: neovim",
    'prompt: ["!x"]',
    'content: ["!x"]',
    'command: ["!x"]',
    'path: ["!*.x"]',
    "required: [edit]",
    "prompt: [x]\ninject: maybe",
    'required: always\npath: ["*.x"]',
    'scratch: yes please\npath: ["*.x"]',
    "prompt: [1]",
    "prompt: [",
    "prompt: [x]\nhint: []",
    "prompt: [x]\nhint: [write]",
  ];
  cases.forEach((frontmatter, i) => {
    test(`error names the file: ${JSON.stringify(frontmatter)}`, async () => {
      const { dir, file } = frontmatterFile(`bad-${i}`, frontmatter);
      assert.ok((await errorOf(dir)).includes(file));
    });
  });
  test("error names the file: no closing ---", async () => {
    const dir = join(root, "bad-open");
    mkdirSync(join(dir, "t"), { recursive: true });
    const file = join(dir, "t", "README.md");
    writeFileSync(file, "---\nprompt: [x]\nbody\n");
    assert.ok((await errorOf(dir)).includes(file));
  });
  const reason = (name: string, frontmatter: string, pattern: RegExp) =>
    test(`${name}: ${JSON.stringify(frontmatter)}`, async () => {
      const { dir } = frontmatterFile(`bad-${name.replaceAll(" ", "-")}`, frontmatter);
      assert.match(await errorOf(dir), pattern);
    });
  reason("triggers names the match lists", "triggers:\n  prompt: [x]", /triggers is replaced by the top-level match lists path, prompt, content and command$/);
  reason("require names required", 'path: ["*.x"]\nrequire: edit', /require: edit is replaced by required: \[edit, create, rewrite\]$/);
  reason("inject: true names the list", "prompt: [x]\ninject: true", /inject: true is replaced by a list of events, such as inject: \[read\]$/);
  reason("an event in two lists", 'path: ["*.x"]\nhint: [read, edit]\nnone: [edit]', /edit is in both hint and none$/);
  reason("required on cwd", 'path: ["*.x"]\nrequired: [cwd]', /required names cwd or prompt/);
  reason("required on prompt", "prompt: [x]\nrequired: [prompt]", /required names cwd or prompt/);
  reason("no match list", "required: [edit]", /has no match list/);
});

/** Writes `text` to `<dir>/t/triggers.yaml` under the test root, and returns `dir` and the file. */
function topicFile(name: string, text: string): { dir: string; file: string } {
  const dir = join(root, name);
  mkdirSync(join(dir, "t"), { recursive: true });
  const file = join(dir, "t", "triggers.yaml");
  writeFileSync(file, text);
  return { dir, file };
}

describe("triggers.yaml errors", () => {
  const cases = [
    "",
    "prompt: []",
    "[words]",
    "prompt: [x]\nrequire: edit",
    "prompt: [x]\ninject: true",
    "prompt: [x]\nscratch: true",
    "triggers:\n  prompt: [x]",
    "paths: [x]",
    "prompt: [x]\nrequired: [edit]",
    "prompt: [",
  ];
  cases.forEach((text, i) => {
    test(`error names the file: ${JSON.stringify(text)}`, async () => {
      const { dir, file } = topicFile(`bad-topic-${i}`, text);
      assert.ok((await errorOf(dir)).includes(file));
    });
  });
});

describe("a file not of the form", () => {
  const { dir, file } = topicFile("bad-beside-good", "paths: [x]");
  writeFileSync(join(dir, "t", "good.md"), "---\nprompt: [goodword]\n---\n");
  test("is skipped, and the other files of its root load", async () => {
    const { table, errors } = await loadTable([{ dir }], LIMIT);
    assert.deepEqual(files(table), [join(dir, "t", "good.md")]);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes(file));
  });
  test("keeps its error in the cache", async () => {
    await loadTable([{ dir }], LIMIT);
    assert.equal((await loadTable([{ dir }], LIMIT)).errors.length, 1);
  });
});

describe("a file or tree that cannot be read", () => {
  test("an unreadable file is skipped, and its error is not cached", async () => {
    const { dir, file } = frontmatterFile("unreadable", "prompt: [x]");
    chmodSync(file, 0);
    try {
      const { table, errors } = await loadTable([{ dir }], LIMIT);
      assert.deepEqual(table, []);
      assert.match(errors[0], /EACCES/);
    } finally {
      chmodSync(file, 0o644);
    }
    assert.deepEqual(files(await tableOf([{ dir }], LIMIT)), [file]);
  });
  test("a root whose tree cannot be walked is skipped; the other roots load", async () => {
    const dir = join(root, "unwalkable");
    mkdirSync(join(dir, "locked"), { recursive: true });
    chmodSync(join(dir, "locked"), 0);
    try {
      const { table, errors } = await loadTable([{ dir }, { dir: docs }], LIMIT);
      assert.deepEqual(table, docsTable);
      assert.equal(errors.length, 1);
      assert.ok(errors[0].startsWith(`${dir}: `));
    } finally {
      chmodSync(join(dir, "locked"), 0o755);
    }
  });
});

describe("triggers.yaml relative paths entries", () => {
  const { dir } = topicFile("topic-rel", 'path: ["services/**", "*.x"]\n');
  test("resolve against the base", async () =>
    assert.deepEqual((await tableOf([{ dir, base: "/base" }], LIMIT)).map((t) => t.resolved), ["/base/services/**", "*.x"]));
  test("are left out without a base", async () => assert.deepEqual((await tableOf([{ dir }], LIMIT)).map((t) => t.pattern), ["*.x"]));
});

describe("frontmatter of other readers", () => {
  const count = async (name: string, frontmatter: string) => (await tableOf([{ dir: frontmatterFile(name, frontmatter).dir }], LIMIT)).length;
  test("no trigger keys", async () => assert.equal(await count("foreign-1", "name: x\ndescription: y"), 0));
  test("empty", async () => assert.equal(await count("foreign-2", ""), 0));
  test("other keys beside the trigger keys", async () => assert.equal(await count("foreign-3", "name: x\nprompt: [w]"), 1));
});

describe("actions and scratch", () => {
  const first = async (name: string, keys: string, body = "body", limit = LIMIT) =>
    (await tableOf([{ dir: frontmatterFile(name, `prompt: [x]\n${keys}`, body).dir }], limit))[0];
  test("absent: hint for every event", async () => {
    const t = await first("keys-1", "");
    assert.ok(Object.values(t.actions).every((a) => a === "hint"));
    assert.equal(t.scratch, false);
  });
  test("set: the listed events, hint for the rest", async () => {
    const t = await first("keys-2", "inject: [read, edit]\nnone: [cwd]\nrequired: [create, delete]\nscratch: true");
    assert.deepEqual(t.actions, { cwd: "none", prompt: "hint", search: "hint", read: "inject", edit: "inject", create: "required", rewrite: "hint", delete: "required", command: "hint" });
    assert.equal(t.scratch, true);
  });
  test("injectable: the body within the file limit", async () => {
    assert.equal((await first("keys-4", "inject: [read]", "12345", 5)).injectable, true);
    assert.equal((await first("keys-5", "inject: [read]", "12345", 4)).injectable, false);
  });
});

describe("sidecarTriggers", () => {
  const dir = join(root, "beside");
  mkdirSync(join(dir, "sub"), { recursive: true });
  const write = (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    return join(dir, name);
  };
  const dirFile = write(".agents.md", "Dir guidance\n");
  const stemFile = write(".foo.agents.md", "---\nrequired: [edit, create, rewrite]\n---\nFoo guidance\n");
  const dotFile = write(".zshrc.agents.md", "Zshrc guidance\n");
  const covers = (file: string, name: string) => matchPath(sidecarTriggers(file, LIMIT), join(dir, name)).length === 1;
  test(".agents.md covers its directory and the tree under it", () => {
    assert.ok(covers(dirFile, ""));
    assert.ok(covers(dirFile, "sub/x.ts"));
    assert.ok(!matchPath(sidecarTriggers(dirFile, LIMIT), join(root, "other.ts")).length);
  });
  test(".foo.agents.md covers foo and the names that start with foo.", () => {
    for (const name of ["foo", ".foo", "foo.ts", "foo.test.ts", ".foo.rc"]) assert.ok(covers(stemFile, name), name);
    for (const name of ["food.ts", "bar.ts", "sub/foo.ts"]) assert.ok(!covers(stemFile, name), name);
  });
  test(".zshrc.agents.md covers zshrc and .zshrc", () => {
    assert.ok(covers(dotFile, "zshrc"));
    assert.ok(covers(dotFile, ".zshrc"));
  });
  test("without frontmatter: hint for every event", () => assert.ok(Object.values(sidecarTriggers(dirFile, LIMIT)[0].actions).every((a) => a === "hint")));
  test("the actions of the frontmatter", () => assert.equal(sidecarTriggers(stemFile, LIMIT)[0].actions.edit, "required"));
  test("injectable", () => {
    assert.equal(sidecarTriggers(dirFile, 13)[0].injectable, true);
    assert.equal(sidecarTriggers(dirFile, 12)[0].injectable, false);
  });
  test("loadSidecars skips a file not of the form", () => {
    const bad = write(".skipped.agents.md", "---\nrequire: edit\n---\n");
    const { table, errors } = loadSidecars([bad, stemFile], LIMIT);
    assert.ok(table.length > 0 && table.every((t) => t.file === stemFile));
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes(bad));
  });
  test("a match list fails", () => assert.throws(() => sidecarTriggers(write(".bad.agents.md", "---\npath: [x]\n---\n"), LIMIT), /has a match list/));
  test("a key of the old form fails", () =>
    assert.throws(() => sidecarTriggers(write(".old.agents.md", "---\nrequire: edit\n---\n"), LIMIT), /require: edit is replaced/));
});

describe("relative paths entries", async () => {
  const base = join(root, "repo");
  const dir = join(base, ".agents", "docs");
  mkdirSync(join(base, "services", "gateway"), { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "r.md"),
    '---\npath: ["services/gateway/**", "./pyproject.toml", "pyproject.toml", "!./services/gateway/skip/**", "/abs/x/**", "**/y/*.md"]\n---\n',
  );
  const table = await tableOf([{ dir, base }], LIMIT);
  const resolved = Object.fromEntries(table.map((t) => [t.pattern, t.resolved]));
  test("a pattern with a / resolves against the base", () => assert.equal(resolved["services/gateway/**"], join(base, "services/gateway/**")));
  test("./name resolves against the base", () => assert.equal(resolved["./pyproject.toml"], join(base, "pyproject.toml")));
  test("a name stays a name", () => assert.equal(resolved["pyproject.toml"], "pyproject.toml"));
  test("! is removed before the resolution", () => assert.equal(resolved["!./services/gateway/skip/**"], join(base, "services/gateway/skip/**")));
  test("without a base, relative entries are left out", async () => {
    const other = await tableOf([{ dir }], LIMIT);
    assert.deepEqual(
      other.map((t) => t.pattern),
      ["pyproject.toml", "/abs/x/**", "**/y/*.md"],
    );
  });
  test("absolute and ** patterns stay", () => {
    assert.equal(resolved["/abs/x/**"], "/abs/x/**");
    assert.equal(resolved["**/y/*.md"], "**/y/*.md");
  });
});

describe("disk cache", async () => {
  const cacheDir = join(root, "cache");
  test("a second process reads the cache, with working regular expressions", async () => {
    await tableOf([{ dir: docs }], 4999, { dir: cacheDir, onError: assert.fail });
    assert.equal(readdirSync(cacheDir).length, 1);
    // A new module instance has an empty memory cache. An unreadable file
    // keeps its mtime, so only the cache can give its triggers.
    const fresh = (await import(`./match.ts?fresh=${Date.now()}`)) as typeof import("./match.ts");
    chmodSync(usage, 0);
    try {
      const table = (await fresh.loadTable([{ dir: docs }], 4999, { dir: cacheDir, onError: assert.fail })).table;
      assert.deepEqual(files(fresh.matchPath(table, join(proj, "sub", "file.txt"))), [usage]);
    } finally {
      chmodSync(usage, 0o644);
    }
  });
});

describe("disk cache write error", () => {
  test("reported, and the table is still returned", async () => {
    const notDir = join(root, "cache-file");
    writeFileSync(notDir, "");
    const errors: Error[] = [];
    const table = await tableOf([{ dir: docs }], 4998, { dir: notDir, onError: (err) => errors.push(err) });
    assert.equal(errors.length, 1);
    assert.deepEqual(files(matchPath(table, join(proj, "sub", "file.txt"))), [usage]);
  });
});

describe("cache", () => {
  test("rebuilt on a rename", async () => {
    await tableOf([{ dir: docs }], LIMIT);
    const howto = join(docs, "alpha", "howto.md");
    renameSync(usage, howto);
    assert.ok((await tableOf([{ dir: docs }], LIMIT)).some((t) => t.file === howto));
    renameSync(howto, usage);
    assert.ok((await tableOf([{ dir: docs }], LIMIT)).some((t) => t.file === usage));
  });
});
