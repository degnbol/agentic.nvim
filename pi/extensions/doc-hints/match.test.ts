import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { loadTable, matchCommands, matchCwd, matchPath, matchWords, type Trigger } from "./match.ts";

const LIMIT = 5000;
const root = realpathSync(mkdtempSync(join(tmpdir(), "doc-hints-")));
const docs = join(root, "docs");
const proj = join(root, "proj");
mkdirSync(join(docs, "alpha"), { recursive: true });
mkdirSync(join(docs, "beta"));
mkdirSync(join(proj, "sub"), { recursive: true });
writeFileSync(join(proj, "sub", "file.txt"), "");
symlinkSync(proj, join(root, "link"));

// A ~ pattern needs the tree under the home directory; elsewhere the absolute
// pattern exercises the same matcher.
const projPattern = proj.startsWith(homedir()) ? `~${proj.slice(homedir().length)}/**` : `${proj}/**`;
const alpha = join(docs, "alpha", "README.md");
const usage = join(docs, "alpha", "usage.md");
writeFileSync(alpha, `---
triggers:
  words: [alphatool, "c++", ".typ", ALPHA]
---
- [usage](usage.md)
`);
writeFileSync(usage, `---
triggers:
  paths: ["${projPattern}", "*.alpha", "${root}/single/*.md"]
  commands: [alphacmd]
require: edit
---
Usage notes.
`);
writeFileSync(join(docs, "beta", "README.md"), "No frontmatter.\n");

// A second root, as a skills directory: a SKILL.md with triggers, a reference
// without trigger keys, and a reference with exclusions.
const skills = join(root, "skills");
const guide = join(skills, "s", "references", "guide.md");
mkdirSync(join(skills, "s", "references"), { recursive: true });
writeFileSync(join(skills, "s", "SKILL.md"), "---\nname: s\ntriggers:\n  words: [skillword]\n---\nSkill.\n");
writeFileSync(join(skills, "s", "references", "other.md"), "---\nname: other\n---\nNo trigger keys.\n");
writeFileSync(guide, `---
triggers:
  paths: ["!*.skip.gg", "*.gg", "${root}/gam/**", "!${root}/gam/no/**"]
---
Guide.
`);

after(() => rmSync(root, { recursive: true }));

const files = (triggers: Trigger[]) => triggers.map((t) => t.file);

describe("loadTable", () => {
  const table = loadTable([docs], LIMIT);
  test("a trigger per entry", () => assert.equal(table.length, 8));
  test("require on the content file", () =>
    assert.ok(table.some((t) => t.file === usage && t.kind === "paths" && t.pattern === "*.alpha" && t.require)));
  test("a file without frontmatter has no triggers", () =>
    assert.ok(!table.some((t) => t.file.startsWith(join(docs, "beta")))));
});

describe("loadTable with two roots", () => {
  const table = loadTable([docs, skills], LIMIT);
  test("the triggers of both roots", () => assert.equal(table.length, 12));
  test("SKILL.md is not read", () => assert.deepEqual(files(matchWords(table, "skillword")), []));
  test("exclude entries are marked", () =>
    assert.deepEqual(table.filter((t) => t.exclude).map((t) => t.pattern), ["!*.skip.gg", `!${root}/gam/no/**`]));
});

describe("loadTable with editing sidecars", () => {
  const sidecars = join(root, "sidecars");
  mkdirSync(sidecars);
  for (const name of ["EDITING.md", "x.editing.md"]) writeFileSync(join(sidecars, name), "---\ntriggers:\n  words: [sidecarword]\n---\nLocal.\n");
  test("an editing sidecar is not a doc file", () => assert.deepEqual(loadTable([sidecars], LIMIT), []));
});

describe("paths exclusions", () => {
  const table = loadTable([skills], LIMIT);
  const p = (path: string) => files(matchPath(table, path, "/"));
  test("included", () => assert.deepEqual(p("/elsewhere/x.gg"), [guide]));
  test("excluded by an entry before the matching one", () => assert.deepEqual(p("/elsewhere/x.skip.gg"), []));
  test("excluded by an entry after the matching one", () => assert.deepEqual(p(join(root, "gam", "no", "f.txt")), []));
  test("an exclusion alone does not match", () => assert.deepEqual(p("/elsewhere/x.skip.other"), []));
  test("cwd included", () => assert.deepEqual(files(matchCwd(table, join(root, "gam", "yes"))), [guide]));
  test("cwd excluded", () => assert.deepEqual(files(matchCwd(table, join(root, "gam", "no"))), []));
});

describe("matchWords", () => {
  const w = (text: string) => files(matchWords(loadTable([docs], LIMIT), text));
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

describe("matchPath", () => {
  const p = (path: string, cwd = "/") => files(matchPath(loadTable([docs], LIMIT), path, cwd));
  test("** pattern", () => assert.deepEqual(p(join(proj, "sub", "file.txt")), [usage]));
  test("the ** directory itself", () => assert.deepEqual(p(proj), [usage]));
  test("relative path against the cwd", () => assert.deepEqual(p("sub/file.txt", proj), [usage]));
  test("basename pattern", () => assert.deepEqual(p("/elsewhere/x.alpha"), [usage]));
  test("basename pattern, no match", () => assert.deepEqual(p("/elsewhere/x.alphax"), []));
  test("* does not cross /", () => assert.deepEqual(p(join(root, "single", "sub", "x.md")), []));
  test("* within one directory", () => assert.deepEqual(p(join(root, "single", "x.md")), [usage]));
  test("symlinked target", () => assert.deepEqual(p(join(root, "link", "sub", "file.txt")), [usage]));
  test("new file under a symlink", () => assert.deepEqual(p(join(root, "link", "new", "dir", "f.txt")), [usage]));
  test("no path uses the cwd", () => assert.deepEqual(p("", "/elsewhere/x.alpha"), [usage]));
  test("unrelated", () => assert.deepEqual(p("/elsewhere/file.txt"), []));
});

describe("matchCwd", () => {
  test("inside a ** pattern", () => assert.deepEqual(files(matchCwd(loadTable([docs], LIMIT), proj)), [usage]));
  test("basename patterns skipped", () => assert.deepEqual(files(matchCwd(loadTable([docs], LIMIT), "/elsewhere/x.alpha")), []));
});

describe("matchCommands", () => {
  const c = (command: string) => files(matchCommands(loadTable([docs], LIMIT), command));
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

describe("frontmatter errors", () => {
  const cases = [
    "triggers:\n  words: []",
    "triggers:\n  words: neovim",
    "triggers:\n  files: [x]",
    'triggers:\n  words: ["!x"]',
    'triggers:\n  commands: ["!x"]',
    'triggers:\n  paths: ["!*.x"]',
    "require: edit",
    'trigers:\n  words: [x]\ninject: maybe',
    'require: always\ntriggers:\n  paths: ["*.x"]',
    "triggers:\n  words: [1]",
    "triggers: [",
    "triggers:\n  words: [x]\nbody",
  ];
  cases.forEach((frontmatter, i) => {
    test(`error names the file: ${JSON.stringify(frontmatter)}`, () => {
      const dir = join(root, `bad-${i}`);
      mkdirSync(join(dir, "t"), { recursive: true });
      const file = join(dir, "t", "README.md");
      // The last case drops the closing ---.
      const closing = frontmatter.endsWith("body") ? "" : "---\nbody\n";
      writeFileSync(file, `---\n${frontmatter}\n${closing}`);
      assert.throws(() => loadTable([dir], LIMIT), (err: Error) => err.message.includes(file));
    });
  });
});

describe("frontmatter of other readers", () => {
  const dir = join(root, "foreign");
  const file = join(dir, "t", "README.md");
  mkdirSync(join(dir, "t"), { recursive: true });
  const count = (frontmatter: string) => {
    writeFileSync(file, `---\n${frontmatter}\n---\nbody\n`);
    return loadTable([dir], LIMIT).length;
  };
  test("no trigger keys", () => assert.equal(count("name: x\ndescription: y"), 0));
  test("empty", () => assert.equal(count(""), 0));
  test("other keys beside the trigger keys", () => assert.equal(count("name: x\ntriggers:\n  words: [w]"), 1));
});

describe("inject", () => {
  const dir = join(root, "inject");
  const file = join(dir, "t", "README.md");
  mkdirSync(join(dir, "t"), { recursive: true });
  const write = (key: string, body: string) => writeFileSync(file, `---\ntriggers:\n  words: [x]\n${key}---\n${body}`);
  test("absent", () => {
    write("", "body");
    assert.equal(loadTable([dir], LIMIT)[0].inject, false);
  });
  test("set", () => {
    write("inject: true\n", "body");
    assert.equal(loadTable([dir], LIMIT)[0].inject, true);
  });
  test("not a boolean", () => {
    write("inject: yes please\n", "body");
    assert.throws(() => loadTable([dir], LIMIT), /inject is not true or false/);
  });
  test("body longer than the file limit", () => {
    write("inject: true\n", "12345");
    assert.equal(loadTable([dir], 5).length, 1);
    assert.throws(() => loadTable([dir], 4), (err: Error) => err.message.includes(file) && /body is 5 chars/.test(err.message));
  });
  test("long body without inject", () => {
    write("", "12345");
    assert.equal(loadTable([dir], 4).length, 1);
  });
});

describe("cache", () => {
  test("rebuilt on a rename", () => {
    loadTable([docs], LIMIT);
    const howto = join(docs, "alpha", "howto.md");
    renameSync(usage, howto);
    assert.ok(loadTable([docs], LIMIT).some((t) => t.file === howto));
    renameSync(howto, usage);
    assert.ok(loadTable([docs], LIMIT).some((t) => t.file === usage));
  });
});
