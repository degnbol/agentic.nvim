import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { git, makeRepo } from "../test/git-fixture.ts";
import { fileIndex } from "../lib/paths.ts";
import { fromStored, type PathCtx, readRegistry, registerRepo, toStored } from "./repos.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "repos-")));
after(() => rmSync(tmp, { recursive: true }));
process.env.HOME = join(tmp, "home");
process.env.XDG_STATE_HOME = join(tmp, "state");
const registryFile = join(tmp, "state/agents/repos.yaml");

const app = join(tmp, "home/src/app");
const lib = join(tmp, "home/src/lib");
makeRepo(app, { "lua/agentic/init.lua": "", "lua/other/init.lua": "", "README.md": "" }, "git@example.com:me/app.git");
makeRepo(lib, { "src/util.ts": "" });
const subsrc = join(tmp, "subsrc");
makeRepo(subsrc, { "x.ts": "" });
git(app, "-c", "protocol.file.allow=always", "submodule", "add", "-q", subsrc, "sub");
mkdirSync(join(tmp, "home/notes"), { recursive: true });
writeFileSync(join(tmp, "home/notes/todo.md"), "");

beforeEach(() => rmSync(registryFile, { force: true }));

describe("registerRepo", () => {
  test("records the main root under the repo name", async () => {
    assert.equal(await registerRepo(join(app, "lua")), "app");
    assert.deepEqual(await readRegistry(), new Map([["app", app]]));
  });
  test("a linked worktree registers its main worktree", async () => {
    const linked = join(tmp, "app-wt");
    git(app, "worktree", "add", "-q", linked);
    assert.equal(await registerRepo(linked), "app");
    assert.deepEqual(await readRegistry(), new Map([["app", app]]));
  });
  test("a submodule registers its work tree", async () => {
    assert.equal(await registerRepo(join(app, "sub")), "subsrc");
    assert.deepEqual(await readRegistry(), new Map([["subsrc", join(app, "sub")]]));
  });
  test("a name registered with another existing root is an error naming both", async () => {
    const clash = join(tmp, "clash/app");
    makeRepo(clash);
    await registerRepo(app);
    await assert.rejects(registerRepo(clash), (e: Error) => e.message.includes(app) && e.message.includes(clash));
  });
  test("a registered root that no longer exists is replaced", async () => {
    const old = join(tmp, "moved/lib");
    mkdirSync(old, { recursive: true });
    mkdirSync(dirname(registryFile), { recursive: true });
    writeFileSync(registryFile, `lib: ${old}\n`);
    rmSync(old, { recursive: true });
    assert.equal(await registerRepo(lib), "lib");
    assert.equal(readFileSync(registryFile, "utf8"), `lib: ${lib}\n`);
  });
  test("a registered root that is now a symlink to the root is replaced by the root", async () => {
    const link = join(tmp, "link-lib");
    symlinkSync(lib, link);
    mkdirSync(dirname(registryFile), { recursive: true });
    writeFileSync(registryFile, `lib: ${link}\n`);
    assert.equal(await registerRepo(lib), "lib");
    assert.equal(readFileSync(registryFile, "utf8"), `lib: ${lib}\n`);
  });
});

describe("toStored and fromStored", async () => {
  await registerRepo(lib);
  const registry = await readRegistry();
  const index = await fileIndex(app);
  const repoCtx: PathCtx = { root: app, repo: "app", index, registry, store: "repo" };
  const globalCtx: PathCtx = { ...repoCtx, store: "global" };
  const none = { ok: false, reason: "none", candidates: [] };
  const cases: [string, PathCtx, boolean, unknown][] = [
    ["README.md", repoCtx, false, { ok: true, path: "README.md" }],
    ["agentic/init.lua", repoCtx, false, { ok: true, path: "lua/agentic/init.lua" }],
    ["init.lua", repoCtx, true, { ok: false, reason: "ambiguous", candidates: ["lua/agentic/init.lua", "lua/other/init.lua"] }],
    ["lua/new.lua", repoCtx, false, none],
    ["lua/new.lua", repoCtx, true, { ok: true, path: "lua/new.lua" }],
    ["README.md", globalCtx, false, { ok: true, path: "app:README.md" }],
    ["lib:util.ts", repoCtx, false, { ok: true, path: "lib:src/util.ts" }],
    ["app:README.md", repoCtx, false, { ok: true, path: "README.md" }],
    ["nope:x.ts", repoCtx, true, none],
    ["../lib/src/util.ts", repoCtx, false, none],
    ["../lib/src/util.ts", repoCtx, true, { ok: true, path: "lib:src/util.ts" }],
    ["sub/x.ts", repoCtx, false, none],
    ["sub/x.ts", repoCtx, true, { ok: true, path: "subsrc:x.ts" }],
    [join(lib, "src/util.ts"), repoCtx, false, { ok: true, path: "lib:src/util.ts" }],
    [join(app, "lua/new.lua"), repoCtx, false, none],
    [join(app, "lua/new.lua"), repoCtx, true, { ok: true, path: "lua/new.lua" }],
    ["~/notes/todo.md", repoCtx, false, { ok: true, path: "~/notes/todo.md" }],
    [join(tmp, "elsewhere.md"), repoCtx, true, { ok: false, reason: "outside", candidates: [] }],
    ["README.md", { registry, store: "global" }, true, none],
  ];
  for (const [input, ctx, allowNew, expected] of cases)
    test(`${input} (${ctx.store}${ctx.root ? "" : ", outside git"}${allowNew ? ", new allowed" : ""})`, async () => {
      const got = await toStored(input, ctx, allowNew);
      if (!got.ok) got.candidates.sort();
      assert.deepEqual(got, expected);
    });

  test("an absolute path in an unregistered repo registers it", async () => {
    const fresh = join(tmp, "home/src/fresh");
    makeRepo(fresh, { "x.ts": "" });
    assert.deepEqual(await toStored(join(fresh, "x.ts"), repoCtx, false), { ok: true, path: "fresh:x.ts" });
    assert.equal((await readRegistry()).get("fresh"), fresh);
  });

  test("fromStored", () => {
    const both = new Map([...registry, ["app", app]]);
    assert.equal(fromStored("README.md", "app", both), join(app, "README.md"));
    assert.equal(fromStored("lib:src/util.ts", "app", both), join(lib, "src/util.ts"));
    assert.equal(fromStored("lib:src/util.ts", undefined, both), join(lib, "src/util.ts"));
    assert.equal(fromStored("~/notes/todo.md", undefined, both), join(tmp, "home/notes/todo.md"));
    assert.equal(fromStored("README.md", undefined, both), undefined);
    assert.equal(fromStored("gone:x", "app", both), undefined);
  });
});
