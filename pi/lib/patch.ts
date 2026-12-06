import { parsePatch } from "diff";

/**
 * Returns the lines of the new file that a unified patch adds or changes.
 *
 * @param patch A unified patch of one file.
 *
 * @returns The 1-based line numbers in the new file.
 */
export function changedLines(patch: string): Set<number> {
  const lines = new Set<number>();
  for (const file of parsePatch(patch)) {
    for (const hunk of file.hunks) {
      let line = hunk.newStart;
      for (const row of hunk.lines) {
        if (row.startsWith("+")) lines.add(line++);
        else if (row.startsWith(" ")) line++;
      }
    }
  }
  return lines;
}
