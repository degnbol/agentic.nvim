// Line-wise reading of markdown: the lines outside fenced code, and the
// headings and PDF page markers that place a line in a document.

/** A line of markdown. */
export interface MarkdownLine {
  text: string;
  /** The 1-based line number. */
  number: number;
}

/**
 * Returns the lines of markdown that are outside fenced code blocks. A fence
 * opens with at least three backticks or tildes, indented by at most three
 * spaces, and closes with at least as many of the same character and
 * nothing after them (CommonMark). The fence lines are not returned. An
 * unclosed block runs to the end.
 *
 * @param lines The lines of the markdown.
 */
export function linesOutsideCode(lines: string[]): MarkdownLine[] {
  const outside: MarkdownLine[] = [];
  let fence: string | undefined;
  for (const [i, text] of lines.entries()) {
    const marker = text.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence === undefined && marker) fence = marker;
    else if (fence !== undefined && marker?.[0] === fence[0] && marker.length >= fence.length && /^ {0,3}[`~]+\s*$/.test(text)) fence = undefined;
    else if (fence === undefined) outside.push({ text, number: i + 1 });
  }
  return outside;
}

/**
 * Returns the place that a line starts: the text of an ATX heading, without
 * its `#` and emphasis markers, or `page N` for a PDF page marker line
 * `<!-- page N -->`.
 *
 * @param line A line of markdown outside fenced code.
 *
 * @returns The place. Undefined for every other line.
 */
export function landmark(line: string): string | undefined {
  const heading = line.match(/^#{1,6} +(.+?)\s*$/)?.[1];
  if (heading) return heading.replace(/(\*\*|__|\*|_)(.+?)\1/g, "$2");
  const page = line.match(/^<!-- page (\d+) -->$/)?.[1];
  return page && `page ${page}`;
}
