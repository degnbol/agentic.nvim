import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Returns the root directory of a file, as Neovim's `vim.fs.root()` finds it
 * from a server's `root_markers`.
 *
 * @param file An absolute path.
 * @param markers Priority levels, highest first. A level is one marker name,
 *        or a list of names of the same priority. A marker is a file or a
 *        directory, such as `.git`.
 *
 * @returns The nearest parent of `file` that holds a marker of the first level
 *          that some parent holds. Undefined when no parent holds a marker.
 */
export function rootOf(file: string, markers: (string | string[])[]): string | undefined {
  for (const level of markers) {
    const names = typeof level === "string" ? [level] : level;
    for (let dir = dirname(file); ; dir = dirname(dir)) {
      if (names.some((name) => existsSync(join(dir, name)))) return dir;
      if (dirname(dir) === dir) break;
    }
  }
  return undefined;
}
