// A commit of given blobs, made on a temporary index so that the shared
// index's staged entries of other paths stay out of it, the git object
// operations that prepare the blobs, and snapshot commits that no branch
// holds. Pathspecs are literal.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The output of a git run. */
export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

/** Options of a git run. */
interface RunOptions {
  /** Variables added to this process's environment. */
  env?: Record<string, string>;
  /** The data written to git's stdin. */
  input?: string | Buffer;
  /** The milliseconds after which git is killed, which rejects the run. */
  timeout?: number;
}

/** The `--index-info` entry that removes a path. */
const REMOVED = `0 ${"0".repeat(40)}`;

/**
 * Runs git in `root`.
 *
 * @param root The root of a work tree.
 * @param args The git arguments.
 * @param options The environment and stdin.
 *
 * @returns The exit code and output.
 *
 * @throws {Error} When git cannot run, exceeds the output limit or the timeout.
 */
export function run(root: string, args: string[], options: RunOptions = {}): Promise<Run> {
  return new Promise((done, fail) => {
    const env = { ...process.env, GIT_LITERAL_PATHSPECS: "1", ...options.env };
    const child = execFile("git", args, { cwd: root, env, maxBuffer: 64 * 1024 * 1024, timeout: options.timeout }, (error, stdout, stderr) => {
      if (error !== null && typeof error.code !== "number") fail(error);
      else done({ code: error === null ? 0 : (error.code as number), stdout, stderr });
    });
    // git can exit before it reads all of stdin (EPIPE); its exit code and stderr report why.
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input ?? "");
  });
}

/**
 * Runs git in `root`.
 *
 * @param root The root of a work tree.
 * @param args The git arguments.
 * @param options The environment and stdin.
 *
 * @returns The trimmed stdout.
 *
 * @throws {Error} When git exits non-zero, with its stderr, or cannot run.
 */
async function gitOut(root: string, args: string[], options: RunOptions = {}): Promise<string> {
  const result = await run(root, args, options);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/**
 * Returns the object name of a revision.
 *
 * @param root The root of a work tree.
 * @param rev The revision.
 *
 * @returns The object name, or undefined when `rev` names no object.
 */
async function revParse(root: string, rev: string): Promise<string | undefined> {
  const result = await run(root, ["rev-parse", "-q", "--verify", rev]);
  return result.code === 0 ? result.stdout.trim() : undefined;
}

/**
 * Returns the git file mode of a work-tree file.
 *
 * @param path The file.
 *
 * @returns `120000` for a symlink, `100755` for an executable, else `100644`,
 *          also for a missing file.
 */
export function fileMode(path: string): string {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return "120000";
    return stat.mode & 0o111 ? "100755" : "100644";
  } catch {
    return "100644";
  }
}

/** A blob of a tree or index entry. */
export interface Blob {
  mode: string;
  sha: string;
}

/**
 * Returns the entry of a path in `git ls-files -s -z` or `git ls-tree -z` output.
 *
 * @param lines The output.
 * @param path The path, as the output gives it.
 *
 * @returns The stage 0 entry, or undefined when the output has none.
 */
function entryOf(lines: string, path: string): Blob | undefined {
  for (const line of lines.split("\0")) {
    const tab = line.indexOf("\t");
    if (tab < 0 || line.slice(tab + 1) !== path) continue;
    // ls-tree: `<mode> blob <sha>`; ls-files -s: `<mode> <sha> <stage>`.
    const [mode, second, third] = line.slice(0, tab).split(" ");
    if (second === "blob") return { mode, sha: third };
    if (third === "0") return { mode, sha: second };
  }
  return undefined;
}

/** Returns `<mode> <sha>` of an entry, or the `--index-info` entry that removes a path. */
const indexInfo = (blob: Blob | undefined) => (blob === undefined ? REMOVED : `${blob.mode} ${blob.sha}`);

/**
 * Returns the blob of a path in a commit.
 *
 * @param root The root of a work tree.
 * @param commit The commit; undefined for none.
 * @param path A path relative to `root`.
 *
 * @returns Undefined when the commit has no blob at `path`.
 */
export async function treeBlob(root: string, commit: string | undefined, path: string): Promise<Blob | undefined> {
  return commit === undefined ? undefined : entryOf(await gitOut(root, ["ls-tree", "-z", commit, "--", path]), path);
}

/**
 * Writes a blob to the object database of the repository of `root`.
 *
 * @param root The root of a work tree.
 * @param path The path relative to `root` that the content is for: its clean
 *             filters and line-ending conversion apply. Undefined writes the
 *             content as it is.
 * @param content The content.
 *
 * @returns The sha of the blob.
 */
export function writeBlob(root: string, path: string | undefined, content: string | Buffer): Promise<string> {
  return gitOut(root, ["hash-object", "-w", "--stdin", path === undefined ? "--no-filters" : `--path=${path}`], { input: content });
}

/**
 * Returns the object name git gives a blob of a content, computed in this
 * process: no git runs and no object is written.
 *
 * @param content The content, as `hash-object --no-filters` takes it.
 *
 * @returns The SHA-1 object name.
 */
export function blobId(content: string | Buffer): string {
  const bytes = Buffer.from(content);
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** The author and committer of snapshot commits. */
export const SNAPSHOT_IDENTITY = { name: "agentic", email: "agentic@localhost" };

/**
 * Makes a commit that no branch holds: the tree of its first parent with
 * one path set to a text, written without filters. The author and committer
 * are {@link SNAPSHOT_IDENTITY}; no hook runs and the commit is not signed.
 *
 * @param root The root of a work tree.
 * @param parents The parent commits; none for a root commit, whose tree then holds only `path`.
 * @param path The path relative to `root`.
 * @param text The content of `path`; undefined removes it.
 *
 * @returns The sha of the commit.
 *
 * @throws {Error} When git fails.
 */
export async function snapshotCommit(root: string, parents: string[], path: string, text: string | undefined): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "git-snapshot-"));
  const { name, email } = SNAPSHOT_IDENTITY;
  const env = {
    GIT_INDEX_FILE: join(dir, "index"),
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
  };
  try {
    await gitOut(root, parents.length ? ["read-tree", parents[0]] : ["read-tree", "--empty"], { env });
    const old = await treeBlob(root, parents[0], path);
    const blob = text === undefined ? undefined : { mode: old?.mode ?? "100644", sha: await writeBlob(root, undefined, text) };
    await gitOut(root, ["update-index", "--index-info"], { env, input: `${indexInfo(blob)}\t${path}\n` });
    const tree = await gitOut(root, ["write-tree"], { env });
    return await gitOut(root, ["commit-tree", "--no-gpg-sign", tree, ...parents.flatMap((parent) => ["-p", parent]), "-m", "snapshot"], { env });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The state files of the git operations that `git commit` finishes or that a commit must not interrupt. */
const OPERATIONS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];

/** The options of {@link commitBlobs}. */
export interface CommitOptions {
  /** The commit message; for an amend, undefined keeps the message of `base`. */
  message?: string;
  /** The trailer lines, `<key>: <value>`, as `git commit --trailer` takes them. */
  trailers: string[];
  /** Whether the commit replaces `base`, as `git commit --amend` does. */
  amend?: boolean;
}

/**
 * Commits blobs on top of commit `base` in the work tree `root`, or replaces
 * `base` with them. The commit is built on a temporary index read from
 * `base`, so the shared index's staged entries of other paths stay out of
 * it. git's hooks run. After the commit, each committed path whose
 * shared-index entry equals its entry in `base` gets its new entry, so that
 * the shared index does not stage the reverse of the commit.
 *
 * @param root The root of a work tree.
 * @param base The HEAD commit that the blobs were computed against; undefined for none.
 * @param blobs Path relative to `root` to its new blob; undefined deletes the path.
 * @param options The message, the trailers and whether to amend.
 *
 * @returns The sha of the new commit, and a warning when the shared index
 *          could not be updated.
 *
 * @throws {Error} When a merge, cherry-pick, revert or rebase is in
 *                 progress, when HEAD is not `base`, when a commit that is
 *                 not an amend has no message or blobs that differ from
 *                 `base`'s, when there is no `base` to amend, when git or a
 *                 hook fails (the message holds their output), when a hook
 *                 changes the staged content (the commit is undone), or when
 *                 HEAD moves during the commit.
 */
export async function commitBlobs(
  root: string,
  base: string | undefined,
  blobs: Map<string, Blob | undefined>,
  options: CommitOptions,
): Promise<{ sha: string; warning?: string }> {
  const { message, trailers, amend = false } = options;
  if (amend && base === undefined) throw new Error("No commit to amend.");
  if (!amend && message === undefined) throw new Error("A commit message is needed.");
  for (const name of OPERATIONS) {
    const path = await gitOut(root, ["rev-parse", "--path-format=absolute", "--git-path", name]);
    if (existsSync(path)) throw new Error(`A git operation is in progress (${name}); finish or abort it first.`);
  }
  if ((await revParse(root, "HEAD")) !== base) throw new Error("HEAD moved since the contents were read; call again.");
  const expectedParent = amend ? await revParse(root, `${base}^`) : base;
  const dir = mkdtempSync(join(tmpdir(), "git-commit-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    await gitOut(root, base === undefined ? ["read-tree", "--empty"] : ["read-tree", base], { env });
    const lines = [...blobs].map(([path, blob]) => `${indexInfo(blob)}\t${path}`);
    if (lines.length) await gitOut(root, ["update-index", "--index-info"], { env, input: `${lines.join("\n")}\n` });
    const tree = await gitOut(root, ["write-tree"], { env });
    if (!amend && base !== undefined && tree === (await revParse(root, `${base}^{tree}`))) throw new Error("Nothing to commit: the contents equal HEAD's.");
    const args = ["commit", "-q", ...(amend ? ["--amend"] : []), ...(message === undefined ? ["--no-edit"] : ["-F", "-"])];
    const commit = await run(root, [...args, ...trailers.flatMap((trailer) => ["--trailer", trailer])], { env, input: message ?? "" });
    if (commit.code !== 0) throw new Error(`git commit failed:\n${`${commit.stdout}${commit.stderr}`.trim()}`);
    // The temporary index holds what git committed, a hook's changes included.
    const committedTree = await gitOut(root, ["write-tree"], { env });
    const sha = await gitOut(root, ["rev-parse", "HEAD"]);
    if ((await revParse(root, `${sha}^{tree}`)) !== committedTree) throw new Error("HEAD is not the new commit: another commit followed it. Check git log.");
    if ((await revParse(root, `${sha}^`)) !== expectedParent)
      throw new Error(`HEAD moved during the commit; commit ${sha} is not on ${expectedParent ?? "an empty history"}. Check git log.`);
    if (committedTree !== tree) {
      const changed = await gitOut(root, ["diff-tree", "-r", "--name-only", tree, committedTree]);
      const reset = base === undefined ? ["update-ref", "-d", "HEAD", sha] : ["update-ref", "HEAD", base, sha];
      const undone = (await run(root, reset)).code === 0;
      throw new Error(`A hook changed the staged content of: ${changed.split("\n").join(", ")}. ${undone ? `Commit ${sha} was undone.` : `Commit ${sha} could not be undone.`}`);
    }
    return { sha, warning: await syncSharedIndex(root, base, sha, [...blobs.keys()]) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Sets the shared-index entry of each of `paths` that equals its entry in
 * `base` to its entry in `head`.
 *
 * @param root The root of a work tree.
 * @param base The commit before; undefined for none.
 * @param head The new commit.
 * @param paths Paths relative to `root`.
 *
 * @returns A warning when the update fails, else undefined.
 */
async function syncSharedIndex(root: string, base: string | undefined, head: string, paths: string[]): Promise<string | undefined> {
  if (!paths.length) return undefined;
  const [staged, before, after] = await Promise.all([
    gitOut(root, ["ls-files", "-s", "-z", "--", ...paths]),
    base === undefined ? "" : gitOut(root, ["ls-tree", "-r", "-z", base, "--", ...paths]),
    gitOut(root, ["ls-tree", "-r", "-z", head, "--", ...paths]),
  ]);
  const same = (a: Blob | undefined, b: Blob | undefined) => indexInfo(a) === indexInfo(b);
  const lines = paths.filter((path) => same(entryOf(staged, path), entryOf(before, path))).map((path) => `${indexInfo(entryOf(after, path))}\t${path}`);
  if (!lines.length) return undefined;
  const result = await run(root, ["update-index", "--index-info"], { input: `${lines.join("\n")}\n` });
  return result.code === 0 ? undefined : `The shared index was not updated: ${result.stderr.trim()}`;
}
