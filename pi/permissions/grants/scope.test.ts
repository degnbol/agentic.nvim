import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { compileScope, isBelowAny, resolvePath, resolveScopeInput, scopeContains, wideScopeReason } from "./scope.ts";

// A git hook sets GIT_DIR and others, which would point the git calls at the hook's repository.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];

const root = realpathSync(mkdtempSync(join(tmpdir(), "scope-")));
after(() => rmSync(root, { recursive: true }));
mkdirSync(join(root, "real/sub"), { recursive: true });
symlinkSync(join(root, "real"), join(root, "link"));
symlinkSync(join(root, "nowhere"), join(root, "broken"));

test("resolvePath follows symlinked parents of a path that need not exist", () => {
  assert.equal(resolvePath(join(root, "link/sub/new/file")), join(root, "real/sub/new/file"));
  assert.equal(resolvePath(`${root}/link/../x`), undefined);
  assert.equal(resolvePath(join(root, "broken/x")), undefined);
  writeFileSync(join(root, "file"), "");
  assert.equal(resolvePath(join(root, "file/x")), undefined);
});

test("a literal scope covers itself and what is below it, in literal and resolved form", () => {
  const scope = compileScope(join(root, "link"), "link");
  assert.ok(scopeContains(scope, join(root, "link")));
  assert.ok(scopeContains(scope, join(root, "link/sub/x")));
  assert.ok(scopeContains(scope, join(root, "real/sub/x")));
  assert.ok(!scopeContains(scope, join(root, "linked")));
  assert.ok(!scopeContains(scope, join(root, "other/x")));
});

test("a glob scope covers only the paths it matches", () => {
  const scope = compileScope(join(root, "real/*.md"), "md");
  assert.ok(scopeContains(scope, join(root, "real/a.md")));
  assert.ok(!scopeContains(scope, join(root, "real/sub/a.md")));
  assert.ok(!scopeContains(scope, join(root, "real/a.md/x")));
});

test("a hidden part below the root is out unless the pattern names it", () => {
  assert.ok(!scopeContains(compileScope(root, "r"), join(root, ".git/hooks/x")));
  assert.ok(!scopeContains(compileScope(root, "r"), join(root, "a/.env")));
  const github = compileScope(join(root, "**/.github/**"), "gh");
  assert.ok(scopeContains(github, join(root, "a/.github/workflows/x.yml")));
  assert.ok(!scopeContains(github, join(root, "a/.git/x")));
  assert.ok(scopeContains(compileScope(join(root, ".config"), "c"), join(root, ".config/x")));
});

test("isBelowAny excludes the root itself", () => {
  assert.ok(isBelowAny("/tmp/x", ["/tmp"]));
  assert.ok(!isBelowAny("/tmp", ["/tmp"]));
  assert.ok(!isBelowAny("/tmpx/y", ["/tmp"]));
});

test("wideScopeReason flags home and top-level directories, not temp roots", () => {
  assert.equal(wideScopeReason(compileScope(homedir(), "~"), []), "covers $HOME");
  assert.match(wideScopeReason(compileScope("/usr", "/usr"), []) ?? "", /top-level/);
  assert.equal(wideScopeReason(compileScope("/tmp", "/tmp"), ["/tmp"]), undefined);
  assert.equal(wideScopeReason(compileScope(join(root, "real"), "r"), []), undefined);
});

test("resolveScopeInput expands ~, variables, relative paths and root", () => {
  process.env.SCOPE_TEST_DIR = "/data";
  delete process.env.SCOPE_TEST_UNSET;
  assert.deepEqual(resolveScopeInput("~/x", "/w"), { pattern: join(homedir(), "x") });
  assert.deepEqual(resolveScopeInput("$SCOPE_TEST_DIR/a", "/w"), { pattern: "/data/a" });
  assert.deepEqual(resolveScopeInput("${SCOPE_TEST_DIR}", "/w"), { pattern: "/data" });
  assert.deepEqual(resolveScopeInput("$SCOPE_TEST_UNSET", "/w"), { error: "$SCOPE_TEST_UNSET not set" });
  assert.deepEqual(resolveScopeInput(".", "/w/r"), { pattern: "/w/r" });
  assert.deepEqual(resolveScopeInput("src/*.ts", "/w/r"), { pattern: "/w/r/src/*.ts" });
  assert.deepEqual(resolveScopeInput("root", join(root, "real")), { error: "no git root" });
  execFileSync("git", ["-C", join(root, "real"), "init", "-q"]);
  assert.deepEqual(resolveScopeInput("root", join(root, "real/sub")), { pattern: join(root, "real") });
});
