// pi sessions read from their files: a session and the agents it spawned.
import { readFileSync } from "node:fs";
import { parseSessionEntries, type SessionEntry, type SessionHeader, SessionManager } from "@earendil-works/pi-coding-agent";

/** A session: its id, its active branch and its working directory. */
export interface Session {
  id: string;
  branch: readonly SessionEntry[];
  cwd: string;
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
 * Returns a session and its descendant agents: the agents its `spawn_agent`
 * calls started, and theirs. Each descendant is read from its session file,
 * looked up in `sessionDir` and then in the default session directory of its
 * parent's working directory. A file that cannot be read is skipped.
 *
 * @param session The session.
 * @param sessionDir The directory of the session's file.
 *
 * @returns The session first, then its descendants with their active
 *          branches, breadth first.
 */
export function descendantSessions(session: Session, sessionDir: string): Session[] {
  const sessions = [session];
  const seen = new Set<string>([session.id]);
  for (let i = 0; i < sessions.length; i++) {
    for (const id of spawnedIds(sessions[i].branch)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const file = SessionManager.findById(sessions[i].cwd, id, sessionDir) ?? SessionManager.findById(sessions[i].cwd, id);
      const child = file === undefined ? undefined : loadSession(file);
      if (child !== undefined) sessions.push(child);
    }
  }
  return sessions;
}
