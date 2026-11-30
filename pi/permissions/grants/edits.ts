import type { EditPart, LineRange } from "./recoverable.ts";

/** One replacement of pi's `edit` tool. */
export type Replacement = { oldText: string; newText: string };

/** The lines that one replacement of an edit wrote to a file. */
export type EditRecord = {
  /** The resolved path of the file. */
  path: string;
  /** The 1-based line of `lines[0]` after the edit. */
  startLine: number;
  /** The whole lines that hold the new text. */
  lines: string[];
};

/** The text as pi's `edit` matches against it: no byte order mark, LF line endings. */
export function editableText(raw: string): string {
  return raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;

/** The index of the only occurrence of `needle`, or undefined when it does not occur, occurs more than once, or is empty. */
function uniqueIndex(text: string, needle: string): number | undefined {
  const first = needle === "" ? -1 : text.indexOf(needle);
  return first >= 0 && text.indexOf(needle, first + 1) < 0 ? first : undefined;
}

/**
 * Locates each replacement of an edit in the file it changes.
 *
 * Args:
 *     text: The file's text, with no byte order mark and LF line endings.
 *     edits: The replacements.
 *
 * Returns:
 *     One part per replacement, in order.
 */
export function editParts(text: string, edits: readonly Replacement[]): EditPart[] {
  return edits.map((e) => {
    const at = uniqueIndex(text, e.oldText);
    const range: LineRange | undefined = at === undefined ? undefined : [lineAt(text, at), lineAt(text, at + e.oldText.length - 1)];
    return { range, insertsOnly: e.oldText !== "" && e.newText.includes(e.oldText) };
  });
}

/**
 * The lines an edit will write, where they will be once it applies. pi
 * applies every replacement to the original text. A replacement whose new
 * text is empty gives no record. When a replacement is not found exactly
 * once, or two replacements overlap, there are no records.
 *
 * Args:
 *     path: The resolved path of the file.
 *     text: The file's text before the edit, as `editableText` gives it.
 *     edits: The replacements.
 *
 * Returns:
 *     One record per replacement with non-empty new text, in file order.
 */
export function editRecords(path: string, text: string, edits: readonly Replacement[]): EditRecord[] {
  const located = edits.map((e) => ({ ...e, at: uniqueIndex(text, e.oldText) }));
  // A replacement that is not found exactly shifts the lines by an unknown count.
  if (located.some((e) => e.at === undefined)) return [];
  const found = (located as (Replacement & { at: number })[]).sort((a, b) => a.at - b.at);
  if (found.some((e, i) => i > 0 && found[i - 1]!.at + found[i - 1]!.oldText.length > e.at)) return [];
  let after = "";
  let from = 0;
  const spans: [number, number][] = [];
  for (const e of found) {
    after += text.slice(from, e.at);
    spans.push([after.length, after.length + e.newText.length]);
    after += e.newText;
    from = e.at + e.oldText.length;
  }
  after += text.slice(from);
  const lines = after.split("\n");
  return spans
    .filter(([start, end]) => end > start)
    .map(([start, end]) => {
      const first = lineAt(after, start);
      const last = lineAt(after, end - 1);
      return { path, startLine: first, lines: lines.slice(first - 1, last) };
    });
}

/**
 * The line ranges of the records whose lines the file still holds at their
 * start line.
 *
 * Args:
 *     records: Edit records of one file.
 *     lines: The file's lines now.
 *
 * Returns:
 *     The ranges of the intact records.
 */
export function ownedRanges(records: readonly EditRecord[], lines: readonly string[]): LineRange[] {
  return records
    .filter((r) => r.lines.length > 0 && r.lines.every((line, i) => lines[r.startLine - 1 + i] === line))
    .map((r) => [r.startLine, r.startLine + r.lines.length - 1]);
}
