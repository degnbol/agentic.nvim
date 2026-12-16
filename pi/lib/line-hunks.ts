import { diffArrays } from "diff";

/** A run of changed lines between two versions, 0-based. */
export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

/**
 * Moves each run of changed lines of one version, among the positions where
 * it gives the same diff, to where it holds the most preferred lines. A run
 * moves by one line when the line next to it, unchanged, equals its line at
 * the other end; it keeps its place on a tie. This is git's "slider" of a
 * diff (`xdl_change_compact`), with a preference in place of git's heuristics.
 *
 * @param lines The lines of the version.
 * @param changed Whether each line is changed; updated in place.
 * @param preferred The 0-based preferred lines.
 */
function slideRuns(lines: readonly string[], changed: boolean[], preferred: ReadonlySet<number>): void {
  const held = (start: number, n: number) => Array.from({ length: n }, (_, k) => start + k).filter((k) => preferred.has(k)).length;
  let s = 0;
  while (s < lines.length) {
    if (!changed[s]) {
      s++;
      continue;
    }
    let e = s;
    while (e < lines.length && changed[e]) e++;
    const n = e - s;
    let best = s;
    for (let p = s; p > 0 && !changed[p - 1] && lines[p - 1] === lines[p + n - 1]; p--) if (held(p - 1, n) > held(best, n)) best = p - 1;
    for (let p = s; p + n < lines.length && !changed[p + n] && lines[p] === lines[p + n]; p++) if (held(p + 1, n) > held(best, n)) best = p + 1;
    changed.fill(false, s, e).fill(true, best, best + n);
    s = Math.max(e, best + n);
  }
}

/**
 * Returns the runs of changed lines between two versions of a text, as
 * `diff -U0` gives them.
 *
 * @param from The lines of the old version.
 * @param to The lines of the new version.
 * @param preferred The 0-based lines of each version that the hunks should
 *                  hold: where repeated lines let a run of removed lines of
 *                  `from` or added lines of `to` take more than one place,
 *                  it takes the place that holds the most of them. Another
 *                  source of the change, such as git blame, can align
 *                  repeated lines otherwise than this diff; its changed lines
 *                  make the hunks agree with it.
 *
 * @returns The hunks, in order. A hunk with no old lines starts at the old
 *          line that follows it.
 */
export function lineHunks(from: string[], to: string[], preferred: { from?: ReadonlySet<number>; to?: ReadonlySet<number> } = {}): Hunk[] {
  const removed = from.map(() => false);
  const added = to.map(() => false);
  let i = 0;
  let j = 0;
  for (const part of diffArrays(from, to)) {
    const n = part.value.length;
    if (part.removed) removed.fill(true, i, i + n);
    if (part.added) added.fill(true, j, j + n);
    if (!part.added) i += n;
    if (!part.removed) j += n;
  }
  if (preferred.from) slideRuns(from, removed, preferred.from);
  if (preferred.to) slideRuns(to, added, preferred.to);
  // The unchanged lines of the two versions pair in order.
  const hunks: Hunk[] = [];
  i = 0;
  j = 0;
  while (i < from.length || j < to.length) {
    if (i < from.length && j < to.length && !removed[i] && !added[j]) {
      i++;
      j++;
      continue;
    }
    const hunk = { oldStart: i, oldCount: 0, newStart: j, newCount: 0 };
    for (; i < from.length && removed[i]; i++) hunk.oldCount++;
    for (; j < to.length && added[j]; j++) hunk.newCount++;
    hunks.push(hunk);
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
