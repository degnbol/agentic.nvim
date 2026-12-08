/**
 * Formats rows as a GitHub-flavoured markdown table. A `|` in a cell is
 * escaped as `\|`; a newline becomes a space.
 *
 * @param header The column names.
 * @param rows The rows, each with one cell per column.
 *
 * @returns The table: the header row, the delimiter row and one line per row.
 */
export function markdownTable(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]) => `| ${cells.map((cell) => cell.replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}
