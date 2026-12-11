// The directory of live agents: one JSON entry and one Unix socket per pi
// process, named by its pid. A process writes and removes its own entry; a
// reader removes the entry of a process that is gone.
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { gitBranch, gitRoots, xdgStateHome } from "../../lib/paths.ts";
import { writeAtomic } from "../../lib/write-atomic.ts";

/** One live agent. Other extensions add fields of their own. */
export type Entry = {
  /** The pi session id. */
  id: string;
  /** The session name. */
  title?: string;
  cwd: string;
  /** The git work tree that holds `cwd`. */
  root?: string;
  /** The main work tree of the repository of `root`. */
  main?: string;
  branch?: string;
  state: "idle" | "busy";
  /** The id of the agent that spawned this one. */
  parent?: string;
  /** The Neovim server address of the hosting Neovim, else pi's mode, e.g. `tui`. */
  host: string;
  pid: number;
  /** When the session started, in ms since the epoch. */
  started: number;
  /** When the last run started or settled, in ms since the epoch. */
  active: number;
} & Record<string, unknown>;

/** Returns the directory of the agent entries and sockets. */
export function agentsDir(): string {
  return join(xdgStateHome(), "pi/agents");
}

/** Returns the path of the entry of process `pid` in `dir`. */
export function entryPath(dir: string, pid: number): string {
  return join(dir, `${pid}.json`);
}

/** Returns the path of the socket of process `pid` in `dir`. */
export function socketPath(dir: string, pid: number): string {
  return join(dir, `${pid}.sock`);
}

/**
 * Writes `entry` to `dir`, replacing the entry of its pid.
 *
 * @param dir The agents directory.
 * @param entry The entry.
 */
export async function writeEntry(dir: string, entry: Entry): Promise<void> {
  await writeAtomic(entryPath(dir, entry.pid), JSON.stringify(entry), 0o600);
}

/**
 * Removes the entry and the socket of process `pid` from `dir`.
 *
 * @param dir The agents directory.
 * @param pid The process id.
 */
export async function removeEntry(dir: string, pid: number): Promise<void> {
  await Promise.all([rm(entryPath(dir, pid), { force: true }), rm(socketPath(dir, pid), { force: true })]);
}

/** Whether process `pid` exists. A process of another user counts. */
function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * Returns the entries of the live agents in `dir`, earliest start first. An
 * entry whose process is gone is removed. An entry whose process lives but
 * whose socket does not answer is skipped and kept: its pi is between two
 * sessions, or its pid is reused. Of two entries with one session id, the
 * earlier started is kept.
 *
 * @param dir The agents directory.
 * @param probe Whether a server listens at a socket path.
 * @returns The entries.
 */
export async function liveEntries(dir: string, probe: (path: string) => Promise<boolean>): Promise<Entry[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const entries = await Promise.all(
    names.map(async (name): Promise<Entry | undefined> => {
      let entry: Entry;
      try {
        entry = JSON.parse(await readFile(join(dir, name), "utf8")) as Entry;
      } catch {
        return undefined;
      }
      // A pid of 0 or below would signal a process group.
      if (!Number.isInteger(entry.pid) || entry.pid <= 0) return undefined;
      if (!processExists(entry.pid)) {
        await removeEntry(dir, entry.pid);
        return undefined;
      }
      return (await probe(socketPath(dir, entry.pid))) ? entry : undefined;
    }),
  );
  const byId = new Map<string, Entry>();
  for (const entry of entries.filter((e) => e !== undefined).sort((a, b) => a.started - b.started))
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  return [...byId.values()];
}

/**
 * Returns the git work tree, main work tree and branch of `cwd`.
 *
 * @param cwd An existing directory.
 * @returns The three fields, each undefined where it does not apply, so
 *          that a spread of them replaces earlier values.
 */
export async function gitFacts(cwd: string): Promise<Pick<Entry, "root" | "main" | "branch">> {
  const roots = await gitRoots(cwd);
  if (roots === undefined) return { root: undefined, main: undefined, branch: undefined };
  return { ...roots, branch: await gitBranch(cwd) };
}
