// pi extension loaded by agentic.nvim (`pi --extension`) and by the pi
// package: the file-access ledger (`lib/ledger.ts`). At the end of each turn,
// for each edit call whose result has a patch and each write call that did
// not fail, it snapshots the file on the session's chain and appends a
// `file-access` entry, in call order. Before a top-level `commit` call
// starts, it also records the calls of the turn so far. pi runs a batch
// that holds a sequential tool in source order, so those calls have their
// results by then.
//
// For a bash call, the ledger checks the files that the call's analysis says
// it may change (`lib/bash-scope.ts`) when the call starts, after the
// permission decision, and again at its result (`lib/file-changes.ts`). Each
// file that changed gets a `file-access` entry, with a snapshot when its text
// before was read. A call whose changes are not all known gets a
// `file-access-unknown` entry. The calls of a parallel batch run at the same
// time: a file that changed in the run of a bash call and of a sibling edit or
// write is left to the edit or write, and a file that sibling bash calls saw
// change gets one record, which names the siblings.
//
// The calls of one turn can run in parallel, and pi runs the calls of one
// file one after the other. A call's result can come when a later call of the
// turn has already changed the file, so the file is read once per record (at
// the commit or at the end of the turn), after the result of its last call, and the snapshots of the earlier calls come
// from undoing the later patches (`turnSnapshots`).
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import type { ExtensionAPI, ExtensionContext, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { settingsAnalyser } from "./lib/analyser.ts";
import { bashScope } from "./lib/bash-scope.ts";
import { editableText } from "./lib/edits.ts";
import { type ChangedFile, captureState, changedFiles, type FileScope, type ScopeState } from "./lib/file-changes.ts";
import { blobId } from "./lib/git-commit.ts";
import {
  appendSnapshot,
  chainRef,
  FILE_ACCESS_ENTRY,
  FILE_UNKNOWN_ENTRY,
  type FileChange,
  type FileRecord,
  pruneChains,
  turnSnapshots,
  type UnknownItem,
  type UnknownRecord,
} from "./lib/ledger.ts";
import { canonical, gitRoots, isIgnored, toolPath } from "./lib/paths.ts";

/** The age after which a chain ref is deleted: its session is unlikely to be resumed. */
const CHAIN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** The most file records of one bash call. The files after them are counted per directory. */
const MAX_BASH_RECORDS = 200;

/** A call that started in the current turn. */
interface Started {
  /** The order in which the call started: for one file, the order in which pi ran it. */
  order: number;
  /** For a write: whether its file did not exist when the call was made. */
  creates: boolean;
  /** The calls that ran at the same time: one started while the other had no result. */
  siblings: Set<string>;
}

/** An applied edit or write call, or a file a bash call changed, of the current turn, not recorded yet. */
interface Applied {
  record: FileRecord;
  order: number;
  change: FileChange;
  /** For an edit: the file's editable text when its result came; undefined when it could not be read. */
  text?: string;
}

/** What the ledger checks of a bash call that has not given its result. */
interface BashCapture {
  scope: FileScope;
  unknowns: UnknownItem[];
  /** The capture when the call started; undefined when the check failed. */
  before?: ScopeState;
}

/** A bash call of the current turn that gave its result, not recorded yet. */
interface Observed {
  toolCallId: string;
  started: Started;
  /** The order in which the call gave its result. */
  n_result: number;
  scope: FileScope;
  unknowns: UnknownItem[];
  changed: ChangedFile[];
  /** The paths, roots and folders of `scope` that were not captured in full. */
  capped: string[];
}

const EMPTY_SCOPE: FileScope = { paths: [], git: [], folders: [] };

/**
 * Returns the records of the files that the bash calls of one turn changed,
 * and the unknown records of the calls whose changes are not all known.
 * A rewrite with the same content gets no record. A file that an edit or
 * write call of the same time changed is an unknown item, not a record. A
 * file that a sibling bash call recorded gets no second record. After
 * {@link MAX_BASH_RECORDS} records of a call, its files are counted per
 * directory.
 *
 * @param calls The bash calls, in the order they started.
 * @param edited The paths of the applied edit and write calls of the turn, by call id.
 *
 * @returns The records, and the unknown records.
 */
function bashRecords(calls: readonly Observed[], edited: ReadonlyMap<string, string>): { applied: Applied[]; unknown: UnknownRecord[] } {
  const applied: Applied[] = [];
  const unknown: UnknownRecord[] = [];
  /** Per path: the bash call that recorded it, and its record. */
  const recorded = new Map<string, { call: Observed; entry: Applied }>();
  for (const call of calls) {
    const siblings = [...call.started.siblings];
    const items = [...call.unknowns];
    const unrecorded: Record<string, number> = {};
    let n_records = 0;
    for (const change of call.changed) {
      const { path, op } = change;
      // A rewrite of the same content changes no line.
      if (op === "edit" && change.before !== undefined && change.before === change.after) continue;
      if (siblings.some((id) => edited.get(id) === path)) items.push({ code: "concurrent", subject: path });
      else if (call.started.siblings.has(recorded.get(path)?.call.toolCallId ?? "")) {
        // The sibling whose result came last saw the file after both calls.
        const first = recorded.get(path)!;
        if (call.n_result > first.call.n_result) {
          const { entry } = first;
          const before = entry.change.tool === "bash" ? entry.change.before : undefined;
          const existed = entry.record.op !== "create";
          const merged = !existed ? "create" : op === "delete" ? "delete" : "edit";
          entry.change = { tool: "bash", op: merged, before, after: change.after };
          const { afterHash: _, ...record } = entry.record;
          entry.record = { ...record, op: merged, ...(change.after !== undefined && { afterHash: blobId(change.after) }) };
          recorded.set(path, { call, entry });
        }
      }
      else if (n_records >= MAX_BASH_RECORDS) unrecorded[dirname(path)] = (unrecorded[dirname(path)] ?? 0) + 1;
      else {
        n_records++;
        const record: FileRecord = {
          toolCallId: call.toolCallId,
          tool: "bash",
          path,
          op,
          source: "observed",
          ...(change.before !== undefined && { beforeHash: blobId(change.before) }),
          ...(change.after !== undefined && { afterHash: blobId(change.after) }),
          ...(siblings.length && { siblings }),
        };
        const entry: Applied = { record, order: call.started.order, change: { tool: "bash", op, before: change.before, after: change.after } };
        applied.push(entry);
        recorded.set(path, { call, entry });
      }
    }
    if (items.length || call.capped.length || Object.keys(unrecorded).length) {
      unknown.push({ toolCallId: call.toolCallId, items, checked: call.scope, capped: call.capped, unrecorded });
    }
  }
  return { applied, unknown };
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
    if (await isIgnored(roots.root, rel)) return records;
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
  const analyser = settingsAnalyser(pi);
  let n_started = 0;
  const started = new Map<string, Started>();
  /** The calls that started and gave no result yet. */
  const running = new Set<string>();
  const captures = new Map<string, BashCapture>();
  let turn: Applied[] = [];
  let observed: Observed[] = [];
  let n_results = 0;
  const pruned = new Set<string>();
  let warned = false;
  /** Tells the user of the first failure of the process. */
  const warn = (ctx: ExtensionContext, what: string, error: unknown) => {
    if (warned) return;
    warned = true;
    ctx.ui.notify(`agentic ledger: ${what}: ${(error as Error)?.message ?? error}`, "warning");
  };

  /**
   * Captures the files a bash call may change.
   *
   * @param command The call's command.
   * @param cwd The directory it starts in.
   *
   * @returns The capture. When the analysis or the capture fails, it has an
   *          empty scope and a `failed` unknown item.
   */
  const openCapture = async (command: string, cwd: string): Promise<BashCapture> => {
    try {
      const { scope, unknowns } = await bashScope((await analyser()).analyse(command, cwd));
      return { scope, unknowns, before: await captureState(scope) };
    } catch (error) {
      return { scope: EMPTY_SCOPE, unknowns: [{ code: "failed", subject: (error as Error)?.message ?? String(error) }] };
    }
  };

  /**
   * Snapshots the applied calls and the bash changes of the turn that are not
   * recorded yet, and appends their `file-access` entries, then the
   * `file-access-unknown` entries. The calls that started and gave no result
   * (blocked or aborted) are dropped.
   */
  const recordTurn = async (ctx: ExtensionContext) => {
    const edited = new Map(turn.map((call) => [call.record.toolCallId, call.record.path]));
    const bash = bashRecords(
      observed.sort((a, b) => a.started.order - b.started.order),
      edited,
    );
    const calls = [...turn, ...bash.applied].sort((a, b) => a.order - b.order);
    turn = [];
    observed = [];
    started.clear();
    running.clear();
    captures.clear();
    const byPath = Map.groupBy(calls, (call) => call.record.path);
    const pruneOnce = async (main: string, root: string) => {
      if (pruned.has(main)) return;
      pruned.add(main);
      await pruneChains(root, CHAIN_MAX_AGE_MS).catch((error) => warn(ctx, "old snapshot refs were not deleted", error));
    };
    const fail = (error: unknown) => warn(ctx, "no snapshot, so the call's lines are not owned", error);
    const key = (record: FileRecord) => `${record.toolCallId}\0${record.path}`;
    const records = new Map<string, FileRecord>();
    for (const group of byPath.values())
      for (const record of await fileRecords(group, ctx.sessionManager.getSessionId(), pruneOnce, fail)) records.set(key(record), record);
    for (const call of calls) pi.appendEntry<FileRecord>(FILE_ACCESS_ENTRY, records.get(key(call.record))!);
    for (const record of bash.unknown) pi.appendEntry<UnknownRecord>(FILE_UNKNOWN_ENTRY, record);
  };

  pi.on("tool_call", async (event, ctx) => {
    const id = event.toolCallId;
    const path = (event.input as { path?: unknown }).path;
    const creates = event.toolName === "write" && typeof path === "string" && !existsSync(toolPath(path, ctx.cwd));
    started.set(id, { order: ++n_started, creates, siblings: new Set(running) });
    for (const other of running) started.get(other)?.siblings.add(id);
    running.add(id);
    const command = (event.input as { command?: unknown }).command;
    if (event.toolName === "bash" && typeof command === "string") captures.set(id, await openCapture(command, ctx.cwd));
    // A nested call runs inside another tool's call, whose batch may still run.
    if (event.toolName === "commit" && event.parentToolCallId === undefined) await recordTurn(ctx);
  });

  pi.on("tool_result", async (event, ctx) => {
    const id = event.toolCallId;
    // Before the first await, so that the text of an edit is read before a later call of the turn can change the file.
    const call = applied(event, ctx.cwd, started.get(id));
    if (call !== undefined) turn.push(call);
    running.delete(id);
    const capture = captures.get(id);
    const start = started.get(id);
    if (capture === undefined || start === undefined) return;
    captures.delete(id);
    const { scope, before } = capture;
    const unknowns = [...capture.unknowns];
    let changes = { changed: [] as ChangedFile[], capped: [] as string[] };
    try {
      if (before !== undefined) changes = changedFiles(before, await captureState(scope, before));
    } catch (error) {
      unknowns.push({ code: "failed", subject: (error as Error)?.message ?? String(error) });
    }
    observed.push({ toolCallId: id, started: start, n_result: ++n_results, scope, unknowns, ...changes });
  });

  pi.on("turn_end", (_event, ctx) => recordTurn(ctx));
}
