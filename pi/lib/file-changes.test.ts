import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { git, makeRepo } from "../test/git-fixture.ts";
import { captureState, changedFiles, type FileScope } from "./file-changes.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "file-changes-")));
after(() => rmSync(tmp, { recursive: true }));

let n_repos = 0;
/** Creates a repository with one commit of `files`, and returns its root. */
function repo(files: Record<string, string>): string {
  const root = join(tmp, `repo${++n_repos}`);
  makeRepo(root, files);
  return root;
}

/** The changes of `act` in `scope`, as `op path` lines with the texts before and after, and the capped units. */
async function changes(scope: Partial<FileScope>, act: () => void) {
  const full = { paths: [], git: [], folders: [], ...scope };
  const before = await captureState(full);
  act();
  const result = changedFiles(before, await captureState(full, before));
  return { changed: result.changed.map((c) => [c.op, c.path, c.before, c.after]), capped: result.capped };
}

test("index-only operations give no change", async () => {
  const root = repo({ "a.txt": "a\n" });
  writeFileSync(join(root, "a.txt"), "A\n");
  writeFileSync(join(root, "new.txt"), "n\n");
  const index = () => statSync(join(root, ".git", "index")).mtimeMs;
  for (const act of [["add", "-A"], ["commit", "-q", "-m", "c"], ["reset", "-q", "--mixed", "HEAD~1"]])
    assert.deepEqual(await changes({ git: [{ root }] }, () => git(root, ...act)), { changed: [], capped: [] }, act[0]);
  // A file whose index stat is stale: status would refresh the index.
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", "a.txt");
  writeFileSync(join(root, "a.txt"), "a\n");
  const mtime = index();
  assert.deepEqual(await changes({ git: [{ root }] }, () => {}), { changed: [], capped: [] });
  assert.equal(index(), mtime);
});

test("a dirty file that turns clean, and files that checkout and reset --hard change", async () => {
  const root = repo({ "a.txt": "a\n", "b.txt": "b\n" });
  writeFileSync(join(root, "a.txt"), "A\n");
  assert.deepEqual((await changes({ git: [{ root }] }, () => git(root, "stash", "-q"))).changed, [["edit", join(root, "a.txt"), "A\n", "a\n"]]);
  writeFileSync(join(root, "b.txt"), "B\n");
  git(root, "commit", "-qam", "B");
  const b = join(root, "b.txt");
  assert.deepEqual((await changes({ git: [{ root }] }, () => git(root, "checkout", "-q", "HEAD~1"))).changed, [["edit", b, "B\n", "b\n"]]);
  assert.deepEqual((await changes({ git: [{ root }] }, () => git(root, "reset", "-q", "--hard", "main"))).changed, [["edit", b, "b\n", "B\n"]]);
});

test("creates in an untracked directory, deletes, a directory replaced by a file, and pathspecs", async () => {
  const root = repo({ "a.txt": "a\n", "sub/s.txt": "s\n", "d/x": "x\n" });
  mkdirSync(join(root, "out"));
  writeFileSync(join(root, "out", "old.txt"), "o\n");
  const act = () => {
    writeFileSync(join(root, "out", "new.txt"), "n\n");
    rmSync(join(root, "a.txt"));
    writeFileSync(join(root, "sub", "s.txt"), "S\n");
    rmSync(join(root, "d"), { recursive: true });
    writeFileSync(join(root, "d"), "\uFEFFd\n");
  };
  assert.deepEqual((await changes({ git: [{ root }] }, act)).changed, [
    ["delete", join(root, "a.txt"), "a\n", undefined],
    ["create", join(root, "d"), undefined, "\uFEFFd\n"],
    ["delete", join(root, "d/x"), "x\n", undefined],
    ["create", join(root, "out", "new.txt"), undefined, "n\n"],
    ["edit", join(root, "sub", "s.txt"), "s\n", "S\n"],
  ]);
  writeFileSync(join(root, "a.txt"), "a\n");
  assert.deepEqual((await changes({ git: [{ root, pathspecs: ["sub"] }] }, () => writeFileSync(join(root, "a.txt"), "x\n"))).changed, []);
});

test("paths and folders; a folder over the cap is capped", async () => {
  const dir = join(tmp, "folder");
  mkdirSync(join(dir, "deep"), { recursive: true });
  writeFileSync(join(dir, "deep", "f"), "f\n");
  const lone = join(tmp, "lone.txt");
  writeFileSync(lone, "1\n");
  const act = () => {
    writeFileSync(join(dir, "deep", "f"), "F\n");
    writeFileSync(lone, "2\n");
  };
  assert.deepEqual((await changes({ paths: [lone], folders: [dir] }, act)).changed, [
    ["edit", join(dir, "deep", "f"), undefined, "F\n"],
    ["edit", lone, "1\n", "2\n"],
  ]);
  for (let k = 0; k <= 20_000; k++) writeFileSync(join(dir, `${k}`), "");
  assert.deepEqual(await changes({ folders: [dir] }, () => {}), { changed: [], capped: [dir] });
});
