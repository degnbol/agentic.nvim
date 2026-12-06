/**
 * Returns `text` as a markdown code span: between backtick runs one longer
 * than its longest run, padded with a space when it starts or ends with a
 * backtick.
 *
 * @param text The text, on one line.
 */
export function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}
