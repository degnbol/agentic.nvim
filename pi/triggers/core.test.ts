import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import {
  docRoots,
  type FileEffect,
  fileEvent,
  guidanceEvent,
  guidanceFilesOf,
  hintText,
  matchEvent,
  mergeSelected,
  pointerLine,
  type Selected,
  selectTriggers,
  skillBase,
  type TriggerEvent,
} from "./core.ts";
import { loadTable, matchText, sidecarTriggers, type Trigger } from "./match.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "triggers-core-")));
after(() => rmSync(root, { recursive: true }));

// The home directory holds ~/.agents/docs, a symlink as the install makes it.
const home = join(root, "home");
const homeDocs = join(root, "dotfiles", "docs");
mkdirSync(join(home, ".agents"), { recursive: true });
mkdirSync(homeDocs, { recursive: true });
symlinkSync(homeDocs, join(home, ".agents", "docs"));
process.env.HOME = home;

// outer/.agents/docs is outside the git work tree outer/repo.
const outer = join(root, "outer");
const repo = join(outer, "repo");
const sub = join(repo, "services", "gateway");
for (const dir of [join(outer, ".agents", "docs"), join(repo, ".agents", "docs"), join(repo, ".git"), join(sub, ".agents")])
  mkdirSync(dir, { recursive: true });
// A project root that is the user docs again, through a symlink.
symlinkSync(homeDocs, join(sub, ".agents", "docs"));

describe("docRoots", () => {
  const roots = docRoots(sub);
  test("user docs, then ancestors to the git root, nearest first", () =>
    assert.deepEqual(roots, [
      { dir: homeDocs, base: repo },
      { dir: join(repo, ".agents", "docs"), base: repo },
    ]));
  test("outside a work tree, every ancestor, and user docs without base", () =>
    assert.deepEqual(docRoots(join(outer, "x")), [
      { dir: homeDocs, base: undefined },
      { dir: join(outer, ".agents", "docs"), base: outer },
    ]));
});

describe("skillBase", () => {
  test("a project skill: the ancestor that holds it", () => {
    assert.equal(skillBase(sub, join(repo, ".agents", "skills", "x")), repo);
    assert.equal(skillBase(sub, join(sub, ".pi", "skills", "x")), sub);
  });
  test("a user skill: the root of the work tree", () => assert.equal(skillBase(sub, join(home, "skills", "x")), repo));
  test("a user skill outside a work tree: none", () => assert.equal(skillBase(join(outer, "x"), join(home, "skills", "x")), undefined));
});

const LIMIT = 5000;
const projectDocs = join(repo, ".agents", "docs");
const gateway = join(projectDocs, "gateway.md");
const pyproject = join(projectDocs, "pyproject.md");
const anyPyproject = join(projectDocs, "any-pyproject.md");
const required = join(projectDocs, "required.md");
const guarded = join(projectDocs, "guarded.md");
const wordCwd = join(projectDocs, "word-cwd.md");
const exceptX = join(projectDocs, "except-x.md");
const scratch = join(projectDocs, "scratch.md");
const repoDoc = join(projectDocs, "repo.md");
const lib = join(projectDocs, "lib.md");
const injected = join(projectDocs, "injected.md");
const big = join(projectDocs, "big.md");
const quiet = join(projectDocs, "quiet.md");
const quietCwd = join(root, "quiet-cwd");
const creates = join(projectDocs, "creates.md");
const EDITS = "required: [edit, create, rewrite]";
// A user doc with a relative pattern: it resolves against the work tree of the cwd.
const anySrc = join(homeDocs, "any-src.md");
writeFileSync(anySrc, '---\npath: ["src/**"]\n---\n');
const srcWord = join(homeDocs, "src-word.md");
writeFileSync(srcWord, '---\npath: ["src/**"]\ncontent: [srcword]\n---\n');
writeFileSync(gateway, '---\npath: ["services/gateway/**"]\n---\n');
writeFileSync(pyproject, '---\npath: ["./pyproject.toml"]\n---\n');
writeFileSync(anyPyproject, '---\npath: ["pyproject.toml"]\n---\n');
writeFileSync(required, `---\npath: ["*.req"]\nprompt: [reqword]\ncontent: [reqlib]\n${EDITS}\n---\n`);
writeFileSync(guarded, `---\npath: ["*.grd"]\n${EDITS}\n---\n`);
writeFileSync(wordCwd, `---\npath: ["${root}/wcwd/**"]\ncontent: [wcword]\n---\n`);
writeFileSync(exceptX, '---\npath: ["*", "!*.x"]\ncontent: [exceptword]\n---\n');
writeFileSync(lib, `---\ncontent: [libx]\n${EDITS}\n---\n`);
writeFileSync(scratch, `---\npath: ["*.scr"]\n${EDITS}\nscratch: true\n---\n`);
writeFileSync(injected, '---\npath: ["*.inj"]\ninject: [read]\n---\nInjected\n');
writeFileSync(big, `---\npath: ["*.big"]\ninject: [read]\n---\n${"x".repeat(LIMIT + 1)}\n`);
writeFileSync(quiet, `---\npath: ["*.quiet", "${quietCwd}"]\nnone: [read]\n---\n`);
writeFileSync(creates, '---\npath: ["*.new"]\nrequired: [create]\n---\n');
// A required doc that the cwd matches, as a ~ or / pattern does.
writeFileSync(repoDoc, `---\npath: ["${repo}/**"]\n${EDITS}\n---\n`);
const topic = join(homeDocs, "topic");
mkdirSync(topic);
writeFileSync(join(topic, "triggers.yaml"), "prompt: [topicword]\n");
writeFileSync(join(topic, "a.md"), "# A\n");
const table = (await loadTable(docRoots(sub), LIMIT)).table;
const files = (triggers: Trigger[]) => triggers.map((t) => t.file);
type PathEvent = Extract<TriggerEvent, { type: "file" }>;
const access = (effect: FileEffect, text = "", cwd = "/") => fileEvent(cwd, effect, text) as PathEvent;
const read = (path: string) => access({ kind: "read", path });
const search = (dir: string) => access({ kind: "read", dir });
const edit = (path: string, text = "", cwd = "/") => access({ kind: "write", mode: "modify", path }, text, cwd);
const write = (path: string, text = "") => access({ kind: "write", mode: "truncate", path }, text);

// A directory without permissions, so that a stat below it fails with EACCES.
const locked = join(root, "locked");
mkdirSync(locked);
chmodSync(locked, 0);
const dirLink = join(root, "dir-link");
symlinkSync(sub, dirLink);

describe("guidanceEvent", () => {
  // Before the file's after hook removes `root`.
  after(() => chmodSync(locked, 0o755));
  const missing = join(root, "missing.txt");
  const cases: [string, FileEffect, string | undefined][] = [
    ["a read of a file", { kind: "read", path: gateway }, "read"],
    ["a read of a directory", { kind: "read", path: sub }, "search"],
    ["a search of a file", { kind: "read", dir: gateway }, "read"],
    ["a search of a directory", { kind: "read", dir: sub }, "search"],
    ["a truncate of a file", { kind: "write", mode: "truncate", path: gateway }, "rewrite"],
    ["a truncate of a new path", { kind: "write", mode: "truncate", path: missing }, "create"],
    ["a modify of a file", { kind: "write", mode: "modify", path: gateway }, "edit"],
    ["a modify of a new path", { kind: "write", mode: "modify", path: missing }, "create"],
    ["an append of a file", { kind: "write", mode: "append", path: gateway }, "edit"],
    ["an append to a new path", { kind: "write", mode: "append", path: missing }, "create"],
    ["a delete of a file", { kind: "write", mode: "delete", path: gateway }, "delete"],
    ["a format", { kind: "write", mode: "format", path: gateway }, undefined],
    ["a write to a directory", { kind: "write", mode: "truncate", dir: sub }, undefined],
    ["a write to a directory that does not exist", { kind: "write", mode: "truncate", dir: missing }, undefined],
    ["a read of a path that cannot be stat'ed", { kind: "read", path: join(locked, "f") }, "read"],
    ["a write of a path that cannot be stat'ed", { kind: "write", mode: "truncate", path: join(locked, "f") }, "create"],
    ["a delete of a symlink to a directory", { kind: "write", mode: "delete", path: dirLink }, "delete"],
    ["a delete of a directory", { kind: "write", mode: "delete", path: sub }, undefined],
    ["a write without target", { kind: "write", mode: "truncate" }, undefined],
    ["a read without target", { kind: "read" }, undefined],
    ["a run", { kind: "run", path: gateway }, undefined],
    ["a net effect", { kind: "net", mode: "get" }, undefined],
  ];
  for (const [name, effect, expected] of cases) test(name, () => assert.equal(guidanceEvent(effect), expected));
});

describe("relative path of a project doc", () => {
  const target = (path: string) => files(matchEvent(table, read(path)).target);
  test("services/gateway/** under the directory holding .agents", () => assert.ok(target(join(sub, "main.py")).includes(gateway)));
  test("services/gateway/** not elsewhere", () => assert.ok(!target(join(root, "services", "gateway", "main.py")).includes(gateway)));
  test("./pyproject.toml the root file only", () => {
    assert.ok(target(join(repo, "pyproject.toml")).includes(pyproject));
    assert.ok(!target(join(sub, "pyproject.toml")).includes(pyproject));
  });
  test("pyproject.toml any file of that name", () => assert.ok(target(join(sub, "pyproject.toml")).includes(anyPyproject)));
});

describe("relative path of a user doc", () => {
  test("src/** under the root of the work tree of the cwd", () => assert.ok(files(matchEvent(table, read(join(repo, "src", "a.py"))).target).includes(anySrc)));
  test("not elsewhere", () => assert.ok(!files(matchEvent(table, read(join(outer, "src", "a.py"))).target).includes(anySrc)));
  test("outside a work tree, not at all", async () => {
    const outside = (await loadTable(docRoots(join(outer, "x")), LIMIT)).table;
    assert.ok(!outside.some((t) => t.file === anySrc));
  });
  test("with content, it matches an edit under the work tree whose text has the word", () =>
    assert.ok(files(matchEvent(table, edit(join(repo, "src", "a.py"), "srcword")).target).includes(srcWord)));
  test("outside a work tree, its content alone does not match", async () => {
    const outside = (await loadTable(docRoots(join(outer, "x")), LIMIT)).table;
    assert.deepEqual(files(matchEvent(outside, edit(join(outer, "src", "a.py"), "srcword")).target), []);
  });
});

describe("matchEvent", () => {
  test("cwd apart from target", () => {
    const matched = matchEvent(table, { type: "prompt", cwd: sub, text: "use reqword" });
    assert.deepEqual(files(matched.cwd), [gateway, repoDoc]);
    assert.deepEqual(files(matched.target), [required]);
  });
  test("a read of the target file itself skips its triggers", () => assert.deepEqual(files(matchEvent(table, read(repoDoc)).target), []));
  test("an edit of the target file itself keeps them", () => assert.deepEqual(files(matchEvent(table, edit(repoDoc)).target), [repoDoc]));
  test("an edit's text matches content", () => assert.deepEqual(files(matchEvent(table, edit(join(root, "a.py"), "import libx")).target), [lib]));
  describe("a file with path and content matches a write only when both match", () => {
    const target = (event: TriggerEvent) => files(matchEvent(table, event).target);
    test("the path with the word", () => assert.deepEqual(target(edit(join(root, "a.req"), "reqlib libx")), [required, lib]));
    test("not the path without the word", () => assert.deepEqual(target(edit(join(root, "a.req"), "other")), []));
    test("not the word at another path", () => assert.deepEqual(target(edit(join(root, "a.py"), "reqlib")), []));
    test("not a delete, whose text is not known", () => assert.deepEqual(target(access({ kind: "write", mode: "delete", path: join(root, "a.req") })), []));
    test("not a read", () => assert.deepEqual(target(read(join(root, "a.req"))), []));
    test("an exclusion of its path list holds for the word", () => {
      assert.deepEqual(target(edit(join(root, "a.x"), "exceptword")), []);
      assert.deepEqual(target(edit(join(root, "a.y"), "exceptword")), [exceptX]);
    });
    test("not the cwd", () => {
      const matched = matchEvent(table, edit(join(root, "wcwd", "a.txt"), "wcword", join(root, "wcwd")));
      assert.deepEqual(files(matched.target), [wordCwd]);
      assert.deepEqual(files(matched.cwd), []);
    });
  });
  test("a write of a new path is a create, of an existing one a rewrite", () => {
    assert.equal(matchEvent(table, write(join(root, "new.txt"))).event, "create");
    assert.equal(matchEvent(table, write(gateway)).event, "rewrite");
  });
  test("a search matches the directory", () => {
    const matched = matchEvent(table, search(sub));
    assert.equal(matched.event, "search");
    assert.ok(files(matched.target).includes(gateway));
  });
});

describe("selectTriggers", () => {
  const none = { seen: new Set<string>(), read: new Set<string>(), stale: new Set<string>() };
  const select = (event: TriggerEvent, state = none) => {
    const out = selectTriggers(matchEvent(table, event), event, state);
    return { hints: files(out.hints), injected: files(out.injected), required: files(out.required), stale: files(out.stale) };
  };
  const empty = { hints: [], injected: [], required: [], stale: [] };
  test("an edit of a required path is required", () => assert.deepEqual(select(edit(join(root, "a.grd"))).required, [guarded]));
  test("a read of a required path is a hint", () => assert.deepEqual(select(read(join(root, "a.grd"))), { ...empty, hints: [guarded] }));
  test("a read file passes", () => assert.deepEqual(select(edit(join(root, "a.grd")), { ...none, read: new Set([guarded]) }), empty));
  test("a seen file is still required, and not hinted again", () => {
    assert.deepEqual(select(edit(join(root, "a.grd")), { ...none, seen: new Set([guarded]) }).required, [guarded]);
    assert.deepEqual(select(read(join(root, "a.grd")), { ...none, seen: new Set([guarded]) }).hints, []);
  });
  test("a stale file passes with a reminder", () =>
    assert.deepEqual(select(edit(join(root, "a.grd")), { ...none, stale: new Set([guarded]) }), { ...empty, stale: [guarded] }));
  test("under /tmp, required does not hold", () => assert.deepEqual(select(edit("/private/tmp/a.grd")), { ...empty, hints: [guarded] }));
  test("an edit whose text matches content is required", () => assert.deepEqual(select(edit(join(root, "a.py"), "libx")).required, [lib]));
  test("under /tmp, a content match only hints", () => assert.deepEqual(select(edit("/private/tmp/a.py", "libx")).hints, [lib]));
  test("under /tmp, required holds for scratch", () => assert.deepEqual(select(edit("/private/tmp/a.scr")).required, [scratch]));
  test("a cwd match only hints, and never blocks an edit its path does not match", () => {
    assert.deepEqual(select(edit(join(root, "other.txt"), "", sub)), { ...empty, hints: [gateway, repoDoc] });
    assert.deepEqual(select(edit(join(repo, "x.txt"), "", sub)).required, [repoDoc]);
  });
  test("the action of the event: required on create only", () => {
    assert.deepEqual(select(write(join(root, "a.new"))).required, [creates]);
    writeFileSync(join(root, "b.new"), "");
    assert.deepEqual(select(write(join(root, "b.new"))), { ...empty, hints: [creates] });
  });
  test("inject gives the text when the body fits, else a hint", () => {
    assert.deepEqual(select(read(join(root, "a.inj"))), { ...empty, injected: [injected] });
    assert.deepEqual(select(read(join(root, "a.big"))), { ...empty, hints: [big] });
  });
  test("none leaves the file out, and its cwd match still hints", () => {
    assert.deepEqual(select(read(join(root, "a.quiet"))), empty);
    assert.deepEqual(select({ ...read(join(root, "a.quiet")), cwd: quietCwd }), { ...empty, hints: [quiet] });
  });
  test("a possible event gives at most a hint", () => {
    assert.deepEqual(select({ ...edit(join(root, "a.grd")), possible: true }), { ...empty, hints: [guarded] });
    assert.deepEqual(select({ ...read(join(root, "a.inj")), possible: true }), { ...empty, hints: [injected] });
  });
});

describe("mergeSelected", () => {
  const [a, b, c] = [gateway, pyproject, lib].map((f) => table.find((t) => t.file === f)!);
  const empty: Selected = { hints: [], injected: [], required: [], stale: [] };
  const merged = mergeSelected([
    { selected: { ...empty, hints: [a, b] }, target: "/x" },
    { selected: { ...empty, required: [a], injected: [c] }, target: "/y" },
    { selected: { ...empty, hints: [c] } },
  ]);
  test("each file once, in its strongest list", () => {
    assert.deepEqual(files(merged.required), [a.file]);
    assert.deepEqual(files(merged.injected), [c.file]);
    assert.deepEqual(files(merged.hints), [b.file]);
  });
  test("the targets of each file: those of the parts that hold it in its merged list", () => {
    assert.deepEqual(merged.targets.get(a.file), ["/y"]);
    assert.deepEqual(merged.targets.get(b.file), ["/x"]);
    assert.deepEqual(merged.targets.get(c.file), ["/y"]);
  });
});

describe("fileEvent", () => {
  test("a delete keeps a symlink's own path", () => assert.equal((fileEvent("/", { kind: "write", mode: "delete", path: dirLink }) as PathEvent).path, dirLink));
  test("another access resolves it", () => assert.equal((fileEvent("/", { kind: "read", path: dirLink }) as PathEvent).path, sub));
});

describe("guidanceFilesOf", () => {
  const base = join(root, "guided");
  const at = (...parts: string[]) => join(base, ...parts);
  for (const dir of [".git", "sub", "deep/er", "inner/.git", "dir"]) mkdirSync(at(dir), { recursive: true });
  for (const name of [".agents.md", ".foo.agents.md", ".zshrc.agents.md", ".foo.test.agents.md", "deep/.agents.md", "dir/.agents.md", ".dir.agents.md"])
    writeFileSync(at(name), "");
  const cases: [string, string, string[]][] = [
    ["a file: its stem files, the longest first, then the directory files", "foo.test.ts", [".foo.test.agents.md", ".foo.agents.md", ".agents.md"]],
    ["a file without stem files: the directory files", "bar.md", [".agents.md"]],
    ["a dotfile: the name without its dot", ".zshrc", [".zshrc.agents.md", ".agents.md"]],
    ["a file named as the stem", "zshrc", [".zshrc.agents.md", ".agents.md"]],
    ["a new file in a subdirectory: the files of its ancestors", "sub/new.md", [".agents.md"]],
    ["the nearest directory first", "deep/er/x.md", ["deep/.agents.md", ".agents.md"]],
    ["a directory: its own file, and no stem files", "dir", ["dir/.agents.md", ".agents.md"]],
    ["the walk stops at the git root", "inner/x.md", []],
    ["a stem file has none", ".foo.agents.md", []],
    ["a directory file has none", ".agents.md", []],
  ];
  for (const [name, target, expected] of cases)
    test(name, () =>
      assert.deepEqual(
        guidanceFilesOf(at(target)),
        expected.map((p) => at(p)),
      ),
    );
  test("outside a work tree, the walk stops at the home directory", () => {
    const outside = join(root, "home", "notes");
    mkdirSync(outside);
    writeFileSync(join(home, ".agents.md"), "");
    writeFileSync(join(root, ".agents.md"), "");
    assert.deepEqual(guidanceFilesOf(join(outside, "a.md")), [join(home, ".agents.md")]);
  });
});

describe("guidance files beside their targets", () => {
  const base = join(root, "beside");
  mkdirSync(join(base, ".git"), { recursive: true });
  writeFileSync(join(base, ".agents.md"), `---\n${EDITS}\n---\nDir guidance\n`);
  const triggersOf = (path: string) => [...table, ...guidanceFilesOf(path).flatMap((f) => sidecarTriggers(f, LIMIT))];
  const select = (event: PathEvent) =>
    files(selectTriggers(matchEvent(triggersOf(event.path), event), event, { seen: new Set(), read: new Set(), stale: new Set() }).required);
  test("a create in a directory with .agents.md is blocked", () => assert.deepEqual(select(write(join(base, "new.md"))), [join(base, ".agents.md")]));
  test("an edit of the guidance file is not blocked by it", () => assert.deepEqual(select(edit(join(base, ".agents.md"))), []));
  test("under /tmp, a guidance file still blocks", () => {
    const tmp = realpathSync(mkdtempSync("/tmp/triggers-core-"));
    after(() => rmSync(tmp, { recursive: true }));
    mkdirSync(join(tmp, ".git"));
    writeFileSync(join(tmp, ".agents.md"), `---\n${EDITS}\n---\nTmp guidance\n`);
    assert.deepEqual(select(edit(join(tmp, "x.md"))), [join(tmp, ".agents.md")]);
  });
});

describe("hintText", () => {
  test("a topic trigger gives the listing", () =>
    assert.equal(hintText(matchText(table, "prompt", "topicword")[0]), `Docs: ${topic}/\n- a.md: A`));
  test("another trigger gives the pointer line", () =>
    assert.equal(hintText(matchText(table, "prompt", "reqword")[0]), `Doc: ${required}.`));
});

describe("a parent directory's docs", () => {
  test("a doc of a parent of the cwd points when its triggers match", () => {
    const event: TriggerEvent = { type: "prompt", cwd: sub, text: "reqword" };
    const { hints } = selectTriggers(matchEvent(table, event), event, { seen: new Set(), read: new Set(), stale: new Set() });
    assert.deepEqual(hints.map(pointerLine), [
      `Doc: ${required}.`,
      `Doc: ${gateway}.`,
      `Doc: ${repoDoc}.`,
    ]);
  });
});
