import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, type Stats, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Replaces a leading `~/` of `path` with the home directory. */
export function expandHome(path: string): string {
  return path.startsWith("~/") ? homedir() + path.slice(1) : path;
}

/**
 * Returns the absolute path of a pi tool's `path` input: a leading `@`
 * dropped, `~/` expanded, relative to `cwd`. A subset of pi's `resolveToCwd`
 * (`dist/core/tools/path-utils.js`), which pi does not export.
 */
export function toolPath(path: string, cwd: string): string {
  return resolve(cwd, expandHome(path.replace(/^@/, "")));
}

/**
 * Returns the absolute path of `path` with symlinks resolved; a path that
 * does not exist resolves through its nearest existing ancestor.
 */
export function canonical(path: string): string {
  let head = resolve(path);
  const tail: string[] = [];
  while (!existsSync(head) && dirname(head) !== head) {
    tail.unshift(basename(head));
    head = dirname(head);
  }
  return join(realpathSync(head), ...tail);
}

/**
 * Returns the lstat of a path.
 *
 * @param path A path.
 *
 * @returns Undefined when nothing is there: the path or a directory above it
 *          is missing, or a component above it is not a directory.
 *
 * @throws For another error, such as no permission.
 */
export function lstatOrNone(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/**
 * Returns the root of the git work tree that holds `dir`: the nearest
 * ancestor, `dir` included, with a `.git` entry (a directory, or a file in a
 * worktree or submodule).
 *
 * @param dir An absolute directory.
 *
 * @returns The root, or undefined outside a work tree.
 */
export function gitRoot(dir: string): string | undefined {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return undefined;
  }
}

/** Whether the canonical `path` is under /tmp. */
export function isUnderTmp(path: string): boolean {
  return /^\/(private\/)?tmp\//.test(path);
}

/** Whether `path` is `dir` or inside it. Both are absolute and canonical. */
export function isUnder(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
}

/**
 * Whether two paths name the same file, symlinks resolved.
 *
 * @param a A path.
 * @param b A path.
 *
 * @returns False when either does not exist.
 */
export function sameFile(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/** The files of a git work tree, relative to its root. */
export interface FileIndex {
  /** The canonical root of the work tree. */
  root: string;
  /** The paths of the files, relative to `root`. */
  files: string[];
}

/** The outcome of resolving a path input. */
export type Resolution =
  | { ok: true; path: string }
  | { ok: false; reason: "none" | "ambiguous"; candidates: string[] };

/**
 * Runs git with `args` in `dir`.
 *
 * @returns The stdout, or undefined when git exits with a non-zero status.
 *
 * @throws When git cannot run, is killed, or exceeds the output limit.
 */
export async function git(dir: string, args: string[]): Promise<string | undefined> {
  try {
    return (await execFileAsync("git", ["-C", dir, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout;
  } catch (error) {
    if (typeof (error as { code?: unknown }).code === "number") return undefined;
    throw error;
  }
}

/**
 * Returns the index of the tracked files and the untracked, not ignored files
 * of a git work tree.
 *
 * @param root The root of the work tree.
 *
 * @throws When `git ls-files` fails.
 */
export async function fileIndex(root: string): Promise<FileIndex> {
  const out = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (out === undefined) throw new Error(`git ls-files failed in ${root}`);
  return { root: canonical(root), files: [...new Set(out.split("\0").filter(Boolean))] };
}

/**
 * Resolves a path input. An input that starts with `/` or `~/` names that
 * path, which must exist. Another input names the file of `index` at exactly
 * that relative path, or else the one file whose path ends in `/<input>`
 * (`init.lua` names `lua/agentic/init.lua`).
 *
 * @param index The files the input can name. When undefined, only `/` and `~/`
 *              inputs resolve.
 * @param input The path as written.
 *
 * @returns The canonical absolute path. Otherwise the reason it does not
 *          resolve, with the matching files relative to the root when it is
 *          ambiguous.
 */
export function resolvePath(index: FileIndex | undefined, input: string): Resolution {
  if (input.startsWith("/") || input.startsWith("~/")) {
    const path = canonical(expandHome(input));
    return existsSync(path) ? { ok: true, path } : { ok: false, reason: "none", candidates: [] };
  }
  if (index === undefined) return { ok: false, reason: "none", candidates: [] };
  const relative = input.replace(/^(\.\/)+/, "");
  if (index.files.includes(relative)) return { ok: true, path: join(index.root, relative) };
  const matches = index.files.filter((file) => file.endsWith(`/${relative}`));
  if (matches.length === 1) return { ok: true, path: join(index.root, matches[0]) };
  return { ok: false, reason: matches.length ? "ambiguous" : "none", candidates: matches };
}

/**
 * Returns the git work tree that holds `dir` and the main work tree of its
 * repository. They differ for a linked worktree. For a submodule, both are
 * the submodule's work tree.
 *
 * @param dir An existing directory.
 *
 * @returns The canonical roots, or undefined outside a work tree.
 */
export async function gitRoots(dir: string): Promise<{ root: string; main: string } | undefined> {
  const lines = (await git(dir, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"]))?.trim().split("\n");
  if (lines?.length !== 3) return undefined;
  const [gitDir, commonDir, root] = lines;
  return { root: canonical(root), main: canonical(gitDir === commonDir ? root : await mainWorktree(commonDir, root)) };
}

/**
 * Returns the main work tree of the repository that holds `dir`, from the
 * files under `.git` alone: no git process runs. A linked worktree gives its
 * repository's main work tree, a submodule its own work tree.
 *
 * @param dir An absolute directory.
 *
 * @returns The canonical root, or undefined outside a work tree.
 */
export function mainWorktreeSync(dir: string): string | undefined {
  const root = gitRoot(dir);
  if (root === undefined) return undefined;
  const dotGit = join(root, ".git");
  if (statSync(dotGit).isDirectory()) return canonical(root);
  const gitDir = /^gitdir: (.*)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
  if (gitDir === undefined) return canonical(root);
  const absoluteGitDir = resolve(root, gitDir);
  const commonFile = join(absoluteGitDir, "commondir");
  // A submodule's git directory has no commondir: its work tree is its main.
  if (!existsSync(commonFile)) return canonical(root);
  const commonDir = resolve(absoluteGitDir, readFileSync(commonFile, "utf8").trim());
  // A git directory outside its work tree (a submodule's) names the work tree in core.worktree.
  const config = existsSync(join(commonDir, "config")) ? readFileSync(join(commonDir, "config"), "utf8") : "";
  const core = /^\[core\]([^[]*)/m.exec(config)?.[1] ?? "";
  const configured = /^\s*worktree\s*=\s*(.*)$/m.exec(core)?.[1]?.trim();
  if (configured !== undefined) return canonical(resolve(commonDir, configured));
  return canonical(basename(commonDir) === ".git" ? dirname(commonDir) : root);
}

/**
 * Whether git ignores a path (`git check-ignore`).
 *
 * @param root The root of the work tree.
 * @param path A path, absolute or relative to `root`.
 *
 * @returns Undefined when git cannot tell: it fails, or `root` is no work tree.
 */
export async function isIgnored(root: string, path: string): Promise<boolean | undefined> {
  try {
    // A `GIT_*` variable (set in a git hook) would override the repository that `-C` names.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    await execFileAsync("git", ["-C", root, "check-ignore", "-q", "--", path], { env });
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === 1 ? false : undefined;
  }
}

/**
 * Returns the branch checked out in the git work tree that holds `dir`.
 *
 * @param dir An existing directory.
 *
 * @returns The short branch name, or undefined for a detached HEAD or outside a work tree.
 */
export async function gitBranch(dir: string): Promise<string | undefined> {
  return (await git(dir, ["symbolic-ref", "--short", "-q", "HEAD"]))?.trim() || undefined;
}

/**
 * Returns the main work tree of the repository that a linked worktree
 * belongs to.
 *
 * @param commonDir The absolute common git directory of the repository.
 * @param root The root of the linked worktree.
 *
 * @returns The main work tree, or `root` when git cannot list the worktrees.
 */
async function mainWorktree(commonDir: string, root: string): Promise<string> {
  // `worktree list` ignores core.worktree, so for a git directory that sets it (a submodule's) it gives the git directory; `--show-toplevel` applies it.
  const configured = (await git(commonDir, ["rev-parse", "--show-toplevel"]))?.trim();
  if (configured) return configured;
  const list = await git(root, ["worktree", "list", "--porcelain"]);
  return list?.match(/^worktree (.*)$/m)?.[1] ?? root;
}

/**
 * Returns the name of a repository: the basename of its `origin` remote URL
 * without `.git`, or the basename of `main` when it has no `origin`.
 *
 * @param main The root of the main work tree.
 */
export async function repoName(main: string): Promise<string> {
  const url = (await git(main, ["remote", "get-url", "origin"]))?.trim();
  const name = url?.split(/[/:]/).filter(Boolean).pop()?.replace(/\.git$/, "");
  return name || basename(main);
}

/** Returns the XDG state directory: `$XDG_STATE_HOME`, else `~/.local/state`. */
export function xdgStateHome(): string {
  return process.env.XDG_STATE_HOME || join(homedir(), ".local/state");
}

/** Returns the XDG cache directory: `$XDG_CACHE_HOME`, else `~/.cache`. */
export function xdgCacheHome(): string {
  return process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
}
