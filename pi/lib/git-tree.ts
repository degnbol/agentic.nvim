// Git trees of a work tree's files, made on a private index so that the
// work tree's own index stays as it is, and the changes between two trees.
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { run } from "./git-commit.ts";

/** The file mode of a gitlink: a submodule's or an embedded repository's commit. */
const GITLINK = "160000";

/**
 * Runs git and returns its trimmed stdout.
 *
 * @param root The root of a work tree.
 * @param args The git arguments.
 * @param env Variables added to the environment.
 *
 * @throws {Error} When git exits non-zero.
 */
async function gitOk(root: string, args: string[], env?: Record<string, string>): Promise<string> {
  const result = await run(root, args, { env });
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** The source of a private index's seed. */
interface Seed {
  /** The work tree's index file that the private index was copied from. */
  shared: string;
  /** The stat data of `shared` at the copy, from `stampOf`. */
  stamp: string;
  /** The paths of the gitlinks of `shared`, to leave out. */
  gitlinks: string[];
}

/** The seed of each private index seeded by this process. */
const seeds = new Map<string, Seed>();

/** Returns the stat data of a file that tells a change of it, or `none` for no file. */
function stampOf(file: string): string {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat === undefined ? "none" : `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
}

/**
 * Returns the tree of the files of a work tree as `git add -A` stages them:
 * tracked and untracked files that git does not ignore, after git's clean
 * filters, skip-worktree and assume-unchanged files included. Submodules
 * and embedded repositories are left out. The work tree's own index stays
 * as it is.
 *
 * @param root The root of the work tree.
 * @param index The private index file to stage on; its directory is
 *              created. It is kept, so that a later call reads only the
 *              files whose stat data changed.
 *
 * @returns The sha of the tree.
 *
 * @throws {Error} When git fails.
 */
export async function worktreeTree(root: string, index: string): Promise<string> {
  const env = { GIT_INDEX_FILE: index };
  const gitlinks = await seed(root, index);
  const excluded = gitlinks.map((path) => `:(exclude,literal)${path}`);
  await gitOk(root, ["add", "-A", "--", ".", ...excluded], { ...env, GIT_LITERAL_PATHSPECS: "0" });
  return gitOk(root, ["write-tree"], env);
}

/**
 * Seeds a private index from the work tree's index, unless the private
 * index exists and the work tree's index is unchanged since this process
 * seeded it.
 *
 * @param root The root of the work tree.
 * @param index The private index file; its directory is created.
 *
 * @returns The paths of the gitlinks of the work tree's index.
 *
 * @throws {Error} When git fails.
 */
async function seed(root: string, index: string): Promise<string[]> {
  const known = seeds.get(index);
  const shared = known?.shared ?? (await gitOk(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]));
  const stamp = stampOf(shared);
  if (known?.stamp === stamp && existsSync(index)) return known.gitlinks;
  mkdirSync(dirname(index), { recursive: true });
  try {
    copyFileSync(shared, index);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    rmSync(index, { force: true });
  }
  const env = { GIT_INDEX_FILE: index };
  const gitlinks: string[] = [];
  const flagged: string[] = [];
  // `<tag> <mode> <sha> <stage>\t<path>`: tag `S` is skip-worktree, a lowercase tag assume-unchanged.
  for (const line of (await gitOk(root, ["ls-files", "-s", "-v", "-z"], env)).split("\0")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const [tag, mode] = line.slice(0, tab).split(" ");
    const path = line.slice(tab + 1);
    if (mode === GITLINK) gitlinks.push(path);
    else if (tag === "S" || tag !== tag.toUpperCase()) flagged.push(line.slice(tag.length + 1));
  }
  if (flagged.length) {
    // An entry set again from `--index-info` has no bits; `--no-skip-worktree` with `--stdin` leaves them.
    const result = await run(root, ["update-index", "-z", "--index-info"], { env, input: `${flagged.join("\0")}\0` });
    if (result.code !== 0) throw new Error(`git update-index failed: ${result.stderr.trim()}`);
  }
  seeds.set(index, { shared, stamp, gitlinks });
  return gitlinks;
}

/** A path that differs between two trees. */
export interface TreeChange {
  /** The path relative to the root of the work tree. */
  path: string;
  /** The file mode after the change, or before it for a deletion. */
  mode: string;
  /** The blob sha before; undefined when the path was absent. */
  before?: string;
  /** The blob sha after; undefined when the path is absent. */
  after?: string;
}

/**
 * Returns the paths that differ between two trees, without rename
 * detection. Gitlinks are left out.
 *
 * @param root The root of a work tree of the repository.
 * @param from The tree before.
 * @param to The tree after.
 *
 * @returns The changes, in path order.
 *
 * @throws {Error} When git fails.
 */
export async function treeChanges(root: string, from: string, to: string): Promise<TreeChange[]> {
  const result = await run(root, ["diff-tree", "-r", "-z", "--no-renames", from, to]);
  if (result.code !== 0) throw new Error(`git diff-tree failed: ${result.stderr.trim()}`);
  const fields = result.stdout.split("\0");
  const present = (mode: string, sha: string) => (/^0+$/.test(mode) ? undefined : sha);
  const changes: TreeChange[] = [];
  // Each change is `:<old mode> <new mode> <old sha> <new sha> <status>` and then its path.
  for (let k = 0; k + 1 < fields.length; k += 2) {
    const [oldMode, newMode, oldSha, newSha] = fields[k].slice(1).split(" ");
    if (oldMode === GITLINK || newMode === GITLINK) continue;
    const before = present(oldMode, oldSha);
    const after = present(newMode, newSha);
    changes.push({ path: fields[k + 1], mode: after === undefined ? oldMode : newMode, before, after });
  }
  return changes;
}
