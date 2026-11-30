import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type Change, changedSnapshot, checkChanges, type GrantEnv, grantRefusal } from "./check.ts";
import type { EditRecord } from "./edits.ts";
import { compileScope } from "./scope.ts";

for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];

const base = realpathSync(mkdtempSync(join(tmpdir(), "grant-")));
after(() => rmSync(base, { recursive: true }));
const repo = join(base, "repo");
const scratch = join(base, "scratch");
const broken = join(base, "broken");
const outside = join(base, "outside");
for (const dir of [repo, scratch, broken, outside]) mkdirSync(dir);
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
git("init", "-q");
writeFileSync(join(repo, "clean.md"), "1\n2\n3\n");
writeFileSync(join(repo, "dirty.md"), "1\n2\n3\n4\n5\n6\n");
symlinkSync("dirty.md", join(repo, "link.md"));
git("add", "clean.md", "dirty.md", "link.md");
git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "x");
writeFileSync(join(repo, "dirty.md"), "1\nuser\n3\n4\nclaude\n6\n");
writeFileSync(join(repo, "untracked.md"), "u\n");
symlinkSync(join(repo, ".git/hooks"), join(repo, "hooks"));
writeFileSync(join(scratch, "x"), "s\n");
symlinkSync(join(repo, "dirty.md"), join(scratch, "to-dirty"));
// A .git file that names no repository: git cannot answer below it.
writeFileSync(join(broken, ".git"), "gitdir: /nonexistent\n");
writeFileSync(join(broken, "x"), "b\n");
mkdirSync(join(scratch, "dir"));
writeFileSync(join(scratch, "dir/keep"), "k\n");
// A granted directory that links outside, where a link points back into the repo.
symlinkSync(outside, join(repo, "out"));
symlinkSync(join(repo, "clean.md"), join(outside, "back.md"));

const env = (over: Partial<GrantEnv> = {}): GrantEnv => ({
  scopes: [compileScope(repo, "repo"), compileScope(scratch, "scratch"), compileScope(broken, "broken")],
  tmpRoots: [scratch, broken],
  protectedPaths: [],
  edits: [],
  tmpCleanup: true,
  ...over,
});

/** The refusal's detail, or `ok`. */
async function check(changes: Change[], over: Partial<GrantEnv> = {}): Promise<string> {
  return (await grantRefusal(changes, env(over)))?.detail ?? "ok";
}

test("a write clears for a new or clean tracked file in a grant", async () => {
  assert.equal(await check([{ kind: "write", path: join(repo, "sub/new.md") }]), "ok");
  assert.equal(await check([{ kind: "write", path: join(repo, "clean.md") }]), "ok");
  assert.equal(await check([{ kind: "write", path: join(base, "elsewhere.md") }]), "not in a grant scope");
  assert.equal(await check([{ kind: "write", path: "repo/clean.md" }]), "a relative path");
});

test("a write of a dirty or untracked file does not clear", async () => {
  assert.equal(await check([{ kind: "write", path: join(repo, "dirty.md") }]), "the file has unstaged changes");
  assert.equal(await check([{ kind: "write", path: join(repo, "untracked.md") }]), "the file is not tracked by git");
});

test("a write through a link is judged by the file it lands on", async () => {
  assert.equal(await check([{ kind: "write", path: join(repo, "link.md") }]), "the file has unstaged changes");
  assert.equal(await check([{ kind: "write", path: join(scratch, "to-dirty") }]), "the file has unstaged changes");
  assert.equal(await check([{ kind: "write", path: join(repo, "hooks/pre-commit") }]), "not in a grant scope");
});

test("a delete acts on a link itself, which must be granted too", async () => {
  assert.equal(await check([{ kind: "delete", path: join(repo, "link.md") }]), "ok");
  assert.equal(await check([{ kind: "delete", path: join(repo, "out/back.md") }]), "not in a grant scope");
  assert.equal(await check([{ kind: "delete", path: join(repo, "dirty.md") }]), "the file has unstaged changes");
});

test("a protected path never clears, in literal or resolved form", async () => {
  assert.equal(await check([{ kind: "write", path: join(repo, "sub/new.md") }], { protectedPaths: [join(repo, "sub")] }), "a protected path");
  assert.equal(await check([{ kind: "write", path: join(repo, "link.md") }], { protectedPaths: [join(repo, "dirty.md")] }), "a protected path");
  assert.equal(await check([{ kind: "write", path: join(repo, "clean.md") }], { protectedPaths: [join(outside, "back.md")] }), "a protected path");
});

test("when git cannot answer, an existing file does not clear, scratch included", async () => {
  assert.equal(await check([{ kind: "write", path: join(broken, "x") }]), "git cannot tell the file's state");
  assert.equal(await check([{ kind: "write", path: join(broken, "new") }]), "ok");
});

test("scratch takes writes; a delete of scratch clears only after a write of it in the same command", async () => {
  const x = join(scratch, "x");
  assert.equal(await check([{ kind: "write", path: x }]), "ok");
  assert.match(await check([{ kind: "delete", path: x }]), /did not write/);
  assert.equal(await check([{ kind: "write", path: x }, { kind: "delete", path: x }]), "ok");
  assert.match(await check([{ kind: "write", path: x }, { kind: "delete", path: x }], { tmpCleanup: false }), /tmpCleanup off/);
  const dir = join(scratch, "dir");
  assert.equal(await check([{ kind: "write", path: dir }, { kind: "delete", path: dir }]), "a delete of a directory");
});

test("a change refuses when its file changes or its path resolves elsewhere after the check", async () => {
  const x = join(scratch, "x");
  const before = await checkChanges([{ kind: "write", path: x }], env());
  assert.ok("snapshots" in before);
  assert.equal(changedSnapshot(before.snapshots), undefined);
  writeFileSync(x, "changed, longer\n");
  assert.equal(changedSnapshot(before.snapshots)?.detail, "the file changed during the check");
  const link = join(scratch, "moving");
  symlinkSync(join(scratch, "x"), link);
  const linked = await checkChanges([{ kind: "write", path: link }], env());
  assert.ok("snapshots" in linked);
  rmSync(link);
  symlinkSync(join(repo, "dirty.md"), link);
  assert.equal(changedSnapshot(linked.snapshots)?.detail, "the file changed during the check");
});

test("an edit of a file that cannot be read refuses", async () => {
  const locked = join(scratch, "locked");
  writeFileSync(locked, "a\n");
  chmodSync(locked, 0o000);
  assert.match(await check([{ kind: "edit", path: locked, edits: [{ oldText: "a", newText: "b" }] }]), /cannot be read/);
  chmodSync(locked, 0o600);
});

test("an edit of a dirty file clears only where it keeps the user's lines", async () => {
  const dirty = join(repo, "dirty.md");
  const edit = (oldText: string, newText: string): Change[] => [{ kind: "edit", path: dirty, edits: [{ oldText, newText }] }];
  assert.equal(await check(edit("1\n", "one\n")), "ok");
  assert.equal(await check(edit("user\n", "x\n")), "the edit overlaps unstaged changes");
  assert.equal(await check(edit("user\n", "user\nmore\n")), "ok");
  assert.equal(await check(edit("absent\n", "absent\nmore\n")), "could not locate the edit target");
  const owned: EditRecord = { path: dirty, startLine: 5, lines: ["claude"] };
  assert.equal(await check(edit("claude\n", "next\n")), "the edit overlaps unstaged changes");
  assert.equal(await check(edit("claude\n", "next\n"), { edits: [owned] }), "ok");
  assert.equal(await check(edit("claude\n", "next\n"), { edits: [{ ...owned, lines: ["changed"] }] }), "the edit overlaps unstaged changes");
});
