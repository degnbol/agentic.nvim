import { diffArrays } from "diff";

/** A run of changed lines between two versions, 0-based. */
export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

/**
 * Returns the runs of changed lines between two versions of a text, as
 * `diff -U0` gives them.
 *
 * @param from The lines of the old version.
 * @param to The lines of the new version.
 *
 * @returns The hunks, in order. A hunk with no old lines starts at the old
 *          line that follows it.
 */
export function lineHunks(from: string[], to: string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let open: Hunk | undefined;
  let i = 0;
  let j = 0;
  for (const part of diffArrays(from, to)) {
    const n = part.value.length;
    if (!part.added && !part.removed) {
      open = undefined;
      i += n;
      j += n;
      continue;
    }
    if (open === undefined) {
      open = { oldStart: i, oldCount: 0, newStart: j, newCount: 0 };
      hunks.push(open);
    }
    if (part.added) {
      open.newCount += n;
      j += n;
    } else {
      open.oldCount += n;
      i += n;
    }
  }
  return hunks;
}

/**
 * Maps the lines of one version of a text to the lines of another that hold
 * them unchanged: the lines outside the hunks of {@link lineHunks}.
 *
 * @param from The lines of the old version.
 * @param to The lines of the new version.
 *
 * @returns The 0-based index in `to` of each unchanged 0-based index of `from`.
 */
export function lineMap(from: string[], to: string[]): Map<number, number> {
  const map = new Map<number, number>();
  let i = 0;
  let j = 0;
  const keep = (end: number) => {
    while (i < end) map.set(i++, j++);
  };
  for (const hunk of lineHunks(from, to)) {
    keep(hunk.oldStart);
    i += hunk.oldCount;
    j += hunk.newCount;
  }
  keep(from.length);
  return map;
}
