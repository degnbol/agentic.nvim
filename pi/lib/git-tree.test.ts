import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { git, makeRepo } from "../test/git-fixture.ts";
import { treeChanges, worktreeTree } from "./git-tree.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "git-tree-")));
after(() => rmSync(tmp, { recursive: true }));
process.env.GIT_CONFIG_GLOBAL = join(tmp, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = t\n\temail = t@t\n[protocol \"file\"]\n\tallow = always\n");

let n_repos = 0;
/** Creates a repository with one commit of `files`, and returns its root. */
function repo(files: Record<string, string>): string {
  const root = join(tmp, `repo${++n_repos}`);
  makeRepo(root, files);
  return root;
}

/** The sha of a blob of `text`. */
const blob = (text: string) => execFileSync("git", ["hash-object", "--stdin"], { input: text, encoding: "utf8" }).trim();
/** The sha of the blob of a work-tree file, without filters. */
const sha = (root: string, path: string) => git(root, "hash-object", "--no-filters", path);

describe("git-tree", () => {
  test("the changes between two trees of a work tree", async () => {
    const root = repo({ "mod.txt": "m\n", "del.txt": "d\n", "dirty.txt": "1\n", ".gitignore": "*.log\n" });
    writeFileSync(join(root, "dirty.txt"), "2\n");
    const index = join(tmp, "index-a");
    const before = await worktreeTree(root, index);
    const dirty = sha(root, "dirty.txt");
    writeFileSync(join(root, "mod.txt"), "M\n");
    writeFileSync(join(root, "new.txt"), "n\n");
    rmSync(join(root, "del.txt"));
    writeFileSync(join(root, "dirty.txt"), "3\n");
    writeFileSync(join(root, "x.log"), "ignored\n");
    symlinkSync("mod.txt", join(root, "link"));
    const changes = await treeChanges(root, before, await worktreeTree(root, index));
    assert.deepEqual(changes, [
      { path: "del.txt", mode: "100644", before: git(root, "rev-parse", "HEAD:del.txt"), after: undefined },
      { path: "dirty.txt", mode: "100644", before: dirty, after: sha(root, "dirty.txt") },
      { path: "link", mode: "120000", before: undefined, after: blob("mod.txt") },
      { path: "mod.txt", mode: "100644", before: git(root, "rev-parse", "HEAD:mod.txt"), after: sha(root, "mod.txt") },
      { path: "new.txt", mode: "100644", before: undefined, after: sha(root, "new.txt") },
    ]);
  });

  test("submodules and embedded repositories are absent; the work tree's index is unchanged", async () => {
    const sub = repo({ "s.txt": "s\n" });
    const root = repo({ "a.txt": "a\n" });
    git(root, "submodule", "add", "-q", sub, "sub");
    git(root, "commit", "-qm", "sub");
    const embedded = join(root, "embedded");
    makeRepo(embedded, { "e.txt": "e\n" });
    const shared = join(root, ".git", "index");
    const stored = readFileSync(shared);
    const index = join(tmp, "index-b");
    const before = await worktreeTree(root, index);
    writeFileSync(join(root, "sub", "s.txt"), "S\n");
    git(join(root, "sub"), "commit", "-qam", "s");
    writeFileSync(join(embedded, "e.txt"), "E\n");
    git(embedded, "commit", "-qam", "e");
    writeFileSync(join(root, "a.txt"), "A\n");
    const changes = await treeChanges(root, before, await worktreeTree(root, index));
    assert.deepEqual(
      changes.map((change) => change.path),
      ["a.txt"],
    );
    assert.deepEqual(readFileSync(shared), stored);
  });

  test("files with the skip-worktree or assume-unchanged bit are read", async () => {
    const root = repo({ "skip.txt": "s\n", "assume.txt": "a\n" });
    git(root, "update-index", "--skip-worktree", "skip.txt");
    git(root, "update-index", "--assume-unchanged", "assume.txt");
    const index = join(tmp, "index-c");
    const before = await worktreeTree(root, index);
    writeFileSync(join(root, "skip.txt"), "S\n");
    writeFileSync(join(root, "assume.txt"), "A\n");
    const changes = await treeChanges(root, before, await worktreeTree(root, index));
    assert.deepEqual(
      changes.map((change) => change.path),
      ["assume.txt", "skip.txt"],
    );
  });

  test("a linked worktree's tree keeps the gitlinks of its own index", async () => {
    const sub = repo({ "s.txt": "s\n" });
    const root = repo({ "a.txt": "a\n" });
    const linked = join(tmp, "linked");
    git(root, "worktree", "add", "-q", "-b", "side", linked);
    git(linked, "submodule", "add", "-q", sub, "sub");
    git(linked, "commit", "-qm", "sub");
    rmSync(join(linked, "sub"), { recursive: true });
    mkdirSync(join(linked, "sub"));
    const tree = await worktreeTree(linked, join(tmp, "index-d"));
    assert.equal(git(linked, "ls-tree", "--name-only", tree, "sub"), "sub");
  });
});
