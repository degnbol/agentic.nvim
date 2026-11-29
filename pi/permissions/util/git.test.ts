import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { diffHunks, findGitRoot, isTracked } from "./git.ts";

// A git hook sets GIT_DIR and others, which would point these git calls at the hook's repository.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];

const root = realpathSync(mkdtempSync(join(tmpdir(), "git-test-")));
after(() => rmSync(root, { recursive: true }));
const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
git("init", "-q");
mkdirSync(join(root, "sub"));
writeFileSync(join(root, "sub/a.txt"), "1\n2\n3\n4\n5\n");
git("add", "sub/a.txt");
git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a");

test("findGitRoot gives the nearest directory with .git", () => {
  assert.equal(findGitRoot(join(root, "sub/a.txt")), root);
  assert.equal(findGitRoot("/"), undefined);
});

test("isTracked reads the index again after it changes", async () => {
  const b = join(root, "b.txt");
  writeFileSync(b, "b\n");
  assert.equal(await isTracked(root, join(root, "sub/a.txt")), true);
  assert.equal(await isTracked(root, b), false);
  git("add", "b.txt");
  assert.equal(await isTracked(root, b), true);
});

test("isTracked and diffHunks give undefined when git fails", async () => {
  const plain = mkdtempSync(join(tmpdir(), "no-git-"));
  try {
    assert.equal(await isTracked(plain, join(plain, "a")), undefined);
    assert.equal(await diffHunks(plain, join(plain, "a")), undefined);
  } finally {
    rmSync(plain, { recursive: true });
  }
});

test("diffHunks gives the unstaged line ranges in the new file", async () => {
  const a = join(root, "sub/a.txt");
  assert.deepEqual(await diffHunks(root, a), []);
  writeFileSync(a, "1\nX\nY\n3\n5\n");
  assert.deepEqual(await diffHunks(root, a), [
    { startLine: 2, endLine: 3, count: 2 },
    { startLine: 4, endLine: 4, count: 0 },
  ]);
});

test("diffHunks gives undefined for a changed binary file", async () => {
  const bin = join(root, "bin.dat");
  writeFileSync(bin, Buffer.from([0, 1, 2]));
  git("add", "bin.dat");
  writeFileSync(bin, Buffer.from([0, 3, 4]));
  assert.equal(await diffHunks(root, bin), undefined);
});
