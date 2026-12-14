import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { git, makeRepo } from "../test/git-fixture.ts";
import { fileIndex, gitBranch, gitRoot, gitRoots, repoName, resolvePath, untrackedFiles } from "./paths.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "paths-")));
after(() => rmSync(tmp, { recursive: true }));
process.env.HOME = tmp;

const repo = join(tmp, "repo");
makeRepo(repo, { "lua/agentic/init.lua": "", "lua/other/init.lua": "", "lua/agentic/ui.lua": "", "top.lua": "", ".gitignore": "ignored.lua\n" });
writeFileSync(join(repo, "untracked.lua"), "");
writeFileSync(join(repo, "ignored.lua"), "");

test("gitRoot gives the nearest directory with .git", () => {
  assert.equal(gitRoot(join(repo, "lua/agentic")), repo);
  assert.equal(gitRoot("/"), undefined);
});

describe("fileIndex", () => {
  test("lists tracked and untracked files, not ignored ones", async () => {
    const index = await fileIndex(repo);
    assert.deepEqual(index.files.sort(), [".gitignore", "lua/agentic/init.lua", "lua/agentic/ui.lua", "lua/other/init.lua", "top.lua", "untracked.lua"]);
  });
});

test("untrackedFiles lists the untracked, not ignored files under a directory that match a glob", async () => {
  writeFileSync(join(repo, "lua/new.lua"), "");
  assert.deepEqual((await untrackedFiles(repo)).sort(), [join(repo, "lua/new.lua"), join(repo, "untracked.lua")]);
  assert.deepEqual(await untrackedFiles(repo, "*.lua"), [join(repo, "untracked.lua")]);
  assert.deepEqual(await untrackedFiles(join(repo, "lua")), [join(repo, "lua/new.lua")]);
  rmSync(join(repo, "lua/new.lua"));
  assert.deepEqual(await untrackedFiles(join(repo, "missing")), []);
});

describe("resolvePath", async () => {
  const index = await fileIndex(repo);
  const cases: [string, ReturnType<typeof resolvePath>][] = [
    ["top.lua", { ok: true, path: join(repo, "top.lua") }],
    ["./top.lua", { ok: true, path: join(repo, "top.lua") }],
    ["ui.lua", { ok: true, path: join(repo, "lua/agentic/ui.lua") }],
    ["agentic/init.lua", { ok: true, path: join(repo, "lua/agentic/init.lua") }],
    ["init.lua", { ok: false, reason: "ambiguous", candidates: ["lua/agentic/init.lua", "lua/other/init.lua"] }],
    ["gentic/ui.lua", { ok: false, reason: "none", candidates: [] }],
    ["ignored.lua", { ok: false, reason: "none", candidates: [] }],
    [join(repo, "top.lua"), { ok: true, path: join(repo, "top.lua") }],
    [join(repo, "missing.lua"), { ok: false, reason: "none", candidates: [] }],
    ["~/repo/top.lua", { ok: true, path: join(repo, "top.lua") }],
  ];
  for (const [input, expected] of cases)
    test(input, () => {
      const got = resolvePath(index, input);
      if (!got.ok) got.candidates.sort();
      assert.deepEqual(got, expected);
    });
  test("without an index only / and ~/ inputs resolve", () => {
    assert.equal(resolvePath(undefined, "top.lua").ok, false);
    assert.equal(resolvePath(undefined, "~/repo/top.lua").ok, true);
  });
});

describe("gitRoots", () => {
  test("a linked worktree has its own root and the main root", async () => {
    const linked = join(tmp, "linked");
    git(repo, "worktree", "add", "-q", linked);
    mkdirSync(join(linked, "lua/sub"), { recursive: true });
    assert.deepEqual(await gitRoots(join(linked, "lua")), { root: linked, main: repo });
    assert.deepEqual(await gitRoots(join(repo, "lua")), { root: repo, main: repo });
  });
  test("submodules and their linked worktrees have their work tree as main root", async () => {
    const leafsrc = join(tmp, "leafsrc");
    const midsrc = join(tmp, "midsrc");
    const outer = join(tmp, "outer");
    const allow = ["-c", "protocol.file.allow=always"];
    makeRepo(leafsrc, { "a.lua": "" });
    makeRepo(midsrc);
    git(midsrc, ...allow, "submodule", "add", "-q", leafsrc, "leaf");
    git(midsrc, "commit", "-qm", "leaf");
    makeRepo(outer);
    git(outer, ...allow, "submodule", "add", "-q", midsrc, "mid");
    git(outer, ...allow, "submodule", "update", "--init", "--recursive", "-q");
    const mid = join(outer, "mid");
    const leaf = join(mid, "leaf");
    assert.deepEqual(await gitRoots(mid), { root: mid, main: mid });
    assert.deepEqual(await gitRoots(leaf), { root: leaf, main: leaf });
    const linked = join(tmp, "mid-wt");
    git(mid, "worktree", "add", "-q", linked);
    assert.deepEqual(await gitRoots(linked), { root: linked, main: mid });
  });
  test("outside a work tree", async () => {
    assert.equal(await gitRoots(tmp), undefined);
  });
});

describe("gitBranch", () => {
  test("the checked-out branch, none when detached or outside a work tree", async () => {
    const branched = join(tmp, "branched");
    makeRepo(branched);
    git(branched, "switch", "-q", "-c", "feature/x");
    assert.equal(await gitBranch(branched), "feature/x");
    git(branched, "switch", "-q", "--detach");
    assert.equal(await gitBranch(branched), undefined);
    assert.equal(await gitBranch(tmp), undefined);
  });
});

describe("repoName", () => {
  test("the origin basename without .git, else the root basename", async () => {
    const ssh = join(tmp, "ssh");
    makeRepo(ssh, {}, "git@github.com:someone/dotfiles.git");
    const https = join(tmp, "https");
    makeRepo(https, {}, "https://example.com/a/b/tool");
    assert.equal(await repoName(ssh), "dotfiles");
    assert.equal(await repoName(https), "tool");
    assert.equal(await repoName(repo), "repo");
  });
});
