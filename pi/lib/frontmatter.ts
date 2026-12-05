/**
 * Splits markdown text into its YAML frontmatter and its body. The
 * frontmatter is the text between a first line `---` and the next line
 * `---`.
 *
 * Args:
 *     text: The whole text of a markdown file.
 *
 * Returns:
 *     `frontmatter`, without the `---` lines, or undefined when the first line
 *     is not `---`; `body`, the text after the closing `---` line, or all of
 *     `text` without a frontmatter.
 *
 * Throws:
 *     Error: The first line is `---` and no closing `---` line follows.
 */
export function splitFrontmatter(text: string): { frontmatter?: string; body: string } {
  const lines = text.split("\n");
  if (lines[0] !== "---") return { body: text };
  const end = lines.indexOf("---", 1);
  if (end < 0) throw new Error("frontmatter has no closing ---");
  return { frontmatter: lines.slice(1, end).join("\n"), body: lines.slice(end + 1).join("\n") };
}
