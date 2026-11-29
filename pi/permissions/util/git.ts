import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Runs git with no `GIT_*` variables, which would override the repository that `-C` names. */
function git(args: string[], options: { maxBuffer?: number } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return execFileAsync("git", args, { ...options, env });
}

/** One hunk of a diff, as a line range in the new file. */
export type Hunk = {
  /** 1-based first line. For a pure deletion, the line after which lines were removed (0 at the file start). */
  startLine: number;
  /** 1-based last line, inclusive; `startLine` for a pure deletion. */
  endLine: number;
  /** Lines in the new file; 0 for a pure deletion. */
  count: number;
};

type IndexCache = { indexPath: string; indexKey: string; tracked: Set<string> };

/** The tracked paths per git root, with the version of the index they were read from. */
const caches = new Map<string, IndexCache>();

/**
 * The nearest directory at or above `path` that holds `.git` (a directory, or
 * a file for a worktree or submodule).
 *
 * Args:
 *     path: An absolute path.
 *
 * Returns:
 *     The directory, or undefined when there is none.
 */
export function findGitRoot(path: string): string | undefined {
  for (let dir = path; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** The identity of a file's version: mtime, size and inode. The inode detects a rename over the file: git writes `index.lock` and renames it over the index, which can keep mtime and size. */
function versionKey(path: string): string {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.mtimeNs}:${stat.size}:${stat.ino}` : "";
}

/** The tracked paths of a git root, read again when its index changes; undefined when git fails. */
async function trackedPaths(gitRoot: string): Promise<Set<string> | undefined> {
  try {
    let cache = caches.get(gitRoot);
    const indexPath =
      cache?.indexPath ?? (await git(["-C", gitRoot, "rev-parse", "--git-path", "index"])).stdout.trim();
    const absoluteIndex = isAbsolute(indexPath) ? indexPath : join(gitRoot, indexPath);
    const indexKey = versionKey(absoluteIndex);
    if (cache?.indexKey === indexKey) return cache.tracked;
    const { stdout } = await git(["-C", gitRoot, "ls-files", "-z", "--full-name"], { maxBuffer: 1 << 28 });
    const tracked = new Set(stdout.split("\0").filter(Boolean).map((entry) => join(gitRoot, entry)));
    cache = { indexPath: absoluteIndex, indexKey, tracked };
    caches.set(gitRoot, cache);
    return tracked;
  } catch {
    return undefined;
  }
}

/**
 * Whether a path is tracked in the index of a git root. Paths compare as
 * strings, so give both in resolved (realpath) form.
 *
 * Args:
 *     gitRoot: The root of the repository.
 *     path: An absolute path.
 *
 * Returns:
 *     True when tracked, or undefined when git could not read the index.
 */
export async function isTracked(gitRoot: string, path: string): Promise<boolean | undefined> {
  return (await trackedPaths(gitRoot))?.has(path);
}

/**
 * The unstaged changes of a file: the hunks of `git diff -U0`, working tree
 * against the index.
 *
 * Args:
 *     gitRoot: The root of the repository.
 *     path: An absolute path.
 *
 * Returns:
 *     The hunks, empty when the file has no unstaged changes, or undefined
 *     when git diff failed or gives no line ranges (a binary file).
 */
export async function diffHunks(gitRoot: string, path: string): Promise<Hunk[] | undefined> {
  let stdout: string;
  try {
    ({ stdout } = await git(["-C", gitRoot, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U0", "--", path], { maxBuffer: 1 << 28 }));
  } catch {
    return undefined;
  }
  const hunks: Hunk[] = [];
  for (const [, start, count] of stdout.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    const startLine = Number(start);
    const n = count === undefined ? 1 : Number(count);
    hunks.push({ startLine, endLine: n === 0 ? startLine : startLine + n - 1, count: n });
  }
  // Output with no hunk header (a binary file) does not say which lines changed.
  return stdout !== "" && hunks.length === 0 ? undefined : hunks;
}
