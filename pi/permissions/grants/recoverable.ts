import type { Hunk } from "../util/git.ts";

/** A line range, 1-based and inclusive. */
export type LineRange = readonly [number, number];

/** The kind of change to a file: a whole-file write, an edit of parts, or a delete. */
export type ChangeKind = "write" | "edit" | "delete";

/** One replacement of an edit, located in the file it changes. */
export type EditPart = {
  /** The lines that the replaced text spans, or undefined when it is not found exactly once. */
  range: LineRange | undefined;
  /** The new text holds the replaced text: the edit only inserts. */
  insertsOnly: boolean;
};

/** The state of a file that decides whether a change to it can be undone. */
export type FileState = {
  exists: boolean;
  isDirectory: boolean;
  /** Tracked in the index of its git repository. */
  tracked: boolean;
  /** Git could not say whether the file is tracked, or what its unstaged changes are. */
  gitUnknown: boolean;
  /** The unstaged changes. */
  hunks: readonly Hunk[];
  /** Below a temp root, in literal and resolved form. */
  tmp: boolean;
  /** The 1-based lines that earlier calls of this session wrote and that no later writer changed. */
  owned: ReadonlySet<number>;
};

/** Below a temp root and known to git as untracked: a write, edit or delete loses nothing the user keeps. */
export const isScratch = (s: FileState) => s.tmp && !s.tracked && !s.gitUnknown;

const overlaps = (a: LineRange, b: LineRange) => !(a[1] < b[0] || b[1] < a[0]);

/**
 * The unstaged hunks that an edit part may overwrite.
 *
 * @param part The located replacement.
 * @param hunks The unstaged hunks of the file.
 *
 * @returns The hunks the part overlaps; none when it is not located or only inserts.
 */
export function overwrittenHunks(part: EditPart, hunks: readonly Hunk[]): Hunk[] {
  const range = part.range;
  if (range === undefined || part.insertsOnly) return [];
  return hunks.filter((h) => overlaps(range, [h.startLine, h.endLine]));
}

/**
 * Why an edit part may destroy unstaged work, or undefined when it does not:
 * it is found exactly and only inserts, or every line of each unstaged hunk
 * it overlaps is a line that an earlier call of the session wrote.
 */
function partRisk(part: EditPart, s: FileState): string | undefined {
  // pi applies a replacement it does not find exactly by a fuzzy match, which rewrites whole lines.
  if (!part.range) return "could not locate the edit target";
  for (const h of overwrittenHunks(part, s.hunks)) {
    // A pure deletion has no lines on disk that an earlier call could own.
    if (h.count === 0) return "the edit overlaps a deletion of unstaged lines";
    for (let line = h.startLine; line <= h.endLine; line++) if (!s.owned.has(line)) return "the edit overlaps unstaged changes";
  }
  return undefined;
}

/**
 * Why a change to a file cannot be undone, or undefined when it can. A write
 * or edit can be undone when the file does not exist, is scratch, or is
 * tracked and the change overwrites no unstaged changes. A delete can be
 * undone when the file is tracked and has no unstaged changes. A delete of
 * scratch always gives a reason.
 *
 * @param kind The kind of change.
 * @param s The file's state.
 * @param parts The located replacements of an `edit`. Other kinds ignore them.
 *
 * @returns The reason, or undefined when the change can be undone.
 */
export function unrecoverableReason(kind: ChangeKind, s: FileState, parts: readonly EditPart[] = []): string | undefined {
  if (s.gitUnknown) return "git cannot tell the file's state";
  if (kind === "delete") {
    if (!s.exists) return "the file does not exist";
    if (s.isDirectory) return "the path is a directory";
  } else if (isScratch(s) || !s.exists) return undefined;
  if (!s.tracked) return "the file is not tracked by git";
  if (s.hunks.length === 0) return undefined;
  if (kind !== "edit") return "the file has unstaged changes";
  for (const part of parts) {
    const risk = partRisk(part, s);
    if (risk) return risk;
  }
  return undefined;
}
