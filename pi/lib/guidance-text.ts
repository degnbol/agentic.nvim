import { readFileSync } from "node:fs";
import { expand, type ExpandOptions } from "./expand.ts";
import { splitFrontmatter } from "./frontmatter.ts";

/**
 * Returns the guidance text of a markdown file: its body without
 * frontmatter, then the expansion of its inclusions. Body and included text
 * together are at most `opts.totalLimit` characters.
 *
 * @param file The markdown file.
 * @param opts The trusted directories and the size limits.
 *
 * @throws {Error} When `file` cannot be read.
 */
export async function guidanceText(file: string, opts: ExpandOptions): Promise<string> {
  const { body } = splitFrontmatter(readFileSync(file, "utf8"));
  const expansion = await expand(file, { first: 1, last: Infinity }, { ...opts, totalLimit: opts.totalLimit - body.length });
  return [body.trimEnd(), expansion].filter(Boolean).join("\n\n");
}
