import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { docRoots, hintText, matchEvent, pointerLine, selectTriggers, skillBase, type TriggerEvent } from "./core.ts";
import { loadTable, matchText, type Trigger } from "./match.ts";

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
const scratch = join(projectDocs, "scratch.md");
const repoDoc = join(projectDocs, "repo.md");
const lib = join(projectDocs, "lib.md");
// A user doc with a relative pattern: it resolves against the work tree of the cwd.
const anySrc = join(homeDocs, "any-src.md");
writeFileSync(anySrc, '---\ntriggers:\n  paths: ["src/**"]\n---\n');
writeFileSync(gateway, '---\ntriggers:\n  paths: ["services/gateway/**"]\n---\n');
writeFileSync(pyproject, '---\ntriggers:\n  paths: ["./pyproject.toml"]\n---\n');
writeFileSync(anyPyproject, '---\ntriggers:\n  paths: ["pyproject.toml"]\n---\n');
writeFileSync(required, '---\ntriggers:\n  paths: ["*.req"]\n  prompt: [reqword]\n  content: [reqlib]\nrequire: edit\n---\n');
writeFileSync(lib, "---\ntriggers:\n  content: [libx]\nrequire: edit\n---\n");
writeFileSync(scratch, '---\ntriggers:\n  paths: ["*.scr"]\nrequire: edit\nscratch: true\n---\n');
// A require doc that the cwd matches, as a ~ or / pattern does.
writeFileSync(repoDoc, `---\ntriggers:\n  paths: ["${repo}/**"]\nrequire: edit\n---\n`);
const topic = join(homeDocs, "topic");
mkdirSync(topic);
writeFileSync(join(topic, "triggers.yaml"), "prompt: [topicword]\n");
writeFileSync(join(topic, "a.md"), "# A\n");
const table = await loadTable(docRoots(sub), LIMIT);
const files = (triggers: Trigger[]) => triggers.map((t) => t.file);
const tool = (path: string, edit = false): TriggerEvent => ({ type: "tool", cwd: "/", path, edit });
const write = (path: string, text: string, edit = true): TriggerEvent => ({ type: "tool", cwd: "/", path, text, edit });

describe("relative paths of a project doc", () => {
  const target = (path: string) => files(matchEvent(table, tool(path)).target);
  test("services/gateway/** under the directory holding .agents", () => assert.ok(target(join(sub, "main.py")).includes(gateway)));
  test("services/gateway/** not elsewhere", () => assert.ok(!target(join(root, "services", "gateway", "main.py")).includes(gateway)));
  test("./pyproject.toml the root file only", () => {
    assert.ok(target(join(repo, "pyproject.toml")).includes(pyproject));
    assert.ok(!target(join(sub, "pyproject.toml")).includes(pyproject));
  });
  test("pyproject.toml any file of that name", () => assert.ok(target(join(sub, "pyproject.toml")).includes(anyPyproject)));
});

describe("relative paths of a user doc", () => {
  test("src/** under the root of the work tree of the cwd", () =>
    assert.ok(files(matchEvent(table, tool(join(repo, "src", "a.py"))).target).includes(anySrc)));
  test("not elsewhere", () => assert.ok(!files(matchEvent(table, tool(join(outer, "src", "a.py"))).target).includes(anySrc)));
  test("outside a work tree, not at all", async () => {
    const outside = await loadTable(docRoots(join(outer, "x")), LIMIT);
    assert.ok(!outside.some((t) => t.file === anySrc));
  });
});

describe("matchEvent", () => {
  test("cwd apart from target", () => {
    const matched = matchEvent(table, { type: "prompt", cwd: sub, text: "use reqword" });
    assert.deepEqual(files(matched.cwd), [gateway, repoDoc]);
    assert.deepEqual(files(matched.target), [required]);
  });
  test("a start has no target", () => assert.deepEqual(matchEvent(table, { type: "start", cwd: sub }).target, []));
  test("a tool without path or command has no target", () =>
    assert.deepEqual(matchEvent(table, { type: "tool", cwd: "/", edit: false }).target, []));
  test("a relative pattern matches the cwd", () => assert.deepEqual(files(matchEvent(table, { type: "start", cwd: sub }).cwd), [gateway, repoDoc]));
  test("a read of the target file itself skips its triggers", () => assert.deepEqual(files(matchEvent(table, tool(repoDoc)).target), []));
  test("an edit of the target file itself keeps them", () => assert.deepEqual(files(matchEvent(table, tool(repoDoc, true)).target), [repoDoc]));
  test("an edit's text matches content", () => assert.deepEqual(files(matchEvent(table, write(join(root, "a.py"), "import libx")).target), [lib]));
  test("a text without an edit matches no content", () =>
    assert.deepEqual(files(matchEvent(table, write(join(root, "a.py"), "import libx", false)).target), []));
  test("path and content of one file: path first, once", () => {
    const { target } = matchEvent(table, write(join(root, "a.req"), "reqlib libx"));
    assert.deepEqual(files(target), [required, lib]);
    assert.equal(target[0].kind, "paths");
  });
});

describe("selectTriggers", () => {
  const none = { seen: new Set<string>(), read: new Set<string>(), stale: new Set<string>() };
  const select = (event: TriggerEvent, state = none) => {
    const out = selectTriggers(matchEvent(table, event), event, state);
    return { hints: files(out.hints), required: files(out.required), stale: files(out.stale) };
  };
  const edit = (path: string, cwd = "/"): TriggerEvent => ({ type: "tool", cwd, path, edit: true });
  test("an edit of a require path is required", () => assert.deepEqual(select(edit(join(root, "a.req"))).required, [required]));
  test("a read of a require path is a hint", () => assert.deepEqual(select(tool(join(root, "a.req"))), { hints: [required], required: [], stale: [] }));
  test("a read file passes", () =>
    assert.deepEqual(select(edit(join(root, "a.req")), { ...none, read: new Set([required]) }), { hints: [], required: [], stale: [] }));
  test("a seen file is still required, and not hinted again", () => {
    assert.deepEqual(select(edit(join(root, "a.req")), { ...none, seen: new Set([required]) }).required, [required]);
    assert.deepEqual(select(tool(join(root, "a.req")), { ...none, seen: new Set([required]) }).hints, []);
  });
  test("a stale file passes with a reminder", () =>
    assert.deepEqual(select(edit(join(root, "a.req")), { ...none, stale: new Set([required]) }), { hints: [], required: [], stale: [required] }));
  test("under /tmp, require does not hold", () => assert.deepEqual(select(edit("/private/tmp/a.req")), { hints: [required], required: [], stale: [] }));
  test("an edit whose text matches content is required", () => assert.deepEqual(select(write(join(root, "a.py"), "libx")).required, [lib]));
  test("under /tmp, a content match only hints", () => assert.deepEqual(select(write("/private/tmp/a.py", "libx")).hints, [lib]));
  test("under /tmp, require holds for scratch", () => assert.deepEqual(select(edit("/private/tmp/a.scr")).required, [scratch]));
  test("a cwd match only hints, and never blocks an edit its paths do not match", () => {
    assert.deepEqual(select(edit(join(root, "other.txt"), sub)), { hints: [gateway, repoDoc], required: [], stale: [] });
    assert.deepEqual(select(edit(join(repo, "x.txt"), sub)).required, [repoDoc]);
  });
});

describe("hintText", () => {
  test("a topic trigger gives the listing", () =>
    assert.equal(hintText(matchText(table, "prompt", "topicword")[0]), `Docs: ${topic}/ (matched prompt "topicword").\n- a.md: A`));
  test("another trigger gives the pointer line", () =>
    assert.equal(hintText(matchText(table, "prompt", "reqword")[0]), `Doc: ${required} (matched prompt "reqword").`));
  test("a content trigger names its kind", () => assert.equal(hintText(matchText(table, "content", "libx")[0]), `Doc: ${lib} (matched content "libx").`));
});

describe("a parent directory's docs", () => {
  test("a doc of a parent of the cwd points when its triggers match", () => {
    const event: TriggerEvent = { type: "prompt", cwd: sub, text: "reqword" };
    const { hints } = selectTriggers(matchEvent(table, event), event, { seen: new Set(), read: new Set(), stale: new Set() });
    assert.deepEqual(hints.map(pointerLine), [
      `Doc: ${required} (matched prompt "reqword").`,
      `Doc: ${gateway} (matched path "services/gateway/**").`,
      `Doc: ${repoDoc} (matched path "${repo}/**").`,
    ]);
  });
});
