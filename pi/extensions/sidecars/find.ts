// Finds the editing sidecars of a file, as defined in
// ~/dotfiles/agents/skills/learn/references/editing-sidecars.md.
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, parse } from "node:path";

/** Whether `path` is a regular file, after symlinks. */
function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

/**
 * Returns the editing sidecars of a file that exist: `<stem>.editing.md` and
 * `.<stem>.editing.md` beside it (only the first for a stem that starts with
 * a dot), then `EDITING.md` and `.editing.md` of each directory from its own
 * up to the nearest one with a `.git` entry, the home directory or `/`.
 *
 * @param target The canonical path of the file, which need not exist.
 *
 * @returns The sidecar paths, in that order. Empty when `target` is itself a
 *          sidecar.
 */
export function sidecarsOf(target: string): string[] {
  const base = basename(target);
  if (base === "EDITING.md" || base.endsWith(".editing.md")) return [];
  const stem = parse(base).name;
  const names = stem.startsWith(".") ? [`${stem}.editing.md`] : [`${stem}.editing.md`, `.${stem}.editing.md`];
  let dir = dirname(target);
  const sidecars = names.map((name) => join(dir, name));
  for (;;) {
    sidecars.push(join(dir, "EDITING.md"), join(dir, ".editing.md"));
    if (existsSync(join(dir, ".git")) || dir === homedir() || dirname(dir) === dir) break;
    dir = dirname(dir);
  }
  return sidecars.filter(isFile);
}
