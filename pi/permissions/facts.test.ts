import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { FileRecord } from "../lib/ledger.ts";
import { ledgerCalls } from "../test/ledger-fixture.ts";
import { type EffectTarget, type FactName, type FactsEnv, type TargetFacts, targetFacts } from "./facts.ts";
import { compileScope } from "./grants/scope.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "facts-")));
after(() => rmSync(base, { recursive: true }));
const repo = join(base, "repo");
const scratch = join(base, "scratch");
const broken = join(base, "broken");
const outside = join(base, "outside");
for (const dir of [repo, scratch, broken, outside]) mkdirSync(dir);
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
git("init", "-q");
writeFileSync(join(repo, ".gitignore"), "ignored.md\n");
writeFileSync(join(repo, "clean.md"), "1\n2\n3\n");
writeFileSync(join(repo, "dirty.md"), "1\n2\n3\n4\n5\n6\n");
writeFileSync(join(repo, "owned.md"), "1\n2\n3\n");
git("add", ".gitignore", "clean.md", "dirty.md", "owned.md");
git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "x");
writeFileSync(join(repo, "dirty.md"), "1\nuser\n3\n4\nclaude\n6\n");
writeFileSync(join(repo, "untracked.md"), "u\n");
writeFileSync(join(repo, "ignored.md"), "i\n");
mkdirSync(join(repo, "sub"));
writeFileSync(join(scratch, "x"), "s\n");
// A .git file that names no repository: git cannot answer below it.
writeFileSync(join(broken, ".git"), "gitdir: /nonexistent\n");
writeFileSync(join(broken, "x"), "b\n");
// A granted directory that links outside every grant.
writeFileSync(join(outside, "o.md"), "o\n");
symlinkSync(outside, join(repo, "out"));
symlinkSync(join(repo, "clean.md"), join(scratch, "to-clean"));

const env = (over: Partial<FactsEnv> = {}): FactsEnv => ({
  cwd: repo,
  scopes: [compileScope(repo, "repo"), compileScope(scratch, "scratch"), compileScope(broken, "broken")],
  tmpRoots: [scratch, broken],
  records: [],
  ...over,
});

const NAMES: FactName[] = ["exists", "directory", "tracked", "dirty", "recoverable", "ignored", "written_earlier"];

/** Every fact of a target, the unknown ones left out. */
async function facts(target: EffectTarget, over: Partial<FactsEnv> = {}, written: string[] = []): Promise<TargetFacts> {
  const source = targetFacts(target, new Set(written), env(over));
  const known = await Promise.all(NAMES.map(async (name) => [name, await source.fact(name)] as const));
  return { ...Object.fromEntries(known.filter(([, v]) => v !== undefined)), scopes: source.scopes() } as TargetFacts;
}

/** The facts without the scope set, and the scopes as a sorted list. */
const plain = (f: TargetFacts) => ({ ...f, scopes: [...f.scopes].sort() });

test("a tracked clean file: recoverable, in the granted and project scopes", async () => {
  assert.deepEqual(plain(await facts({ path: join(repo, "clean.md"), mode: "truncate" })), {
    exists: true,
    directory: false,
    tracked: true,
    dirty: false,
    recoverable: true,
    ignored: false,
    written_earlier: false,
    scopes: ["granted", "project"],
  });
});

test("a tracked dirty file is not recoverable by a write, delete or edit of the user's lines", async () => {
  const dirty = join(repo, "dirty.md");
  for (const mode of ["truncate", "modify", "delete"] as const) {
    const f = await facts({ path: dirty, mode });
    assert.equal(f.dirty, true, mode);
    assert.equal(f.recoverable, false, mode);
  }
  const edit = (oldText: string) => facts({ path: dirty, mode: "modify", replacements: [{ oldText, newText: "x\n" }] });
  assert.equal((await edit("user\n")).recoverable, false);
  assert.equal((await edit("1\n")).recoverable, true);
});

test("an edit of unstaged lines that the session's records own is recoverable, also lines its bash call wrote", async () => {
  const path = join(repo, "owned.md");
  const records: FileRecord[] = [];
  const calls = ledgerCalls(repo, "facts", (type, data) => type === "file-access" && records.push(data as FileRecord));
  await calls.edit(path, "2\n", "claude\nclaude 2\n");
  await calls.bash("perl -pi -e 's/^3$/sed/' owned.md");
  for (const oldText of ["claude\n", "sed\n"]) {
    const edit = { path, mode: "modify" as const, replacements: [{ oldText, newText: "next\n" }] };
    assert.equal((await facts(edit)).recoverable, false, oldText);
    assert.equal((await facts(edit, { records })).recoverable, true, oldText);
  }
});

test("untracked and ignored files", async () => {
  const untracked = await facts({ path: join(repo, "untracked.md"), mode: "truncate" });
  assert.deepEqual([untracked.tracked, untracked.ignored, untracked.recoverable], [false, false, false]);
  const ignored = await facts({ path: join(repo, "ignored.md"), mode: "truncate" });
  assert.deepEqual([ignored.tracked, ignored.ignored], [false, true]);
  const created = await facts({ path: join(repo, "sub/new.md"), mode: "truncate" });
  assert.deepEqual([created.exists, created.recoverable], [false, true]);
});

test("below a temp root: the tmp scope; scratch writes are recoverable, scratch deletes not", async () => {
  const x = join(scratch, "x");
  const write = await facts({ path: x, mode: "truncate" });
  assert.deepEqual([write.recoverable, [...write.scopes].sort()], [true, ["granted", "tmp"]]);
  assert.equal((await facts({ path: x, mode: "delete" })).recoverable, false);
});

test("written_earlier holds for a path an earlier write of the call names", async () => {
  const x = join(scratch, "x");
  assert.equal((await facts({ path: x, mode: "delete" }, {}, [x])).written_earlier, true);
  assert.equal((await facts({ path: x, mode: "delete" }, {}, [join(scratch, "y")])).written_earlier, false);
});

test("outside every grant, and through a link out of a grant, no granted scope", async () => {
  assert.deepEqual([...(await facts({ path: join(base, "elsewhere.md"), mode: "truncate" })).scopes], []);
  const linked = await facts({ path: join(repo, "out/o.md"), mode: "truncate" });
  assert.ok(!linked.scopes.has("granted"));
  assert.ok(!linked.scopes.has("project"));
});

test("a scope holds a link only when it holds the link and the file it points to", async () => {
  const link = join(scratch, "to-clean");
  assert.deepEqual([...(await facts({ path: link, mode: "truncate" })).scopes].sort(), ["granted"]);
  assert.deepEqual([...(await facts({ path: link, mode: "delete" })).scopes].sort(), ["granted"]);
});

test("a dir target: exists, directory and ignored, no git file facts", async () => {
  assert.deepEqual(plain(await facts({ dir: join(repo, "sub") })), {
    exists: true,
    directory: true,
    ignored: false,
    written_earlier: false,
    scopes: ["granted", "project"],
  });
});

test("when git fails, the git facts are undefined", async () => {
  const f = await facts({ path: join(broken, "x"), mode: "truncate" });
  assert.deepEqual([f.exists, f.tracked, f.dirty, f.recoverable, f.ignored], [true, undefined, undefined, undefined, undefined]);
});

test("a path that does not resolve has no facts and no scope", async () => {
  const f = await facts({ path: `${repo}/../repo/clean.md`, mode: "truncate" });
  assert.deepEqual(plain(f), { written_earlier: false, scopes: [] });
});

test("an edit of a file that cannot be read has no git facts", async () => {
  const locked = join(scratch, "locked");
  writeFileSync(locked, "a\n");
  chmodSync(locked, 0o000);
  const f = await facts({ path: locked, mode: "modify", replacements: [{ oldText: "a", newText: "b" }] });
  chmodSync(locked, 0o600);
  assert.deepEqual([f.exists, f.recoverable], [true, undefined]);
});
