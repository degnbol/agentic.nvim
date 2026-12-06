// Finds the path and command tokens of a markdown file. In Claude Code's
// syntax, `@path` imports a file into a memory file
// (https://code.claude.com/docs/en/memory#claude-md-imports) and !`cmd`
// inserts the output of a command into a skill. A `#` fragment after a path
// names lines (`#L<a>`, `#L<a>-<b>`) or a section (`#<heading-slug>`).
import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { frontmatter } from "micromark-extension-frontmatter";

/** An inclusion token: a path token has `path`, a command token `cmd`. */
export interface Token {
  /** The 1-based line of the token in its file. */
  line: number;
  /** The token as written, without trailing punctuation. */
  raw: string;
  path?: string;
  /** The text after `#`: `L<a>`, `L<a>-<b>` or a heading slug. */
  fragment?: string;
  cmd?: string;
}

const PATH_TOKEN = /(?<=^|\s)@((?:[^\s\\]|\\ )+)/g;
const COMMENT = /<!--[\s\S]*?-->/g;

/** Parses markdown text with a YAML frontmatter. */
export function parse(text: string): Root {
  return fromMarkdown(text, { extensions: [frontmatter()], mdastExtensions: [frontmatterFromMarkdown()] });
}

/** Calls `visit` on every node of `tree` in document order, with its parent and index. */
export function walk(tree: Root, visit: (node: Nodes, parent?: Nodes, index?: number) => void): void {
  const step = (node: Nodes, parent?: Nodes, index?: number) => {
    visit(node, parent, index);
    if ("children" in node)
      node.children.forEach((child, i) => {
        step(child as Nodes, node, i);
      });
  };
  step(tree);
}

/** Whether an `@` token's path has a form Claude Code accepts. */
function isPathForm(path: string): boolean {
  return (
    path.startsWith("./") ||
    path.startsWith("~/") ||
    (path.startsWith("/") && path !== "/") ||
    (!path.startsWith("@") && !/^[#%^&*()]/.test(path) && /^[A-Za-z0-9._-]/.test(path))
  );
}

/**
 * Returns the path tokens in the plain text `text`, which starts at file line
 * `line` and file offset `offset`, each with its file offset.
 */
function pathTokens(text: string, line: number, offset: number): (Token & { offset: number })[] {
  return [...text.matchAll(PATH_TOKEN)].flatMap((match) => {
    const body = match[1].replace(/[.,;:)]+$/, "");
    const hash = body.indexOf("#");
    const path = (hash < 0 ? body : body.slice(0, hash)).replace(/\\ /g, " ");
    if (!isPathForm(path)) return [];
    const fragment = hash < 0 ? undefined : body.slice(hash + 1) || undefined;
    const tokenLine = line + (text.slice(0, match.index).match(/\n/g)?.length ?? 0);
    return [{ line: tokenLine, raw: `@${body}`, path, fragment, offset: offset + match.index }];
  });
}

/**
 * Returns the inclusion tokens of a whole markdown file, in document order.
 * Path tokens follow the start of a line or whitespace, outside code, HTML
 * and the frontmatter. In HTML that starts with a comment, the comments are
 * skipped and the text around them is searched. A command token is a code span right after an unescaped `!`.
 *
 * @param text The whole text of a markdown file.
 *
 * @returns The tokens, with 1-based file lines.
 */
export function findTokens(text: string): Token[] {
  const found: (Token & { offset: number })[] = [];
  walk(parse(text), (node, parent, index) => {
    const start = node.position!.start;
    if (node.type === "text") found.push(...pathTokens(node.value, start.line, start.offset!));
    else if (node.type === "html" && node.value.trimStart().startsWith("<!--")) {
      const residue = node.value.replace(COMMENT, (comment) => comment.replace(/[^\n]/g, " "));
      found.push(...pathTokens(residue, start.line, start.offset!));
    } else if (node.type === "inlineCode") {
      const before = parent && "children" in parent ? parent.children[index! - 1] : undefined;
      const bang = start.offset! - 1;
      if (before?.type === "text" && text[bang] === "!" && text[bang - 1] !== "\\")
        found.push({ line: start.line, raw: text.slice(bang, node.position!.end.offset), cmd: node.value, offset: bang });
    }
  });
  return found.sort((a, b) => a.offset - b.offset).map(({ offset: _, ...token }) => token);
}
