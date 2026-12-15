/** The text as pi's `edit` matches against it: no byte order mark, LF line endings. */
export function editableText(raw: string): string {
  return raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/**
 * Applies exact text replacements, each matched against the original text.
 *
 * @param text The original text.
 * @param edits The replacements. Each `oldText` must occur exactly once in
 *              `text`, and no two may overlap.
 *
 * @returns The text with every replacement applied, or undefined when an
 *          `oldText` is empty, missing, not unique, or overlaps another.
 */
export function applyEdits(text: string, edits: { oldText: string; newText: string }[]): string | undefined {
  const spans = edits.map(({ oldText, newText }) => {
    const start = text.indexOf(oldText);
    const unique = oldText !== "" && start >= 0 && text.indexOf(oldText, start + 1) < 0;
    return unique ? { start, end: start + oldText.length, newText } : undefined;
  });
  if (spans.some((s) => s === undefined)) return undefined;
  const sorted = (spans as { start: number; end: number; newText: string }[]).sort((a, b) => a.start - b.start);
  if (sorted.some((s, i) => i > 0 && s.start < sorted[i - 1].end)) return undefined;
  let out = "";
  let at = 0;
  for (const s of sorted) {
    out += text.slice(at, s.start) + s.newText;
    at = s.end;
  }
  return out + text.slice(at);
}
