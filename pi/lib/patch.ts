import { applyPatch, parsePatch, reversePatch } from "diff";

/**
 * Returns the text before a unified patch, from the text after it.
 *
 * @param patch A unified patch of one file, such as the `patch` of pi's edit tool.
 * @param after The text after the patch.
 *
 * @returns The text before, or undefined when the patch does not apply in reverse.
 */
export function reverseText(patch: string, after: string): string | undefined {
  const files = parsePatch(patch);
  if (files.length !== 1) return undefined;
  const before = applyPatch(after, reversePatch(files[0]));
  return before === false ? undefined : before;
}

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
