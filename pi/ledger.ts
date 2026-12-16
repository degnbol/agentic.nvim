// pi extension loaded by agentic.nvim (`pi --extension`) and by the pi
// package: the file-access ledger (`lib/ledger.ts`). At the end of each turn,
// for each edit call whose result has a patch and each write call that did
// not fail, it snapshots the file on the session's chain and appends a
// `file-access` entry, in call order. Before a top-level `commit` call
// starts, it also records the calls of the turn so far. pi runs a batch
// that holds a sequential tool in source order, so those calls have their
// results by then.
//
// The calls of one turn can run in parallel, and pi runs the calls of one
// file one after the other. A call's result can come when a later call of the
// turn has already changed the file, so the file is read once per record (at
// the commit or at the end of the turn), after the result of its last call, and the snapshots of the earlier calls come
// from undoing the later patches (`turnSnapshots`).
//
// Bash calls report no files, so the files they change come from git: a tree
// of each work tree the session works in, made when the first bash call of a
// batch starts (in a parallel batch, no call of it has run then), and again
// when the turn is recorded (`lib/git-tree.ts`). Each file that differs
// gets a record, of the last bash call of the batch, when its text before
// was the session's own: HEAD's, no file, or the text the session's chain
// holds. Other writers that log to the repository's activity log
// (`lib/activity.ts`) and wrote between the two trees are stored on the
// record, and so is a move of HEAD or refs/stash. A file that such a move
// left equal to HEAD's gets no record.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { ExtensionAPI, ExtensionContext, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { beginActivity, overlappingEntries, sessionWriter } from "./lib/activity.ts";
import { editableText } from "./lib/edits.ts";
import { blobContent, run } from "./lib/git-commit.ts";
import { treeChanges, worktreeTree } from "./lib/git-tree.ts";
import {
  appendSnapshot,
  fileRecords as branchRecords,
  chainRef,
  FILE_ACCESS_ENTRY,
  type FileChange,
  type FileRecord,
  normalText,
  pruneChains,
  REF_MOVE_WRITER,
  turnSnapshots,
} from "./lib/ledger.ts";
import { canonical, git, gitDirs, gitRoots, toolPath } from "./lib/paths.ts";

/** The age after which a chain ref is deleted: its session is unlikely to be resumed. */
const CHAIN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** A call that started in the current turn. */
interface Started {
  /** The order in which the call started: for one file, the order in which pi ran it. */
  order: number;
  /** For a write: whether its file did not exist when the call was made. */
  creates: boolean;
}

/** An applied edit or write call, or a bash change of a file, of the current turn, not recorded yet. */
interface Applied {
  record: FileRecord;
  order: number;
  change: FileChange;
  /** The file's editable text after the call: for an edit, when its result came; undefined when it is not known or there is no file. */
  text?: string;
}

/** A git work tree. */
interface Tree {
  /** The canonical root. */
  root: string;
  /** The absolute git directory of the work tree. */
  gitDir: string;
  /** The absolute common git directory of its repository. */
  commonDir: string;
}

/** A work tree's state before the bash calls of a batch. */
interface TreeState {
  tree: Tree;
  /** The tree of its files. */
  sha: string;
  /** HEAD's commit; undefined for none. */
  head?: string;
  /** refs/stash's commit; undefined for none. */
  stash?: string;
}

/** The bash calls of a batch whose changes are not recorded yet. */
interface BashBatch {
  /** When the first snapshot started, in milliseconds since the epoch. */
  start: number;
  /** The id of the last bash call, which the batch's records take. */
  id: string;
  /** The start order of the last bash call. */
  order: number;
  /** The states of the work trees before the first bash call. */
  states: TreeState[];
}

/**
 * Returns the nearest existing directory of a path.
 *
 * @param path An absolute path.
 */
function existingDir(path: string): string {
  let dir = dirname(path);
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

/**
 * Returns the commits of HEAD and refs/stash of a work tree.
 *
 * @param root The root of the work tree.
 *
 * @returns Each commit; undefined for a ref that does not exist.
 */
async function headAndStash(root: string): Promise<[string | undefined, string | undefined]> {
  const verify = async (ref: string) => (await git(root, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]))?.trim();
  return [await verify("HEAD"), await verify("refs/stash")];
}

/**
 * Returns the blobs of paths in a commit.
 *
 * @param root The root of a work tree.
 * @param commit The commit; undefined for none.
 * @param paths Paths relative to `root`.
 *
 * @returns The sha of each path's blob; a path the commit does not have is absent.
 */
async function pathBlobs(root: string, commit: string | undefined, paths: string[]): Promise<Map<string, string>> {
  if (commit === undefined || !paths.length) return new Map();
  const result = await run(root, ["cat-file", "-Z", "--batch-check=%(objectname) %(objecttype)"], { input: paths.map((path) => `${commit}:${path}\0`).join("") });
  if (result.code !== 0) throw new Error(`git cat-file failed: ${result.stderr.trim()}`);
  const lines = result.stdout.split("\0");
  return new Map(paths.flatMap((path, k) => (lines[k]?.endsWith(" blob") ? [[path, lines[k].split(" ")[0]] as const] : [])));
}

/**
 * Returns the editable text of a blob.
 *
 * @param root The root of a work tree.
 * @param sha The blob; undefined for no file.
 *
 * @returns The text; null for no file; undefined for a binary blob, one with a NUL byte.
 */
async function blobText(root: string, sha: string | undefined): Promise<string | null | undefined> {
  if (sha === undefined) return null;
  const raw = await blobContent(root, sha);
  return raw === undefined || raw.includes("\0") ? undefined : editableText(raw);
}

/**
 * Returns the bash changes of the files of a work tree since its state
 * before a batch's bash calls, attributed to the last of them. A file whose
 * text before is not the session's own (HEAD's, no file, the text of `ref`
 * for a file of `recorded`, or any text for a file of `batch`) and a binary
 * file are left out.
 *
 * @param state The work tree's state before the bash calls.
 * @param index The private index of the session in the work tree.
 * @param bash The bash calls.
 * @param ref The session's chain ref of the work tree.
 * @param recorded The canonical absolute paths of the session's records.
 * @param batch The canonical absolute paths of the batch's own edit and write
 *              calls, which may have run before the state was taken.
 * @param writer The session's writer name in the activity log.
 *
 * @returns The changes, in path order.
 *
 * @throws {Error} When git fails.
 */
async function bashChanges(
  state: TreeState,
  index: string,
  bash: BashBatch,
  ref: string,
  recorded: ReadonlySet<string>,
  batch: ReadonlySet<string>,
  writer: string,
): Promise<Applied[]> {
  const { root, commonDir } = state.tree;
  const changes = (await treeChanges(root, state.sha, await worktreeTree(root, index))).filter((change) => change.before !== change.after);
  const end = Date.now();
  if (!changes.length) return [];
  const [head, stash] = await headAndStash(root);
  const moved = head !== state.head || stash !== state.stash;
  const rels = changes.map((change) => change.path);
  const headBlobs = await pathBlobs(root, state.head, rels);
  const nowBlobs = moved ? await pathBlobs(root, head, rels) : headBlobs;
  const overlaps = await overlappingEntries(commonDir, bash.start, end, writer);
  const applied: Applied[] = [];
  for (const change of changes) {
    // A file that a move of HEAD left as HEAD has it has no lines to own.
    if (moved && change.after === nowBlobs.get(change.path)) continue;
    const path = join(root, change.path);
    const before = await blobText(root, change.before);
    const after = await blobText(root, change.after);
    if (before === undefined || after === undefined) continue;
    const own =
      before === null ||
      batch.has(path) ||
      change.before === headBlobs.get(change.path) ||
      (recorded.has(path) && before === (await normalText(root, ref, change.path)));
    if (!own) continue;
    const writers = new Set(overlaps.filter((entry) => entry.paths === undefined || entry.paths.includes(path)).map((entry) => entry.writer));
    if (moved) writers.add(REF_MOVE_WRITER);
    const op = before === null ? "create" : after === null ? "delete" : "edit";
    const record: FileRecord = { toolCallId: bash.id, tool: "bash", path, op, source: "tool", ...(writers.size && { overlapped: [...writers] }) };
    applied.push({ record, order: bash.order, change: { tool: "bash", before, after }, text: after ?? undefined });
  }
  return applied;
}

/**
 * Returns the applied call of a result, or undefined for a call that is not
 * an applied edit or write.
 *
 * @param event The call's result.
 * @param cwd The directory that a relative path resolves against.
 * @param started The call's start; undefined when no start was seen.
 */
function applied(event: ToolResultEvent, cwd: string, started: Started | undefined): Applied | undefined {
  const input = event.input as { path?: unknown; content?: unknown };
  if (typeof input.path !== "string") return undefined;
  const patch = (event.details as { patch?: unknown } | undefined)?.patch;
  let change: FileChange;
  if (event.toolName === "edit" && typeof patch === "string") change = { tool: "edit", patch };
  else if (event.toolName === "write" && !event.isError && typeof input.content === "string") change = { tool: "write", content: input.content };
  else return undefined;
  const path = canonical(toolPath(input.path, cwd));
  const op = change.tool === "write" && started?.creates ? "create" : "edit";
  const call: Applied = { record: { toolCallId: event.toolCallId, tool: change.tool, path, op, source: "tool" }, order: started?.order ?? Number.MAX_SAFE_INTEGER, change };
  if (change.tool === "edit") {
    try {
      call.text = editableText(readFileSync(path, "utf8"));
    } catch {
      // No text: the edit and the edits before it get no snapshot.
    }
  }
  return call;
}

/**
 * Returns the records of the calls of one turn that changed one file, with
 * their snapshots when they can be made.
 *
 * @param calls The calls, in the order they ran.
 * @param sessionId The session id that names the chain.
 * @param pruneOnce Called with the main work tree root and the work tree
 *                  root before the snapshots.
 * @param fail Called with the error when git fails; the calls not
 *             snapshotted yet then have no snapshot.
 */
async function fileRecords(
  calls: readonly Applied[],
  sessionId: string,
  pruneOnce: (main: string, root: string) => Promise<void>,
  fail: (error: unknown) => void,
): Promise<FileRecord[]> {
  const records = calls.map((call) => call.record);
  const path = records[0].path;
  try {
    const roots = await gitRoots(dirname(path));
    if (roots === undefined) return records;
    const rel = relative(roots.root, path);
    if ((await git(roots.root, ["check-ignore", "-q", "--", rel])) !== undefined) return records;
    const snapshots = turnSnapshots(calls.at(-1)!.text, calls.map((call) => call.change));
    await pruneOnce(roots.main, roots.root);
    const ref = chainRef(sessionId, roots.root);
    for (const [k, snapshot] of snapshots.entries())
      if (snapshot !== undefined) records[k] = { ...records[k], commit: await appendSnapshot(roots.root, ref, rel, snapshot.after, snapshot.before) };
  } catch (error) {
    fail(error);
  }
  return records;
}

export default function (pi: ExtensionAPI) {
  let n_started = 0;
  const started = new Map<string, Started>();
  let turn: Applied[] = [];
  const pruned = new Set<string>();
  const warned = new Set<string>();
  /** The open bash batch; undefined when none is open. */
  let bash: BashBatch | undefined;
  /** The work tree of each directory looked up; undefined outside one. */
  const trees = new Map<string, Promise<Tree | undefined>>();
  /** The ends of the open activity entries, by call id. */
  const open = new Map<string, (() => Promise<void>)[]>();
  /** The private indexes made, to delete at shutdown. */
  const indexes = new Set<string>();
  /** Tells the user of the first failure of each kind in the process. */
  const warn = (ctx: ExtensionContext, what: string, error: unknown) => {
    if (warned.has(what)) return;
    warned.add(what);
    ctx.ui.notify(`agentic ledger: ${what}: ${(error as Error)?.message ?? error}`, "warning");
  };

  /** Returns the work tree that holds an existing directory, looked up once. */
  const treeOf = (dir: string): Promise<Tree | undefined> => {
    if (!trees.has(dir))
      trees.set(
        dir,
        (async () => {
          const roots = await gitRoots(dir);
          const dirs = roots && (await gitDirs(roots.root));
          return roots && dirs && { root: roots.root, ...dirs };
        })(),
      );
    return trees.get(dir)!;
  };

  /** Returns the work trees a bash call can change: the cwd's, and each that holds a file of the session's records. */
  const bashTrees = async (ctx: ExtensionContext): Promise<Tree[]> => {
    const records = branchRecords(ctx.sessionManager.getBranch()).filter((record) => record.commit !== undefined);
    const dirs = new Set([ctx.cwd, ...records.map((record) => existingDir(record.path))]);
    const found = await Promise.all([...dirs].map(treeOf));
    return [...new Map(found.flatMap((tree) => (tree === undefined ? [] : [[tree.root, tree] as const]))).values()];
  };

  const indexOf = (tree: Tree, ctx: ExtensionContext) => join(tree.gitDir, "agentic", `index-${ctx.sessionManager.getSessionId()}`);

  /** Starts the activity entry of a call in the logs of repositories; warns of the logs it could not write. */
  const logCall = async (id: string, commonDirs: string[], paths: string[] | undefined, ctx: ExtensionContext) => {
    const writer = sessionWriter(ctx.sessionManager.getSessionId());
    const begun = await Promise.allSettled([...new Set(commonDirs)].map((dir) => beginActivity(dir, writer, id, paths)));
    open.set(
      id,
      begun.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])),
    );
    for (const result of begun) if (result.status === "rejected") warn(ctx, "the activity log was not written", result.reason);
  };

  /** Ends the activity entries of calls. */
  const endCalls = async (ids: Iterable<string>, ctx: ExtensionContext) => {
    for (const id of [...ids]) {
      const ends = open.get(id) ?? [];
      open.delete(id);
      await Promise.all(ends.map((end) => end())).catch((error) => warn(ctx, "the activity log was not written", error));
    }
  };

  /** Starts the bash batch with the states of the work trees, or makes a call its last bash call. */
  const startBash = async (id: string, order: number, ctx: ExtensionContext) => {
    const bashTreesNow = await bashTrees(ctx);
    await logCall(
      id,
      bashTreesNow.map((tree) => tree.commonDir),
      undefined,
      ctx,
    );
    if (bash !== undefined) {
      Object.assign(bash, { id, order });
      return;
    }
    const start = Date.now();
    const states: TreeState[] = [];
    for (const tree of bashTreesNow) {
      try {
        const index = indexOf(tree, ctx);
        indexes.add(index);
        const [head, stash] = await headAndStash(tree.root);
        states.push({ tree, sha: await worktreeTree(tree.root, index), head, stash });
      } catch (error) {
        warn(ctx, `no snapshot of ${tree.root} before bash, so its changes are not recorded`, error);
      }
    }
    bash = { start, id, order, states };
  };

  /** Returns the bash changes of the batch, and ends it. */
  const takeBash = async (ctx: ExtensionContext): Promise<Applied[]> => {
    const batch = bash;
    bash = undefined;
    if (batch === undefined) return [];
    const sessionId = ctx.sessionManager.getSessionId();
    const recorded = new Set(branchRecords(ctx.sessionManager.getBranch()).map((record) => record.path));
    const batchPaths = new Set(turn.map((call) => call.record.path));
    const applied: Applied[] = [];
    for (const state of batch.states) {
      try {
        const ref = chainRef(sessionId, state.tree.root);
        applied.push(...(await bashChanges(state, indexOf(state.tree, ctx), batch, ref, recorded, batchPaths, sessionWriter(sessionId))));
      } catch (error) {
        warn(ctx, `no snapshot of ${state.tree.root} after bash, so its changes are not recorded`, error);
      }
    }
    return applied;
  };

  /** Snapshots the applied calls of the turn that are not recorded yet, and appends their `file-access` entries. */
  const recordTurn = async (ctx: ExtensionContext) => {
    turn.push(...(await takeBash(ctx)));
    const calls = turn.sort((a, b) => a.order - b.order);
    turn = [];
    started.clear();
    const byPath = Map.groupBy(calls, (call) => call.record.path);
    const pruneOnce = async (main: string, root: string) => {
      if (pruned.has(main)) return;
      pruned.add(main);
      await pruneChains(root, CHAIN_MAX_AGE_MS).catch((error) => warn(ctx, "old snapshot refs were not deleted", error));
    };
    const fail = (error: unknown) => warn(ctx, "no snapshot, so the call's lines are not owned", error);
    // A bash batch gives one record per file, all with the id of its last call.
    const records = new Map<Applied, FileRecord>();
    for (const group of byPath.values()) {
      const groupRecords = await fileRecords(group, ctx.sessionManager.getSessionId(), pruneOnce, fail);
      for (const [k, call] of group.entries()) records.set(call, groupRecords[k]);
    }
    for (const call of calls) pi.appendEntry<FileRecord>(FILE_ACCESS_ENTRY, records.get(call)!);
  };

  pi.on("tool_call", async (event, ctx) => {
    const path = (event.input as { path?: unknown }).path;
    const creates = event.toolName === "write" && typeof path === "string" && !existsSync(toolPath(path, ctx.cwd));
    const order = ++n_started;
    started.set(event.toolCallId, { order, creates });
    // A throw here would block the call.
    try {
      if (event.toolName === "bash") await startBash(event.toolCallId, order, ctx);
      else if ((event.toolName === "edit" || event.toolName === "write") && typeof path === "string") {
        const file = canonical(toolPath(path, ctx.cwd));
        const tree = await treeOf(existingDir(file));
        if (tree !== undefined) await logCall(event.toolCallId, [tree.commonDir], [file], ctx);
      }
    } catch (error) {
      warn(ctx, "the activity log was not written", error);
    }
    // A nested call runs inside another tool's call, whose batch may still run.
    if (event.toolName === "commit" && event.parentToolCallId === undefined) await recordTurn(ctx);
  });

  // Every call ends with this event, also one that was blocked or aborted and has no result.
  pi.on("tool_execution_end", (event, ctx) => endCalls([event.toolCallId], ctx));

  // Synchronous, so that the text of an edit is read before a later call of the turn can change the file.
  pi.on("tool_result", (event, ctx) => {
    const call = applied(event, ctx.cwd, started.get(event.toolCallId));
    if (call !== undefined) turn.push(call);
  });

  pi.on("turn_end", async (_event, ctx) => {
    await recordTurn(ctx);
    await endCalls(open.keys(), ctx);
  });
  pi.on("agent_end", (_event, ctx) => endCalls(open.keys(), ctx));
  pi.on("session_shutdown", async (_event, ctx) => {
    await endCalls(open.keys(), ctx);
    for (const index of indexes) rmSync(index, { force: true });
  });
}
