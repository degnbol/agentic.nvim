// The `commit` tool: commits the lines that this session and the agents it
// spawned wrote and removed with `edit`, `write` and `bash` calls, one commit
// per git work tree. The lines come from the sessions' file-access ledger
// (`lib/ledger.ts`), so the changes of other writers and the shared index
// stay out.
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { editableText } from "../../lib/edits.ts";
import { textLines } from "../../lib/git-blame.ts";
import { type Blob, commitBlobs, fileMode, treeBlob, writeBlob } from "../../lib/git-commit.ts";
import { sessionWriter } from "../../lib/activity.ts";
import { type FileRecord, fileRecords, normalText, ownedLines, removedLines, soleWriter } from "../../lib/ledger.ts";
import { type Hunk, lineHunks } from "../../lib/line-hunks.ts";
import { canonical, git, gitRoots, isUnder, toolPath } from "../../lib/paths.ts";
import { descendantSessions } from "../../lib/sessions.ts";
import { PLAN_CHANGE_TRAILER } from "../../plans/done.ts";
import { complete, planProgress, REMOVE_COMPLETED_FLAG, resolveChangeKeys } from "../../plans/ops.ts";
import { inPlanStore } from "../../plans/store.ts";

/** The custom entry type that records the commits of the tool. */
export const COMMIT_ENTRY = "commit";

/** The data of a {@link COMMIT_ENTRY} entry. */
export interface CommitEntry {
  /** The commits: the root of the work tree of each, and its sha. */
  commits: { root: string; sha: string }[];
}

const DESCRIPTION =
  "git commit for the files you and the agents you spawned changed with edit, write and bash: it commits only the lines you wrote and " +
  "removed in each file, so other writers' changes of the same file and the shared index stay out. One " +
  "commit per git repository, in the work tree of each file; git hooks run. As in git: `message` is the commit message, " +
  "`only` limits the commit to these paths, `include` adds these paths as they are in the work tree (deletions included, " +
  "for changes not attributed to you, such as bash changes of files that another writer changed too), `amend` replaces HEAD (only the last commit this session made with this tool, " +
  "and not one on a remote branch; without `message` it keeps the message), `trailer` adds trailers. A `Plan-Change: <plan>/<change id>` " +
  "trailer names a plan change the commit finishes; a plan whose changes are all done is completed. The result lists the commits, " +
  "the files left out and why, and the changes of the named plans that no trailer names and whose paths the commit touches.";

const Params = Type.Object({
  message: Type.Optional(Type.String({ description: "The commit message, as git commit -m. Needed unless amend." })),
  only: Type.Optional(Type.Array(Type.String(), { description: "As git commit --only: commit only your changes under these paths." })),
  include: Type.Optional(
    Type.Array(Type.String(), { description: "As git commit --include: also commit these paths as they are in the work tree; a missing file is deleted." }),
  ),
  amend: Type.Optional(Type.Boolean({ description: "As git commit --amend: replace the last commit this session made." })),
  trailer: Type.Optional(
    Type.Array(Type.String(), { description: "As git commit --trailer: `<key>: <value>`. Plan-Change values are <plan>/<change id>, <plan> as in plan_query." }),
  ),
});

/**
 * Returns the trailers of a commit, with the value of each `Plan-Change`
 * trailer resolved to its canonical change key.
 *
 * @param cwd The current directory.
 * @param inputs The trailers as written, `<key>: <value>`.
 *
 * @returns The trailers, and the change keys of the `Plan-Change` trailers.
 *
 * @throws {Error} When a trailer is not of the form `<key>: <value>`, or a
 *                 `Plan-Change` value names no change.
 */
async function resolveTrailers(cwd: string, inputs: string[]): Promise<{ trailers: string[]; keys: string[] }> {
  const parsed = inputs.map((input) => {
    const match = /^([A-Za-z0-9-]+):\s*(\S.*)$/.exec(input.trim());
    if (match === null) throw new Error(`Not a trailer of the form <key>: <value>: ${input}`);
    return { key: match[1], value: match[2] };
  });
  const isPlanChange = (key: string) => key.toLowerCase() === PLAN_CHANGE_TRAILER.toLowerCase();
  const keys = await resolveChangeKeys(cwd, parsed.filter((t) => isPlanChange(t.key)).map((t) => t.value));
  const other = parsed.filter((t) => !isPlanChange(t.key)).map((t) => `${t.key}: ${t.value}`);
  return { trailers: [...keys.map((key) => `${PLAN_CHANGE_TRAILER}: ${key}`), ...other], keys };
}

/**
 * Resolves the paths a tool call names. A symlink stays the link: only its
 * directory is canonical.
 *
 * @param inputs The paths as written.
 * @param cwd The directory that relative paths resolve against.
 *
 * @returns The absolute paths.
 */
const namedPaths = (inputs: string[] | undefined, cwd: string) =>
  (inputs ?? []).map((input) => {
    const path = toolPath(input, cwd);
    return join(canonical(dirname(path)), basename(path));
  });

/** A file of one work tree to commit. */
interface TreeFile {
  /** The path relative to the root of the work tree. */
  rel: string;
  /** The new blob; undefined deletes the path. */
  blob: Blob | undefined;
  /** Whether the work-tree file differs from the blob. */
  differs: boolean;
}

/** The files of one work tree to commit. */
interface TreeCommit {
  /** The root of the work tree. */
  root: string;
  /** The root of the main work tree of its repository. */
  main: string;
  /** The HEAD commit that the blobs were computed against; undefined for none. */
  base: string | undefined;
  files: TreeFile[];
}

/**
 * Returns the git work tree of a path that may not exist.
 *
 * @param path An absolute path.
 *
 * @returns The roots of the work tree of the nearest existing directory
 *          above `path`, or undefined outside a work tree.
 */
async function rootsOf(path: string): Promise<{ root: string; main: string } | undefined> {
  let dir = dirname(path);
  while (dirname(dir) !== dir) {
    try {
      if (lstatSync(dir).isDirectory()) break;
    } catch {}
    dir = dirname(dir);
  }
  return gitRoots(dir);
}

/**
 * Returns the last commit that the {@link COMMIT_ENTRY} entries of a branch
 * record in each work tree.
 *
 * @param branch A session's active branch.
 *
 * @returns The root of each work tree to the sha of the commit.
 */
function lastCommits(branch: readonly SessionEntry[]): Map<string, string> {
  const entries = branch.flatMap((entry) => (entry.type === "custom" && entry.customType === COMMIT_ENTRY ? [entry.data as Partial<CommitEntry>] : []));
  return new Map(entries.flatMap((data) => (data.commits ?? []).map(({ root, sha }) => [root, sha] as const)));
}

/**
 * Splits a text into its lines with their line ends, as {@link editableText}
 * counts lines: CRLF, LF and a lone CR each end a line.
 *
 * @param text A text without a byte order mark.
 *
 * @returns The lines; the last has no line end when the text does not end with one.
 */
const rawLines = (text: string): string[] => text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];

/**
 * Returns the union of the lines that each session's records give.
 *
 * @param ledgers The file records of each session.
 * @param lines Gives the lines of one session's records.
 */
async function unionOf(ledgers: readonly FileRecord[][], lines: (records: FileRecord[]) => Promise<Set<number>>): Promise<Set<number>> {
  return new Set((await Promise.all(ledgers.map(lines))).flatMap((set) => [...set]));
}

/**
 * Returns HEAD's lines with the sessions' changes of each hunk applied: the
 * owned new lines, in order; the old lines are dropped when the sessions
 * removed all of them and kept when they removed none. Owned new lines before
 * the first new line of another writer go before kept old lines, the others
 * after them.
 *
 * @param head HEAD's raw lines.
 * @param current The work tree's raw lines, aligned with its editable lines.
 * @param hunks The hunks between the editable lines of the two.
 * @param owned The owned lines of the work tree, 1-based.
 * @param removed The lines of HEAD that the sessions removed, 1-based.
 *
 * @returns The lines, or undefined when a hunk's old lines are removed in part by the sessions.
 */
function spliceOwned(head: string[], current: string[], hunks: Hunk[], owned: Set<number>, removed: Set<number>): string[] | undefined {
  const out: string[] = [];
  let at = 0;
  for (const hunk of hunks) {
    out.push(...head.slice(at, hunk.oldStart));
    const old = head.slice(hunk.oldStart, hunk.oldStart + hunk.oldCount);
    const n_removed = old.filter((_, k) => removed.has(hunk.oldStart + k + 1)).length;
    if (n_removed > 0 && n_removed < old.length) return undefined;
    const fresh = current.slice(hunk.newStart, hunk.newStart + hunk.newCount).map((line, k) => ({ line, mine: owned.has(hunk.newStart + k + 1) }));
    const firstForeign = fresh.findIndex((f) => !f.mine);
    const split = firstForeign < 0 ? fresh.length : firstForeign;
    const mine = (part: typeof fresh) => part.filter((f) => f.mine).map((f) => f.line);
    out.push(...mine(fresh.slice(0, split)), ...(n_removed > 0 ? [] : old), ...mine(fresh.slice(split)));
    at = hunk.oldStart + hunk.oldCount;
  }
  out.push(...head.slice(at));
  // A line that ended the file without a line end may now have lines after it: it gets the file's first line end.
  const end = /\r\n|\n|\r/.exec([...head, ...current].join(""))?.[0] ?? "\n";
  return out.map((line, k) => (k < out.length - 1 && !/[\r\n]$/.test(line) ? line + end : line));
}

/**
 * Returns the work-tree content of a file, as git stores it.
 *
 * @param path An absolute path.
 *
 * @returns The link target of a symlink, the bytes of a file, or null for a missing file.
 *
 * @throws {Error} When the path cannot be read for another reason, such as a directory.
 */
function workTreeContent(path: string): Buffer | string | null {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Whether two file contents are equal; null stands for no file. */
function sameContent(a: string | Buffer | null, b: string | Buffer | null): boolean {
  if (a === null || b === null) return a === b;
  return Buffer.from(a).equals(Buffer.from(b));
}

/** Whether two blobs are equal; undefined stands for no file. */
const sameBlob = (a: Blob | undefined, b: Blob | undefined) => a?.mode === b?.mode && a?.sha === b?.sha;

/**
 * Returns the file of a work tree that holds HEAD's content with the
 * sessions' changes of it: the lines they wrote that no later writer
 * changed, without the lines they removed.
 *
 * @param root The root of the work tree.
 * @param base The HEAD commit; undefined for none.
 * @param rel The path relative to `root`.
 * @param ledgers The file records of each session.
 *
 * @returns The file, or why it is left out. Undefined when the sessions'
 *          changes leave the file as in `base`.
 */
async function ownedFile(root: string, base: string | undefined, rel: string, ledgers: FileRecord[][]): Promise<TreeFile | string | undefined> {
  const path = join(root, rel);
  const before = await treeBlob(root, base, rel);
  const content = workTreeContent(path);
  if (content === null) {
    if (ledgers.some((records) => deletes(records, path))) return before && { rel, blob: undefined, differs: false };
    return before && "deleted in the work tree; name it in include to commit the deletion";
  }
  const headRaw = before === undefined ? undefined : await git(root, ["cat-file", "blob", before.sha]);
  if (content.includes("\0") || headRaw?.includes("\0")) return "binary";
  // The splice works on the content as git stores it: the work tree's content after git's filters.
  const cleanSha = await writeBlob(root, rel, content);
  const clean = (await git(root, ["cat-file", "blob", cleanSha])) ?? "";
  const text = editableText(content.toString());
  if (editableText(clean) !== text) return "git filters it; name it in include to commit it as git stores it";
  // When only the sessions changed a tracked file since HEAD, all its changes since HEAD are theirs, so no line attribution is needed.
  let exact: boolean;
  let owned = new Set<number>();
  let removed = new Set<number>();
  try {
    exact = headRaw !== undefined && (await Promise.all(ledgers.map((records) => soleWriter(records, ledgers, root, path, text)))).some(Boolean);
    if (!exact) {
      // Owned and removed lines come from git blame, which can align repeated lines otherwise than lineHunks.
      owned = await unionOf(ledgers, (records) => ownedLines(records, root, path, text));
      removed = headRaw === undefined ? new Set() : await unionOf(ledgers, (records) => removedLines(records, root, path));
    }
  } catch (error) {
    return `your lines cannot be told apart: ${(error as Error).message}`;
  }
  let result: string;
  if (headRaw === undefined) {
    if ((await git(root, ["check-ignore", "-q", "--", rel])) !== undefined) return "ignored by git; name it in include to commit it";
    const lines = textLines(text);
    if (!lines.length || !lines.every((_, i) => owned.has(i + 1))) return "untracked, and not all its lines are yours; name it in include to commit it as it is";
    result = clean;
  } else {
    const bom = headRaw.startsWith("\uFEFF") ? "\uFEFF" : "";
    const zeroBased = (lines: Set<number>) => new Set([...lines].map((line) => line - 1));
    const from = textLines(editableText(headRaw));
    const to = textLines(text);
    const hunks = lineHunks(from, to, exact ? undefined : { from: zeroBased(removed), to: zeroBased(owned) });
    if (exact) {
      owned = new Set(to.map((_, i) => i + 1));
      removed = new Set(hunks.flatMap((hunk) => Array.from({ length: hunk.oldCount }, (_, k) => hunk.oldStart + k + 1)));
    }
    const lines = spliceOwned(rawLines(headRaw.slice(bom.length)), rawLines(clean.replace(/^\uFEFF/, "")), hunks, owned, removed);
    if (lines === undefined) return "a hunk's removed lines are in part yours and in part another writer's";
    result = bom + lines.join("");
    if (result === headRaw) return hunks.length ? "none of its changed lines are attributed to you" : undefined;
  }
  const sha = await writeBlob(root, undefined, result);
  return { rel, blob: { mode: before?.mode ?? fileMode(path), sha }, differs: sha !== cleanSha };
}

/**
 * Returns whether the last record of a file is a bash deletion with a snapshot.
 *
 * @param records The file records of one session.
 * @param path The canonical absolute path.
 */
function deletes(records: readonly FileRecord[], path: string): boolean {
  const last = records.findLast((record) => record.path === path);
  return last?.tool === "bash" && last.op === "delete" && last.commit !== undefined;
}

/**
 * Returns the writers outside a set that changed a file while a bash call of
 * the sessions ran. A bash record whose text HEAD now holds counts no more:
 * its lines are committed.
 *
 * @param ledgers The file records of each session.
 * @param root The root of the work tree of the file.
 * @param base The HEAD commit; undefined for none.
 * @param rel The path relative to `root`.
 * @param writers The writers that count as the sessions.
 *
 * @returns The other writers, without repeats.
 */
async function foreignWriters(ledgers: readonly FileRecord[][], root: string, base: string | undefined, rel: string, writers: ReadonlySet<string>): Promise<string[]> {
  const path = join(root, rel);
  const head = await normalText(root, base, rel);
  const foreign = new Set<string>();
  for (const record of ledgers.flat()) {
    const others = (record.overlapped ?? []).filter((writer) => !writers.has(writer));
    if (record.path !== path || !others.length) continue;
    if (record.commit !== undefined && (await normalText(root, record.commit, rel)) === head) continue;
    for (const writer of others) foreign.add(writer);
  }
  return [...foreign];
}

/**
 * Returns a work-tree file as it is.
 *
 * @param root The root of the work tree.
 * @param base The HEAD commit; undefined for none.
 * @param rel The path relative to `root`.
 *
 * @returns The file; undefined when it is as in `base`; null when neither
 *          the work tree nor `base` has it.
 */
async function wholeFile(root: string, base: string | undefined, rel: string): Promise<TreeFile | undefined | null> {
  const path = join(root, rel);
  const content = workTreeContent(path);
  const blob = content === null ? undefined : { mode: fileMode(path), sha: await writeBlob(root, rel, content) };
  const before = await treeBlob(root, base, rel);
  if (blob === undefined && before === undefined) return null;
  if (sameBlob(blob, before)) return undefined;
  return { rel, blob, differs: false };
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "commit",
    label: "Commit",
    description: DESCRIPTION,
    promptSnippet: "git commit of your own changes of files, with Plan-Change trailers",
    parameters: Params,
    executionMode: "sequential",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const { trailers, keys } = await resolveTrailers(ctx.cwd, params.trailer ?? []);
      const branch = ctx.sessionManager.getBranch();
      const sessions = descendantSessions({ id: ctx.sessionManager.getSessionId(), branch, cwd: ctx.cwd }, ctx.sessionManager.getSessionDir());
      const ledgers = sessions.map((session) => fileRecords(session.branch));
      const writers = new Set(sessions.map((session) => sessionWriter(session.id)));
      const whole = new Set(namedPaths(params.include, ctx.cwd));
      const only = params.only && namedPaths(params.only, ctx.cwd);
      const selected = [...new Set(ledgers.flat().map((record) => record.path))].filter((path) => only === undefined || only.some((dir) => isUnder(path, dir)));
      const unowned = (only ?? []).filter((dir) => ![...selected, ...whole].some((path) => isUnder(path, dir)));
      if (unowned.length)
        throw new Error(
          [
            `No edit, write or bash changes of yours under these only paths (relative paths resolve against ${ctx.cwd}); to commit them as they are, name them in include:`,
            ...unowned.map((path) => `- ${path}`),
          ].join("\n"),
        );
      const trees = new Map<string, TreeCommit>();
      const treeOf = async (roots: { root: string; main: string }) => {
        if (!trees.has(roots.root)) trees.set(roots.root, { ...roots, base: (await git(roots.root, ["rev-parse", "-q", "--verify", "HEAD"]))?.trim(), files: [] });
        return trees.get(roots.root)!;
      };
      const leftOut: string[] = [];
      const missing: string[] = [];
      for (const path of new Set([...selected, ...whole])) {
        if (inPlanStore(path)) {
          if (whole.has(path)) leftOut.push(`${path}: in a plan store, which git does not track`);
          continue;
        }
        const roots = await rootsOf(path);
        if (roots === undefined) {
          if (whole.has(path)) leftOut.push(`${path}: not in a git work tree`);
          continue;
        }
        const tree = await treeOf(roots);
        const rel = relative(roots.root, path);
        const foreign = whole.has(path) ? [] : await foreignWriters(ledgers, tree.root, tree.base, rel, writers);
        if (foreign.length) {
          leftOut.push(`${path}: changed by ${foreign.join(", ")} while your bash call ran; name it in include to commit it as it is`);
          continue;
        }
        const file = whole.has(path) ? await wholeFile(tree.root, tree.base, rel) : await ownedFile(tree.root, tree.base, rel, ledgers);
        if (file === null) missing.push(path);
        else if (typeof file === "string") leftOut.push(`${path}: ${file}`);
        else if (file !== undefined) tree.files.push(file);
      }
      if (missing.length)
        throw new Error(
          [`No such file in the work tree or HEAD (relative paths resolve against ${ctx.cwd}):`, ...missing.map((path) => `- ${path}`)].join("\n"),
        );
      const targets = [...trees.values()].filter((tree) => tree.files.length);
      const mine = lastCommits(branch);
      if (params.amend) {
        // Without new files, an amend changes the message of the session's last commits.
        if (!targets.length)
          for (const root of mine.keys()) {
            const roots = await gitRoots(root);
            if (roots?.root === root) targets.push(await treeOf(roots));
          }
        const refused = await Promise.all(targets.map((tree) => amendRefusal(tree, mine.get(tree.root))));
        if (refused.some(Boolean)) throw new Error(refused.filter(Boolean).join("\n"));
      }
      const lines: string[] = [];
      const recorded: CommitEntry = { commits: [] };
      const committed: string[] = [];
      let failure: string | undefined;
      for (const tree of targets) {
        try {
          const blobs = new Map(tree.files.map((file) => [file.rel, file.blob]));
          const { sha, warning } = await commitBlobs(tree.root, tree.base, blobs, { message: params.message, trailers, amend: params.amend });
          recorded.commits.push({ root: tree.root, sha });
          committed.push(...tree.files.map((file) => join(tree.main, file.rel)));
          lines.push(`${sha.slice(0, 8)} in ${tree.root}${params.amend ? ` (amends ${tree.base!.slice(0, 8)})` : ""}: ${tree.files.map((file) => file.rel).join(", ")}`);
          if (warning) lines.push(warning);
          const differing = tree.files.filter((file) => file.differs).map((file) => file.rel);
          if (differing.length)
            lines.push(
              `Changes left in the work tree, made by other writers or by bash commands whose changes are not attributed to you (to commit a file as it is, amend with it in include): ${differing.join(", ")}`,
            );
        } catch (error) {
          failure = `No commit in ${tree.root}: ${(error as Error).message}`;
          break;
        }
      }
      if (recorded.commits.length) pi.appendEntry<CommitEntry>(COMMIT_ENTRY, recorded);
      if (leftOut.length) lines.push("Left out:", ...leftOut.map((line) => `- ${line}`));
      if (failure !== undefined) throw new Error([...lines, failure].join("\n"));
      if (!targets.length)
        throw new Error([params.amend ? "Nothing to amend: no commit of this session and no changed file." : "Nothing to commit: no file changed by your edit, write and bash calls, and no include.", ...lines].join("\n"));
      lines.push(...(await planLines(ctx.cwd, keys, committed, pi.getFlag(REMOVE_COMPLETED_FLAG) === true)));
      return { content: [{ type: "text", text: lines.join("\n") }], details: { commits: recorded.commits } };
    },
  });
}

/**
 * Returns why the HEAD of a work tree may not be amended.
 *
 * @param tree The work tree.
 * @param last The last commit the session made in it; undefined for none.
 *
 * @returns The reason, or undefined when HEAD is the session's last commit
 *          there and no remote-tracking branch holds it.
 */
async function amendRefusal(tree: TreeCommit, last: string | undefined): Promise<string | undefined> {
  if (tree.base === undefined || tree.base !== last) return `No amend in ${tree.root}: HEAD is not the last commit this session made there.`;
  const remotes = await git(tree.root, ["branch", "-r", "--contains", tree.base]);
  if (remotes?.trim()) return `No amend in ${tree.root}: HEAD is on ${remotes.trim().split(/\s+/).join(", ")}.`;
  return undefined;
}

/**
 * Completes the plans of `keys` whose changes are all done and that have no
 * open decision, and lists the changes of the other plans of `keys` that are
 * not done and not named, and whose paths a commit touched.
 *
 * @param cwd The current directory.
 * @param keys The change keys the commits record.
 * @param committed The committed files, by their paths in the main work tree.
 * @param remove Whether a completed plan is removed in place of archived.
 *
 * @returns The result lines.
 */
async function planLines(cwd: string, keys: string[], committed: string[], remove: boolean): Promise<string[]> {
  const planKeys = [...new Set(keys.map((key) => key.slice(0, key.lastIndexOf("/"))))];
  const lines: string[] = [];
  const touched = new Set(committed.map(canonical));
  for (const plan of await planProgress(cwd, planKeys)) {
    if (plan.open === 0 && plan.changes.every((change) => change.done)) {
      const result = await complete(cwd, plan.key, { remove });
      lines.push(result.ok ? `Completed plan ${plan.key}.` : `Plan ${plan.key} is done but was not completed: ${result.issues.map((issue) => issue.message).join("; ")}`);
      continue;
    }
    const unnamed = plan.changes.filter((change) => !change.done && change.paths.some((path) => touched.has(canonical(path)))).map((change) => `${plan.key}/${change.id}`);
    if (unnamed.length) lines.push(`Not done, and their paths are in this commit: ${unnamed.join(", ")}. Add a Plan-Change trailer for each that the commit finishes.`);
  }
  return lines;
}
