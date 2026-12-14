// The file writes of a pi session and of the agents it spawned: the
// successful `edit` and `write` calls that no commit entry records.
import { readFileSync } from "node:fs";
import { parseSessionEntries, type SessionEntry, type SessionHeader, SessionManager } from "@earendil-works/pi-coding-agent";
import { canonical, toolPath } from "../../lib/paths.ts";

/** The custom entry type that records the tool calls a commit holds. */
export const COMMIT_ENTRY = "commit";

/** The data of a {@link COMMIT_ENTRY} entry. */
export interface CommitEntry {
  /** The `edit` and `write` calls whose content the commits hold, as `<session id>/<tool call id>`. */
  calls: string[];
  /** The commits: the root of the work tree of each, and its sha. */
  commits: { root: string; sha: string }[];
}

/** One replacement of an `edit` call. */
export interface Replacement {
  oldText: string;
  newText: string;
}

/** A successful `edit` call (`edits`) or `write` call (`content`) of one file. */
export type FileCall = {
  /** `<session id>/<tool call id>`: tool call ids are unique only within a session. */
  key: string;
  /** When its result was written, in ms since the epoch. */
  time: number;
} & (
  | { edits: Replacement[] }
  | { content: string }
);

/**
 * Returns the replacements of `edit` call arguments, as pi's edit tool
 * prepares them: `edits` as an array, a JSON string or one object, and a
 * top-level `oldText` and `newText`.
 *
 * @param args The call arguments as the assistant message stores them.
 *
 * @returns The replacements; none for arguments of another shape.
 */
function replacements(args: Record<string, unknown>): Replacement[] {
  const isReplacement = (value: unknown): value is Replacement =>
    typeof value === "object" && value !== null && typeof (value as Replacement).oldText === "string" && typeof (value as Replacement).newText === "string";
  let edits = args.edits;
  if (typeof edits === "string") {
    try {
      edits = JSON.parse(edits);
    } catch {}
  }
  const list = Array.isArray(edits) ? edits : isReplacement(edits) ? [edits] : [];
  return [...list, ...(isReplacement(args) ? [{ oldText: args.oldText, newText: args.newText }] : [])].filter(isReplacement);
}

/**
 * Returns the successful `edit` and `write` calls of a branch, in result order.
 *
 * @param session The session: its id, its entries and its working
 *                directory, which relative tool paths resolve against.
 *
 * @returns Each call with the canonical path of its file.
 */
function fileCalls(session: Session): { path: string; call: FileCall }[] {
  const { id, branch, cwd } = session;
  const pending = new Map<string, { path: string; args: Record<string, unknown>; name: string }>();
  const calls: { path: string; call: FileCall }[] = [];
  for (const entry of branch) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "assistant") {
      for (const block of message.content) {
        if (block.type !== "toolCall" || (block.name !== "edit" && block.name !== "write") || typeof block.arguments.path !== "string") continue;
        pending.set(block.id, { path: canonical(toolPath(block.arguments.path, cwd)), args: block.arguments, name: block.name });
      }
    } else if (message.role === "toolResult" && !message.isError) {
      const found = pending.get(message.toolCallId);
      if (found === undefined) continue;
      const base = { key: `${id}/${message.toolCallId}`, time: Date.parse(entry.timestamp) };
      if (found.name === "write" && typeof found.args.content === "string") calls.push({ path: found.path, call: { ...base, content: found.args.content } });
      else if (found.name === "edit") calls.push({ path: found.path, call: { ...base, edits: replacements(found.args) } });
    }
  }
  return calls;
}

/** Returns the session ids of the agents that successful `spawn_agent` calls of a branch started. */
function spawnedIds(branch: readonly SessionEntry[]): string[] {
  return branch.flatMap((entry) => {
    if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.isError || entry.message.toolName !== "spawn_agent") return [];
    const id = (entry.message.details as { id?: unknown } | undefined)?.id;
    return typeof id === "string" ? [id] : [];
  });
}

/**
 * Returns the data of the {@link COMMIT_ENTRY} entries of a branch.
 *
 * @param branch A session's active branch.
 *
 * @returns The data, in entry order.
 */
function commitEntries(branch: readonly SessionEntry[]): Partial<CommitEntry>[] {
  return branch.flatMap((entry) => (entry.type === "custom" && entry.customType === COMMIT_ENTRY ? [entry.data as Partial<CommitEntry>] : []));
}

/**
 * Returns the calls that the {@link COMMIT_ENTRY} entries of a branch record.
 *
 * @param branch A session's active branch.
 *
 * @returns The calls, as `<session id>/<tool call id>`.
 */
function committedCalls(branch: readonly SessionEntry[]): string[] {
  return commitEntries(branch).flatMap((data) => data.calls ?? []);
}

/**
 * Returns the last commit that the {@link COMMIT_ENTRY} entries of a branch
 * record in each work tree.
 *
 * @param branch A session's active branch.
 *
 * @returns The root of each work tree to the sha of the commit.
 */
export function lastCommits(branch: readonly SessionEntry[]): Map<string, string> {
  return new Map(commitEntries(branch).flatMap((data) => (data.commits ?? []).map(({ root, sha }) => [root, sha] as const)));
}

/** A session: its id, its active branch and its working directory. */
export interface Session {
  id: string;
  branch: readonly SessionEntry[];
  cwd: string;
}

/**
 * Reads a session file.
 *
 * @param path The session file.
 *
 * @returns The session with its active branch; undefined when the file cannot be read.
 */
function loadSession(path: string): Session | undefined {
  let entries: ReturnType<typeof parseSessionEntries>;
  try {
    entries = parseSessionEntries(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  const header = entries.find((e): e is SessionHeader => e.type === "session");
  if (header === undefined) return undefined;
  return { id: header.id, branch: SessionManager.inMemory(header.cwd, undefined, entries).getBranch(), cwd: header.cwd };
}

/**
 * Returns the file writes of a session and of its descendant agents (the
 * agents its `spawn_agent` calls started, and theirs) that no commit entry
 * of any of these sessions records. A descendant's session is read from its
 * file in `sessionDir`, else in the default session directory of its
 * parent's working directory: its active branch.
 *
 * @param session The session.
 * @param sessionDir The directory of the session's file.
 *
 * @returns For each canonical file path, its successful `edit` and `write`
 *          calls, in result order (ties keep the session order).
 */
export function sessionEdits(session: Session, sessionDir: string): Map<string, FileCall[]> {
  const sessions = [session];
  const seen = new Set<string>();
  for (let i = 0; i < sessions.length; i++) {
    for (const id of spawnedIds(sessions[i].branch)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const file = SessionManager.findById(sessions[i].cwd, id, sessionDir) ?? SessionManager.findById(sessions[i].cwd, id);
      const child = file === undefined ? undefined : loadSession(file);
      if (child !== undefined) sessions.push(child);
    }
  }
  const committed = new Set(sessions.flatMap((s) => committedCalls(s.branch)));
  const calls = sessions
    .flatMap(fileCalls)
    .filter(({ call }) => !committed.has(call.key))
    .sort((a, b) => a.call.time - b.call.time);
  const byPath = new Map<string, FileCall[]>();
  for (const { path, call } of calls) byPath.set(path, [...(byPath.get(path) ?? []), call]);
  return byPath;
}
