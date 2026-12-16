// The activity log of the writers of a git repository's files: pi sessions
// and editors. Each writer appends its entries to its own JSON-lines file,
// `<common dir>/agentic/activity/<writer>.jsonl`; an entry is the interval
// in which the writer may change files, with the paths it changes when it
// knows them. A later line with an entry's id replaces the earlier one, so a
// writer appends the end of an entry as a second line.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { processExists } from "./process.ts";

/** One interval of a writer, as one JSON line. */
export interface ActivityEntry {
  /** Unique among the writer's entries. */
  id: string;
  /** The process of the writer. */
  pid: number;
  /** Milliseconds since the epoch. */
  start: number;
  /** Milliseconds since the epoch; absent while the entry is open. */
  end?: number;
  /** The canonical absolute paths the writer changes; absent when they are not known. */
  paths?: string[];
}

/** The age, from its end or its start, after which an entry or a writer's file is deleted. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Returns the writer name of a pi session.
 *
 * @param sessionId The session id.
 */
export const sessionWriter = (sessionId: string) => `pi-${sessionId}`;

/**
 * Returns the activity directory of a repository.
 *
 * @param commonDir The absolute common git directory of the repository.
 */
export const activityDir = (commonDir: string) => join(commonDir, "agentic", "activity");

/**
 * Returns the entries of a writer's file, a later line with an id replacing
 * the earlier one. Lines that do not parse are skipped.
 *
 * @param file The writer's file.
 *
 * @returns The entries by id; none for a missing file.
 *
 * @throws {Error} When the file exists and cannot be read.
 */
function readEntries(file: string): Map<string, ActivityEntry> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  const entries = new Map<string, ActivityEntry>();
  for (const line of text.split("\n")) {
    try {
      const entry = JSON.parse(line) as ActivityEntry;
      if (typeof entry.id === "string" && typeof entry.start === "number") entries.set(entry.id, entry);
    } catch {}
  }
  return entries;
}

/**
 * Starts an entry of a writer: appends it to the writer's file. The files
 * of other writers that did not change for a day are deleted, and the
 * writer's own entries older than a day are dropped.
 *
 * @param commonDir The absolute common git directory of the repository.
 * @param writer The writer's name, also the name of its file.
 * @param id The entry's id.
 * @param paths The canonical absolute paths the entry changes; undefined when not known.
 *
 * @returns Ends the entry: appends it again with its end. Further calls do nothing.
 *
 * @throws {Error} When the directory or the file cannot be written.
 */
export async function beginActivity(commonDir: string, writer: string, id: string, paths: string[] | undefined): Promise<() => Promise<void>> {
  const dir = activityDir(commonDir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${writer}.jsonl`);
  const now = Date.now();
  for (const name of readdirSync(dir)) {
    const other = join(dir, name);
    const stat = statSync(other, { throwIfNoEntry: false });
    if (other !== file && stat !== undefined && stat.mtimeMs < now - MAX_AGE_MS) rmSync(other, { force: true });
  }
  const own = [...readEntries(file).values()];
  const kept = own.filter((entry) => (entry.end ?? entry.start) >= now - MAX_AGE_MS);
  if (kept.length < own.length) writeFileSync(file, kept.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  const entry: ActivityEntry = { id, pid: process.pid, start: now, ...(paths && { paths }) };
  appendFileSync(file, `${JSON.stringify(entry)}\n`);
  let ended = false;
  return async () => {
    if (ended) return;
    ended = true;
    appendFileSync(file, `${JSON.stringify({ ...entry, end: Date.now() })}\n`);
  };
}

/**
 * Returns the entries of all writers whose interval meets an interval. An
 * entry without an end counts as open while its process lives.
 *
 * @param commonDir The absolute common git directory of the repository.
 * @param start The start of the interval, in milliseconds since the epoch.
 * @param end The end of the interval, in milliseconds since the epoch.
 * @param except The writer whose entries are left out.
 *
 * @returns The entries' writers and paths, in no order.
 *
 * @throws {Error} When the log exists and cannot be read.
 */
export async function overlappingEntries(commonDir: string, start: number, end: number, except: string): Promise<{ writer: string; paths?: string[] }[]> {
  const dir = activityDir(commonDir);
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".jsonl") && name !== `${except}.jsonl`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names.flatMap((name) =>
    [...readEntries(join(dir, name)).values()]
      .filter((entry) => entry.start <= end && (entry.end ?? (processExists(entry.pid) ? Number.POSITIVE_INFINITY : entry.start)) >= start)
      .map((entry) => ({ writer: name.slice(0, -".jsonl".length), ...(entry.paths && { paths: entry.paths }) })),
  );
}
