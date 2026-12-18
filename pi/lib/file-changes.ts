// The files that changed in a scope between two captures. A scope names
// files one by one, directories of git work trees (read with git status) and
// folders outside git (walked). A change is a difference of lstat identity
// (mode, size, mtime, ctime, inode), not of status lines: an index-only
// operation (add, commit, reset --mixed) changes status lines and no file,
// and a file that turns clean leaves the status. So the after capture also
// stats every file of the before capture, adds the files that differ between
// the two HEADs when HEAD moved (checkout, reset --hard), and walks each
// untracked directory, in which status lists no file. A file that the before
// capture did not list was clean: it changed when its ctime is not before the
// before capture, and its text before is HEAD's blob.
//
// No git object is written, and git takes no optional lock
// (`--no-optional-locks`: status would else rewrite the index).
import { execFile } from "node:child_process";
import { readFileSync, type Stats } from "node:fs";
import { join, relative } from "node:path";
import { statTree } from "./dir-walk.ts";
import { run } from "./git-commit.ts";
import { lstatOrNone } from "./paths.ts";

/** What to check for changes. All paths are absolute and canonical. */
export interface FileScope {
  /** Files, each checked on its own. */
  paths: string[];
  /** Work trees: the root, and pathspecs relative to it; no pathspecs for the whole tree. */
  git: { root: string; pathspecs?: string[] }[];
  /** Directories outside git work trees, or ignored by git. */
  folders: string[];
}

/** One file at a capture. */
export interface FileState {
  /** The lstat identity; undefined when there is no file or a directory. */
  id?: string;
  /** The content of a regular UTF-8 file that is not binary, when it was read. */
  text?: string;
}

/** The files of a scope at one time. */
export interface ScopeState {
  /** When the capture started, in milliseconds since the epoch. */
  time: number;
  /**
   * Per path of `paths`, root of `git` and folder of `folders`: its files;
   * undefined when they are not all known. An untracked directory of a
   * work tree with too many files is a unit of its own, undefined.
   */
  units: Map<string, Map<string, FileState> | undefined>;
  /** Per root: the HEAD commit; undefined for an unborn branch. */
  heads: Map<string, string | undefined>;
  /** Of an after capture: the states before the call of the changed files that the before capture did not list. */
  priors: Map<string, FileState>;
}

/** A file that changed between two captures. */
export interface ChangedFile {
  path: string;
  op: "create" | "edit" | "delete";
  /** The content before, when it was read. */
  before?: string;
  /** The content after, when it was read. */
  after?: string;
}

/** The largest file whose content is read, in bytes. */
const MAX_TEXT = 1 << 20;
/** The most files, and bytes, whose content one capture reads. */
const MAX_TEXTS = { files: 200, bytes: 32 << 20 };
/** The most files, and milliseconds, of one unit of a capture. */
const CAP = { entries: 20_000, ms: 1000 };

/** The git directory of a repository inside an untracked directory: its files are git's, not the work tree's. */
const NESTED_GIT = new Set([".git"]);

/** Keeps a BOM, so that a text holds the content as it is. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The count of contents a capture has read so far. */
type Budget = { files: number; bytes: number };

/** Whether content of a size is within the size limit and what is left of a budget. */
const fits = (size: number, budget: Budget) => size <= MAX_TEXT && budget.files < MAX_TEXTS.files && budget.bytes + size <= MAX_TEXTS.bytes;

/**
 * Returns content as text, and counts it against a budget.
 *
 * @param bytes The content.
 * @param budget The contents read so far by the capture; updated.
 *
 * @returns The text. Undefined for content that is over the size limit or the budget, binary, or not UTF-8.
 */
function textOf(bytes: Buffer, budget: Budget): string | undefined {
  if (!fits(bytes.length, budget)) return undefined;
  budget.files++;
  budget.bytes += bytes.length;
  if (bytes.includes(0)) return undefined;
  try {
    return UTF8.decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * Returns the state of a file.
 *
 * @param path The file.
 * @param stat Its lstat; undefined when there is no file.
 * @param budget The contents read so far, for the text; undefined to read no text.
 * @param prior The state at the capture before: when it has the same identity, no text is read.
 *
 * @returns The state. Empty for no file and for a directory.
 */
function stateOf(path: string, stat: Stats | undefined, budget: Budget | undefined, prior?: FileState): FileState {
  if (stat === undefined || stat.isDirectory()) return {};
  const id = `${stat.mode}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`;
  if (budget === undefined || id === prior?.id || !stat.isFile() || !fits(stat.size, budget)) return { id };
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    return { id };
  }
  const text = textOf(bytes, budget);
  return text === undefined ? { id } : { id, text };
}

/**
 * Lists the files that git status names in a work tree.
 *
 * @param root The root of the work tree.
 * @param pathspecs The pathspecs; undefined for the whole tree.
 * @param ms The milliseconds git may take.
 *
 * @returns The HEAD commit, and the paths relative to `root`: an untracked
 *          directory ends in `/`. Undefined when git fails, takes too long or
 *          names too many paths.
 */
async function gitStatus(root: string, pathspecs: string[] | undefined, ms: number): Promise<{ head?: string; paths: string[] } | undefined> {
  const args = ["--no-optional-locks", "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=normal", "--no-renames", "--", ...(pathspecs ?? [])];
  const result = await run(root, args, { timeout: ms }).catch(() => undefined);
  if (result?.code !== 0) return undefined;
  let head: string | undefined;
  const paths: string[] = [];
  // Porcelain v2 records: the path is the field after 8 (`1`) or 10 (`u`) others; `2` does not occur with --no-renames.
  for (const record of result.stdout.split("\0")) {
    const fields = record.split(" ");
    if (record.startsWith("# branch.oid ")) head = fields[2] === "(initial)" ? undefined : fields[2];
    else if (fields[0] === "1") paths.push(fields.slice(8).join(" "));
    else if (fields[0] === "u") paths.push(fields.slice(10).join(" "));
    else if (fields[0] === "?") paths.push(record.slice(2));
  }
  return paths.length > CAP.entries ? undefined : { head, paths };
}

/**
 * Lists the files that differ between two commits.
 *
 * @param root The root of the work tree.
 * @param from The commit before.
 * @param to The commit after.
 * @param pathspecs The pathspecs; undefined for the whole tree.
 * @param ms The milliseconds git may take.
 *
 * @returns Paths relative to `root`. Undefined when git fails, takes too
 *          long or names too many paths.
 */
async function gitDiff(root: string, from: string, to: string, pathspecs: string[] | undefined, ms: number): Promise<string[] | undefined> {
  const result = await run(root, ["diff", "--name-only", "-z", "--no-renames", from, to, "--", ...(pathspecs ?? [])], { timeout: ms }).catch(() => undefined);
  const paths = result?.code === 0 ? result.stdout.split("\0").filter(Boolean) : undefined;
  return paths && paths.length <= CAP.entries ? paths : undefined;
}

/**
 * Runs `git cat-file` with one object name per line on stdin.
 *
 * @param root The root of the work tree.
 * @param mode `--batch-check` or `--batch`.
 * @param names The object names.
 *
 * @returns The raw output; undefined when git fails.
 */
function catFile(root: string, mode: "--batch-check" | "--batch", names: readonly string[]): Promise<Buffer | undefined> {
  return new Promise((done) => {
    const child = execFile("git", ["cat-file", mode], { cwd: root, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (error, out) => done(error === null ? out : undefined));
    child.stdin?.on("error", () => {});
    child.stdin?.end(names.map((name) => `${name}\n`).join(""));
  });
}

/**
 * Returns the blobs of paths in a commit. Only blobs of at most `MAX_TEXT`
 * bytes are read.
 *
 * @param root The root of the work tree.
 * @param commit The commit.
 * @param rels The paths relative to `root`.
 *
 * @returns Per path: its content; null for a blob that is too large to
 *          read; undefined when the commit holds no blob there. Undefined
 *          when git fails.
 */
async function treeContents(root: string, commit: string, rels: readonly string[]): Promise<(Buffer | null | undefined)[] | undefined> {
  const names = rels.map((rel) => `${commit}:${rel}`);
  const checks = (await catFile(root, "--batch-check", names))?.toString().split("\n");
  if (checks === undefined) return undefined;
  // `<oid> <type> <size>`, or `<name> missing`.
  const sizes = names.map((_, k) => {
    const [, type, size] = checks[k].split(" ");
    return type === "blob" ? Number(size) : undefined;
  });
  const small = names.filter((_, k) => (sizes[k] ?? Infinity) <= MAX_TEXT);
  const out = small.length ? await catFile(root, "--batch", small) : Buffer.alloc(0);
  if (out === undefined) return undefined;
  // Each blob: its header line, its bytes, a line end.
  let at = 0;
  return sizes.map((size) => {
    if (size === undefined) return undefined;
    if (size > MAX_TEXT) return null;
    at = out.indexOf(10, at) + 1;
    const bytes = out.subarray(at, at + size);
    at += size + 1;
    return bytes;
  });
}

/**
 * Captures the files of one work tree.
 *
 * @param root The root.
 * @param pathspecs The pathspecs; undefined for the whole tree.
 * @param budget The contents read so far by the capture; updated.
 * @param before The capture before; undefined for the first.
 * @param state The capture; its units of `root` and of the untracked
 *              directories it could not walk, its HEAD and its priors are set.
 */
async function captureTree(root: string, pathspecs: string[] | undefined, budget: Budget, before: ScopeState | undefined, state: ScopeState): Promise<void> {
  const deadline = performance.now() + CAP.ms;
  const prior = before?.units.get(root);
  const status = before !== undefined && prior === undefined ? undefined : await gitStatus(root, pathspecs, CAP.ms);
  if (status === undefined) return void state.units.set(root, undefined);
  state.heads.set(root, status.head);
  const stats = new Map<string, Stats | undefined>();
  for (const rel of status.paths) {
    const path = join(root, rel);
    if (!rel.endsWith("/")) {
      stats.set(path, lstatOrNone(path));
      continue;
    }
    const dir = path.slice(0, -1);
    const capped = before?.units.has(dir) === true && before.units.get(dir) === undefined;
    const tree = capped ? undefined : statTree(dir, { entries: CAP.entries - stats.size, ms: Math.max(0, deadline - performance.now()) }, NESTED_GIT);
    if (tree === undefined) state.units.set(dir, undefined);
    else for (const [file, stat] of tree) if (!stat.isDirectory()) stats.set(file, stat);
  }
  const files = new Map<string, FileState>();
  state.units.set(root, files);
  if (before === undefined || prior === undefined) {
    for (const [path, stat] of stats) files.set(path, stateOf(path, stat, budget));
    return;
  }
  const head = before.heads.get(root);
  const moved = head !== undefined && status.head !== undefined && head !== status.head ? await gitDiff(root, head, status.head, pathspecs, Math.max(1, Math.ceil(deadline - performance.now()))) : [];
  if (moved === undefined) return void state.units.set(root, undefined);
  for (const path of [...prior.keys(), ...moved.map((rel) => join(root, rel))]) if (!stats.has(path)) stats.set(path, lstatOrNone(path));
  // A file the before capture did not list was clean then: as HEAD has it.
  const unlisted: string[] = [];
  for (const [path, stat] of stats) {
    if (prior.has(path)) files.set(path, stateOf(path, stat, budget, prior.get(path)));
    else if (stat === undefined || stat.isDirectory() || stat.ctimeMs >= before.time) unlisted.push(path);
  }
  const contents = head === undefined || !unlisted.length ? [] : await treeContents(root, head, unlisted.map((path) => relative(root, path)));
  if (contents === undefined) return void state.units.set(root, undefined);
  for (const [k, path] of unlisted.entries()) {
    const now = stateOf(path, stats.get(path), budget);
    const blob = contents[k];
    // A file that neither HEAD nor the work tree has did not change.
    if (blob === undefined && now.id === undefined) continue;
    files.set(path, now);
    const text = blob ? textOf(blob, budget) : undefined;
    state.priors.set(path, blob === undefined ? {} : { id: "HEAD", ...(text !== undefined && { text }) });
  }
}

/**
 * Captures the files of a scope: their lstat identities, and the content of
 * text files. A first capture reads the content of the files of `paths` and
 * `git`; a capture after one reads the content of the files that changed
 * since. Contents are read up to 1 MiB a file, and 200 files and 32 MiB a
 * capture. A work tree or folder with more than 20 000 files, or whose
 * capture takes more than a second, is not captured; nor is an untracked
 * directory of a work tree whose walk goes over what is left of these.
 *
 * @param scope What to capture.
 * @param before The capture before, of the same scope; undefined for the first.
 *
 * @returns The capture.
 */
export async function captureState(scope: FileScope, before?: ScopeState): Promise<ScopeState> {
  const state: ScopeState = { time: Date.now(), units: new Map(), heads: new Map(), priors: new Map() };
  const budget: Budget = { files: 0, bytes: 0 };
  for (const path of scope.paths) state.units.set(path, new Map([[path, stateOf(path, lstatOrNone(path), budget, before?.units.get(path)?.get(path))]]));
  for (const { root, pathspecs } of scope.git) await captureTree(root, pathspecs, budget, before, state);
  for (const folder of scope.folders) {
    const prior = before?.units.get(folder);
    const tree = before !== undefined && prior === undefined ? undefined : statTree(folder, CAP);
    const files = tree && new Map([...tree].filter(([, stat]) => !stat.isDirectory()).map(([path, stat]) => [path, stateOf(path, stat, before && budget, prior?.get(path))]));
    state.units.set(folder, files);
  }
  return state;
}

/**
 * Returns the files that changed between two captures of one scope. A file
 * in two units is one change.
 *
 * @param before The capture before.
 * @param after The capture after, made with `before`.
 *
 * @returns The changed files, sorted by path, and the units (paths, roots or
 *          folders) that either capture could not capture, whose changes are
 *          not in `changed`.
 */
export function changedFiles(before: ScopeState, after: ScopeState): { changed: ChangedFile[]; capped: string[] } {
  const changed = new Map<string, ChangedFile>();
  const capped: string[] = [];
  for (const unit of new Set([...before.units.keys(), ...after.units.keys()])) {
    const then = before.units.get(unit);
    const now = after.units.get(unit);
    if (then === undefined || now === undefined) {
      capped.push(unit);
      continue;
    }
    for (const path of new Set([...then.keys(), ...now.keys()])) {
      const from = then.get(path) ?? after.priors.get(path) ?? {};
      const to = now.get(path) ?? {};
      if (changed.has(path) || from.id === to.id) continue;
      const op = from.id === undefined ? "create" : to.id === undefined ? "delete" : "edit";
      changed.set(path, { path, op, ...(from.text !== undefined && { before: from.text }), ...(to.text !== undefined && { after: to.text }) });
    }
  }
  return { changed: [...changed.values()].sort((a, b) => (a.path < b.path ? -1 : 1)), capped };
}
