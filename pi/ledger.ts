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
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import type { ExtensionAPI, ExtensionContext, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { editableText } from "./lib/edits.ts";
import { appendSnapshot, chainRef, FILE_ACCESS_ENTRY, type FileChange, type FileRecord, pruneChains, turnSnapshots } from "./lib/ledger.ts";
import { canonical, git, gitRoots, toolPath } from "./lib/paths.ts";

/** The age after which a chain ref is deleted: its session is unlikely to be resumed. */
const CHAIN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** A call that started in the current turn. */
interface Started {
  /** The order in which the call started: for one file, the order in which pi ran it. */
  order: number;
  /** For a write: whether its file did not exist when the call was made. */
  creates: boolean;
}

/** An applied edit or write call of the current turn, not recorded yet. */
interface Applied {
  record: FileRecord;
  order: number;
  change: FileChange;
  /** For an edit: the file's editable text when its result came; undefined when it could not be read. */
  text?: string;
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
  let warned = false;
  /** Tells the user of the first failure of the process. */
  const warn = (ctx: ExtensionContext, what: string, error: unknown) => {
    if (warned) return;
    warned = true;
    ctx.ui.notify(`agentic ledger: ${what}: ${(error as Error)?.message ?? error}`, "warning");
  };

  /** Snapshots the applied calls of the turn that are not recorded yet, and appends their `file-access` entries. */
  const recordTurn = async (ctx: ExtensionContext) => {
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
    const records = new Map<string, FileRecord>();
    for (const group of byPath.values())
      for (const record of await fileRecords(group, ctx.sessionManager.getSessionId(), pruneOnce, fail)) records.set(record.toolCallId, record);
    for (const call of calls) pi.appendEntry<FileRecord>(FILE_ACCESS_ENTRY, records.get(call.record.toolCallId)!);
  };

  pi.on("tool_call", async (event, ctx) => {
    const path = (event.input as { path?: unknown }).path;
    const creates = event.toolName === "write" && typeof path === "string" && !existsSync(toolPath(path, ctx.cwd));
    started.set(event.toolCallId, { order: ++n_started, creates });
    // A nested call runs inside another tool's call, whose batch may still run.
    if (event.toolName === "commit" && event.parentToolCallId === undefined) await recordTurn(ctx);
  });

  // Synchronous, so that the text of an edit is read before a later call of the turn can change the file.
  pi.on("tool_result", (event, ctx) => {
    const call = applied(event, ctx.cwd, started.get(event.toolCallId));
    if (call !== undefined) turn.push(call);
  });

  pi.on("turn_end", (_event, ctx) => recordTurn(ctx));
}
