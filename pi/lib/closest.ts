/**
 * Returns the Levenshtein distance between two strings: the fewest
 * single-character insertions, deletions and substitutions that turn `a`
 * into `b`.
 */
function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++)
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length];
}

/**
 * Returns the names closest to `target` by Levenshtein distance.
 *
 * Args:
 *     target: The string to compare with.
 *     names: The names to choose from.
 *     n: The number of names to return.
 *
 * Returns:
 *     At most `n` names, the smallest distance first. Names at the same
 *     distance keep their order in `names`.
 */
export function closest(target: string, names: string[], n: number): string[] {
  return names
    .map((name) => ({ name, distance: levenshtein(target, name) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, n)
    .map(({ name }) => name);
}
