/**
 * Whether a glob matches the whole of `text`. `*` matches any characters, `/`
 * included; every other character matches itself.
 */
export function globMatches(glob: string, text: string): boolean {
  // Leftmost matches of the middle parts are exact when `*` is the only
  // wildcard, so the match is linear in the text: no backtracking.
  const parts = glob.split("*");
  if (parts.length === 1) return glob === text;
  const first = parts[0]!;
  const last = parts.at(-1)!;
  if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) return false;
  let at = first.length;
  const end = text.length - last.length;
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at);
    if (found < 0 || found + part.length > end) return false;
    at = found + part.length;
  }
  return true;
}

/** Whether some glob of `patterns` matches the whole of `text`. */
export const someGlob = (patterns: readonly string[], text: string) => patterns.some((p) => globMatches(p, text));
