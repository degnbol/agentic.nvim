// The file-access ledger: one `file-access` session entry per applied edit
// or write call and per file a bash call changed, and a chain of snapshot commits per session and git work
// tree that holds the file states those calls left. git blame over the chain
// gives the lines a session wrote and the lines it removed. The texts of the
// calls on the chain tell whether the sessions were the only writers of a
// file since HEAD (`soleWriter`).
//
// The chain of a session and work tree is the ref `refs/agentic/<session
// id>-<work tree id>`. Every snapshot holds the text as pi's edit matches it
// (`editableText`: no BOM, LF), so CRLF and BOM files stay attributable. The
// chain starts with a normalisation commit of HEAD's text, whose parent is
// HEAD. Per call, a commit of the text before the call follows when another
// writer changed the file, then the call's commit. When HEAD moved off the
// chain, the next commit is a merge of the tip and a normalisation commit of
// the new HEAD.
import { createHash } from "node:crypto";
import { relative } from "node:path";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { editableText } from "./edits.ts";
import { blameCommits, removers, textLines } from "./git-blame.ts";
import { blobContent, run, SNAPSHOT_IDENTITY, snapshotCommit } from "./git-commit.ts";
import { lineMap } from "./line-hunks.ts";
import { reverseText } from "./patch.ts";

/** The custom entry type of a {@link FileRecord}. */
export const FILE_ACCESS_ENTRY = "file-access";

/** The data of a {@link FILE_ACCESS_ENTRY} entry: one applied edit or write call, or one file that a bash call changed. */
export interface FileRecord {
  toolCallId: string;
  tool: "edit" | "write" | "bash";
  /** The canonical absolute path of the file. */
  path: string;
  /** `create` for a file that did not exist, `delete` for a file that bash removed. */
  op: "create" | "edit" | "delete";
  source: "tool";
  /** The call's snapshot commit; none outside a git work tree, for an ignored file, or when no snapshot was made. */
  commit?: string;
  /** For bash: the other writers that may have changed the file while the call ran. */
  overlapped?: string[];
}

/** The writer in {@link FileRecord.overlapped} that stands for a move of HEAD or of refs/stash while the call ran. */
export const REF_MOVE_WRITER = "git (HEAD or refs/stash moved)";

/**
 * An applied call's change of a file: an edit's patch, a write's content, or
 * the editable texts around a bash call, null for no file.
 */
export type FileChange = { tool: "edit"; patch: string } | { tool: "write"; content: string } | { tool: "bash"; before: string | null; after: string | null };

/** The editable texts of a file around one call, as {@link appendSnapshot} takes them; null for no file. */
export interface Snapshot {
  after: string | null;
  /** Undefined for a write. */
  before?: string | null;
}

/**
 * Returns the snapshots of calls that changed one file, one after the other,
 * from the file's text after the last of them. Each edit's patch, undone in
 * reverse call order, gives the text before the edit, which is the text after
 * the call before it. A bash change gives its own texts, and its text before
 * is the text after the call before it.
 *
 * @param last The editable text of the file after the last call; undefined when it is not known.
 * @param changes The calls' changes, in the order they ran.
 *
 * @returns The snapshot of each call; undefined when its texts are not known:
 *          for an edit whose patch does not undo, and for an edit before such
 *          an edit, before a write, or before a bash change that created the file.
 */
export function turnSnapshots(last: string | undefined, changes: readonly FileChange[]): (Snapshot | undefined)[] {
  const snapshots: (Snapshot | undefined)[] = changes.map(() => undefined);
  let after = last;
  for (let k = changes.length - 1; k >= 0; k--) {
    const change = changes[k];
    if (change.tool === "write") {
      snapshots[k] = { after: editableText(change.content) };
      after = undefined;
    } else if (change.tool === "bash") {
      snapshots[k] = { after: change.after, before: change.before };
      after = change.before ?? undefined;
    } else if (after !== undefined) {
      const before = reverseText(change.patch, after);
      if (before !== undefined) snapshots[k] = { after, before };
      after = before;
    }
  }
  return snapshots;
}

/** The prefix of the snapshot chain refs. */
export const CHAIN_PREFIX = "refs/agentic/";

/**
 * Returns the file records of a session branch.
 *
 * @param branch The entries of the branch.
 *
 * @returns The records, in entry order.
 */
export function fileRecords(branch: readonly SessionEntry[]): FileRecord[] {
  return branch.flatMap((entry) => (entry.type === "custom" && entry.customType === FILE_ACCESS_ENTRY ? [entry.data as FileRecord] : []));
}

/**
 * Returns the snapshot chain ref of a session in a work tree. Refs are
 * shared by the work trees of a repository, so the ref names the work tree.
 *
 * @param sessionId The session id.
 * @param root The canonical root of the work tree.
 *
 * @returns The full ref name.
 */
export function chainRef(sessionId: string, root: string): string {
  return `${CHAIN_PREFIX}${sessionId}-${createHash("sha1").update(root).digest("hex").slice(0, 12)}`;
}

/**
 * Runs git and returns its trimmed stdout, or undefined when it exits non-zero.
 *
 * @param root The root of a work tree.
 * @param args The git arguments.
 * @param input The data written to git's stdin.
 */
async function gitTry(root: string, args: string[], input?: string): Promise<string | undefined> {
  const result = await run(root, args, { input });
  return result.code === 0 ? result.stdout.trim() : undefined;
}

/**
 * Runs git and returns its stdout.
 *
 * @throws {Error} When git exits non-zero.
 */
async function gitOk(root: string, args: string[], input?: string): Promise<string> {
  const result = await run(root, args, { input });
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** Returns the raw content of a path in a commit, or undefined when the commit has no such blob. */
async function blobText(root: string, commit: string | undefined, path: string): Promise<string | undefined> {
  return commit === undefined ? undefined : blobContent(root, `${commit}:${path}`);
}

/**
 * Returns the editable text of a path in a commit.
 *
 * @param root The root of a work tree.
 * @param commit A commit or a ref; undefined for none.
 * @param path The path relative to `root`.
 *
 * @returns Undefined when the commit has no such blob.
 */
export async function normalText(root: string, commit: string | undefined, path: string): Promise<string | undefined> {
  const raw = await blobText(root, commit, path);
  return raw === undefined ? undefined : editableText(raw);
}

/**
 * Appends a call's snapshot to the chain of a ref (see the header for the
 * chain), and moves the ref only when it still holds the tip it was read
 * at.
 *
 * @param root The root of the work tree.
 * @param ref The chain ref.
 * @param path The path relative to `root`.
 * @param after The editable text after the call; null for no file.
 * @param before The editable text before the call, null for no file: another
 *               writer's change is recorded when it differs from the chain.
 *               Undefined for a write, which takes over the whole file.
 *
 * @returns The call's commit.
 *
 * @throws {Error} When git fails or the ref moved meanwhile.
 */
export async function appendSnapshot(root: string, ref: string, path: string, after: string | null, before?: string | null): Promise<string> {
  const tip = await gitTry(root, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]);
  const head = await gitTry(root, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
  const normalise = async () => snapshotCommit(root, head === undefined ? [] : [head], path, await normalText(root, head, path));
  let current: string;
  if (tip === undefined) current = await normalise();
  else if (head !== undefined && (await gitTry(root, ["merge-base", "--is-ancestor", head, tip])) === undefined)
    current = await snapshotCommit(root, [tip, await normalise()], path, before === undefined ? await normalText(root, tip, path) : (before ?? undefined));
  else {
    current = tip;
    const raw = await blobText(root, head, path);
    if (raw !== undefined && raw !== editableText(raw) && raw === (await blobText(root, tip, path)))
      current = await snapshotCommit(root, [current], path, editableText(raw));
  }
  if (before !== undefined && (before ?? undefined) !== (await normalText(root, current, path))) current = await snapshotCommit(root, [current], path, before ?? undefined);
  const commit = await snapshotCommit(root, [current], path, after ?? undefined);
  await gitOk(root, ["update-ref", ref, commit, tip ?? "0".repeat(40)]);
  return commit;
}

/**
 * Deletes the chain refs of a repository whose tip is older than an age.
 *
 * @param root The root of a work tree of the repository.
 * @param maxAgeMs The age in milliseconds.
 */
export async function pruneChains(root: string, maxAgeMs: number): Promise<void> {
  const out = await gitOk(root, ["for-each-ref", "--format=%(refname) %(objectname) %(committerdate:unix)", CHAIN_PREFIX]);
  const cutoff = (Date.now() - maxAgeMs) / 1000;
  // With the old value, a ref that moved since it was listed stays.
  const old = out
    .split("\n")
    .map((line) => line.split(" "))
    .filter(([ref, , time]) => ref && Number(time) < cutoff)
    .map(([ref, sha]) => `delete ${ref} ${sha}`);
  if (old.length) await gitTry(root, ["update-ref", "--stdin"], `${old.join("\n")}\n`);
}

/** The snapshot commits of the records of a path, in record order; with `edits`, only of calls that change a text from the text before them: edit and bash calls. */
const commitsOf = (records: readonly FileRecord[], path: string, edits = false) =>
  records.flatMap((r) => (r.path === path && r.commit !== undefined && (!edits || r.tool !== "write") ? [r.commit] : []));

/**
 * Returns the lines of a file's text that the calls of records wrote and
 * that no later writer changed.
 *
 * @param records The file records of one session.
 * @param root The canonical root of the work tree of `path`.
 * @param path The canonical absolute path.
 * @param text The editable text of the file now.
 *
 * @returns The 1-based numbers of the owned lines of `text`.
 *
 * @throws {Error} When git cannot attribute the lines.
 */
export async function ownedLines(records: readonly FileRecord[], root: string, path: string, text: string): Promise<Set<number>> {
  const commits = commitsOf(records, path);
  if (!commits.length) return new Set();
  const head = await gitTry(root, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
  const blamed = await blameCommits(root, commits.at(-1)!, relative(root, path), text, head);
  const mine = new Set(commits);
  return new Set(blamed.flatMap((commit, i) => (mine.has(commit) ? [i + 1] : [])));
}

/**
 * Returns whether only the calls of `ledgers` changed a file since HEAD.
 * Reads the calls of the file in `records` since their chain last joined a
 * HEAD, which need not be the current one. The first edit must start from
 * the current HEAD's text, each later edit from the text that the call
 * before it left, and the file must now hold the text that the last call
 * left, except where calls of the other ledgers account for the difference.
 * A write can start from any text. A bash change counts as an edit.
 *
 * @param records The file records of the session whose chain is read.
 * @param ledgers The file records of each session whose calls count, which
 *                may hold `records`.
 * @param root The canonical root of the work tree of `path`.
 * @param path The canonical absolute path.
 * @param text The editable text of the file now.
 *
 * @returns Whether no other writer changed the file since HEAD.
 *
 * @throws {Error} When git fails.
 */
export async function soleWriter(records: readonly FileRecord[], ledgers: readonly FileRecord[][], root: string, path: string, text: string): Promise<boolean> {
  const mine = records.filter((r) => r.path === path);
  const last = mine.at(-1)?.commit;
  if (last === undefined) return false;
  const head = await gitTry(root, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
  const [link] = await chainLinks(root, last);
  const rel = relative(root, path);
  const inLink = new Set(link.commits);
  const calls = mine.filter((r) => r.commit !== undefined && inLink.has(r.commit));
  // The text transitions of the other ledgers' calls. An edit or a bash change goes from its text before to its text after, and a write goes from any text to its text after.
  const edits = new Map<string | undefined, (string | undefined)[]>();
  const writes: (string | undefined)[] = [];
  const own = new Set(mine.map((r) => r.commit));
  for (const r of ledgers.flat().filter((other) => other.path === path && other.commit !== undefined && !own.has(other.commit))) {
    const after = await normalText(root, r.commit, rel);
    if (r.tool === "write") writes.push(after);
    else {
      const before = await normalText(root, `${r.commit}^1`, rel);
      edits.set(before, [...(edits.get(before) ?? []), after]);
    }
  }
  const reaches = (from: string | undefined, to: string | undefined) => {
    const seen = new Set<string | undefined>();
    const stack = [from];
    while (stack.length) {
      const at = stack.pop();
      if (at === to) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      stack.push(...(edits.get(at) ?? []), ...writes);
    }
    return false;
  };
  let prior = await normalText(root, head, rel);
  for (const call of calls) {
    if (call.tool !== "write" && !reaches(prior, await normalText(root, `${call.commit}^1`, rel))) return false;
    prior = await normalText(root, call.commit, rel);
  }
  return reaches(prior, text);
}

/** A link of a chain to a HEAD: the normalisation commit of that HEAD and the first-parent commits after it up to a tip. */
interface Link {
  /** Oldest first. */
  commits: string[];
  /** The HEAD the link joined; undefined for a chain that started in an empty repository. */
  head: string | undefined;
}

/**
 * Returns the links of a chain to the HEADs it joined, up to a tip.
 *
 * @param root The root of the work tree.
 * @param tip A commit of the chain.
 *
 * @returns The links, the last joined first.
 *
 * @throws {Error} When `tip` is not a snapshot commit, or git fails.
 */
async function chainLinks(root: string, tip: string): Promise<Link[]> {
  // Commits that a ref other than a chain ref holds are not snapshots: git log stops there.
  const out = await gitOk(root, ["log", "--first-parent", "--format=%H %ae %P", tip, "--not", `--exclude=${CHAIN_PREFIX}*`, "--all"]);
  const spine: string[] = [];
  const links: Link[] = [];
  const after = () => [...spine].reverse();
  for (const line of out.trim().split("\n")) {
    const [commit, email, ...parents] = line.split(" ");
    if (email !== SNAPSHOT_IDENTITY.email) return [...links, { commits: after(), head: commit }];
    spine.push(commit);
    if (parents.length > 1) links.push({ commits: [parents[1], ...after()], head: (await gitOk(root, ["rev-parse", `${parents[1]}^1`])).trim() });
    if (parents.length === 0) return [...links, { commits: after(), head: undefined }];
  }
  // The first parent of the oldest snapshot listed is a commit that a ref holds.
  const oldest = spine.at(-1);
  if (oldest === undefined) throw new Error(`${tip} is not a snapshot commit`);
  return [...links, { commits: after(), head: (await gitOk(root, ["rev-parse", `${oldest}^1`])).trim() }];
}

/**
 * Returns the lines of a HEAD's version of a file that edit and bash calls
 * removed after a link of their chain joined that HEAD.
 *
 * @param root The root of the work tree.
 * @param link The link.
 * @param rel The path relative to `root`.
 * @param edits The commits of the edit and bash calls.
 *
 * @returns The 0-based lines of the editable text of the link's HEAD, and that text.
 */
async function linkRemovals(root: string, link: Link, rel: string, edits: ReadonlySet<string>): Promise<{ lines: number[]; text: string }> {
  const text = await normalText(root, link.head, rel);
  if (text === undefined) return { lines: [], text: "" };
  const want = (await gitOk(root, ["hash-object", "--no-filters", "--stdin"], text)).trim();
  const blobs = (await gitOk(root, ["cat-file", "--batch-check=%(objectname)"], link.commits.map((c) => `${c}:${rel}\n`).join(""))).split("\n");
  // Removals count from the first commit of the link that holds HEAD's version.
  const base = link.commits[blobs.indexOf(want)];
  if (base === undefined) return { lines: [], text };
  const removedBy = await removers(root, base, link.commits.at(-1)!, rel);
  return { lines: removedBy.flatMap((commit, i) => (commit !== undefined && edits.has(commit) ? [i] : [])), text };
}

/**
 * Returns the lines of HEAD's version of a file that edit and bash calls of
 * records removed. A removal counts when the snapshot after the last one that
 * holds the line is an edit or bash call's commit. Removals made before HEAD moved count
 * at the lines that the old and the current HEAD hold unchanged.
 *
 * @param records The file records of one session.
 * @param root The canonical root of the work tree of `path`.
 * @param path The canonical absolute path.
 *
 * @returns The 1-based numbers of lines of HEAD's editable text.
 *
 * @throws {Error} When git cannot attribute the lines.
 */
export async function removedLines(records: readonly FileRecord[], root: string, path: string): Promise<Set<number>> {
  const commits = commitsOf(records, path);
  const edits = new Set(commitsOf(records, path, true));
  if (!edits.size) return new Set();
  const rel = relative(root, path);
  const head = await gitTry(root, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
  const headLines = textLines((await normalText(root, head, rel)) ?? "");
  const lines = new Set<number>();
  for (const link of await chainLinks(root, commits.at(-1)!)) {
    const removed = await linkRemovals(root, link, rel, edits);
    const map = link.head === head ? undefined : lineMap(textLines(removed.text), headLines);
    for (const i of removed.lines) {
      const at = map === undefined ? i : map.get(i);
      if (at !== undefined) lines.add(at + 1);
    }
  }
  return lines;
}
