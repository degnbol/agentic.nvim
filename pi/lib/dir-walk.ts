import { type Dirent, lstatSync, readdirSync, realpathSync, type Stats, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Lists the directories and files under `dir`, through symlinks, skipping
 * hidden names. A directory reached twice is listed once.
 *
 * @param dir The directory to walk.
 * @param keep Whether a file of the name goes into `files`.
 *
 * @returns `dirs`, `dir` first, and `files` that `keep` accepts, sorted: each
 *          path joined from `dir` and the names under it, not canonical.
 */
export function walkDir(dir: string, keep: (name: string) => boolean): { dirs: string[]; files: string[] } {
  const dirs = [dir];
  const visited = new Set([realpathSync(dir)]);
  const files: string[] = [];
  for (let i = 0; i < dirs.length; i++) {
    for (const entry of readdirSync(dirs[i], { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dirs[i], entry.name);
      const stat = entry.isSymbolicLink() ? statSync(path, { throwIfNoEntry: false }) : entry;
      if (stat?.isDirectory()) {
        const real = realpathSync(path);
        if (!visited.has(real)) dirs.push(path);
        visited.add(real);
      } else if (stat?.isFile() && keep(entry.name)) files.push(path);
    }
  }
  return { dirs, files: files.sort() };
}

/**
 * Returns the lstat of every entry under `dir`, hidden names included.
 * Symlinks are not followed.
 *
 * @param dir The directory to walk.
 * @param cap The most entries, and the most milliseconds, the walk may take.
 * @param skip The names of directories whose entries are left out.
 *
 * @returns Each path, joined from `dir` and the names under it, to its
 *          stats. `dir` itself is left out. Empty when `dir` does not exist.
 *          Undefined over the cap, or when a directory or entry cannot be read.
 */
export function statTree(dir: string, cap: { entries: number; ms: number }, skip: ReadonlySet<string> = new Set()): Map<string, Stats> | undefined {
  const deadline = performance.now() + cap.ms;
  const stats = new Map<string, Stats>();
  const dirs = [dir];
  for (let i = 0; i < dirs.length; i++) {
    let entries: Dirent[];
    try {
      entries = readdirSync(dirs[i], { withFileTypes: true });
    } catch (error) {
      // A directory removed during the walk has no entries.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return undefined;
    }
    for (const entry of entries) {
      const path = join(dirs[i], entry.name);
      let stat: Stats | undefined;
      try {
        stat = lstatSync(path, { throwIfNoEntry: false });
      } catch {
        return undefined;
      }
      if (stat === undefined) continue;
      stats.set(path, stat);
      if (stat.isDirectory() && !skip.has(entry.name)) dirs.push(path);
      if (stats.size > cap.entries || performance.now() > deadline) return undefined;
    }
  }
  return stats;
}
