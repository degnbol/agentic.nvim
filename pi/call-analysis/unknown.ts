/** What the analysis cannot see of a call: the part, and why. */
export type UnknownCode =
  | "structure"
  | "dynamic"
  | "dirty-subst"
  | "redirect"
  | "code-builtin"
  | "inner-code"
  | "unparsed"
  | "unknown-command"
  | "background";

/** A byte range `[start, end)` in UTF-8 bytes. */
export type Range = readonly [number, number];

/**
 * One part of a call that the analysis cannot see. `background`: a statement
 * that runs on after the call returns (`&`) and may change files; its
 * effects are still reported.
 */
export type Unknown = {
  code: UnknownCode;
  /** Where in the command text, in UTF-8 bytes. */
  range?: Range;
  /** Why, where the code alone does not say. */
  detail?: string;
  /** The command part that is not seen. */
  subject?: string;
  /** The index in `Analysis.leaves` of the simple command that the part is. */
  leaf?: number;
  /** The directories the part may run in. Absent when any directory is possible. */
  cwds?: string[];
};

/**
 * Converts a range of JavaScript string indices to UTF-8 bytes.
 *
 * @param text The text the indices are in.
 * @param start The first index, in UTF-16 code units.
 * @param end The index after the last, in UTF-16 code units.
 *
 * @returns The same range in UTF-8 bytes.
 */
export function utf8Range(text: string, start: number, end: number): Range {
  const first = Buffer.byteLength(text.slice(0, start));
  return [first, first + Buffer.byteLength(text.slice(start, end))];
}
