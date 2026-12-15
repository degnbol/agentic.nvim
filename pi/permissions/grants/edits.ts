import type { EditPart, LineRange } from "./recoverable.ts";

/** One replacement of pi's `edit` tool. */
export type Replacement = { oldText: string; newText: string };

const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;

/** The index of the only occurrence of `needle`, or undefined when it does not occur, occurs more than once, or is empty. */
function uniqueIndex(text: string, needle: string): number | undefined {
  const first = needle === "" ? -1 : text.indexOf(needle);
  return first >= 0 && text.indexOf(needle, first + 1) < 0 ? first : undefined;
}

/**
 * Locates each replacement of an edit in the file it changes.
 *
 * @param text The file's text, with no byte order mark and LF line endings.
 * @param edits The replacements.
 *
 * @returns One part per replacement, in order.
 */
export function editParts(text: string, edits: readonly Replacement[]): EditPart[] {
  return edits.map((e) => {
    const at = uniqueIndex(text, e.oldText);
    const range: LineRange | undefined = at === undefined ? undefined : [lineAt(text, at), lineAt(text, at + e.oldText.length - 1)];
    return { range, insertsOnly: e.oldText !== "" && e.newText.includes(e.oldText) };
  });
}
