import { readdirSync, realpathSync, statSync } from "node:fs";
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
