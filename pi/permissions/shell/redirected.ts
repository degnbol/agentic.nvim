import type { Node } from "web-tree-sitter";

/** A `redirected_statement` as zsh reads it. */
export type RedirectedParts = {
  /** The statement's body; undefined for a bare redirect (`> f`). */
  body: Node | undefined;
  /** The redirects applied to the body, in source order, with the file and herestring redirects on a heredoc's line after that heredoc. */
  redirects: Node[];
  /** Words of the body's last command that the grammar parses as children of a redirect: a file redirect's destinations after the first, and a heredoc's `argument` children. */
  words: Node[];
  /** The statements the line continues into after a heredoc, in order: the elements of the `&&`/`||` chain or the pipeline. */
  rest: Node[];
  /** The operator that joins the body and every `rest` element; undefined when `rest` is empty. */
  restOp: "&&" | "||" | "|" | undefined;
};

/** Node types that cannot be a pipeline element: in zsh, `&&`, `||` and `!` have lower precedence than `|`. */
const LOOSER_THAN_PIPE = new Set(["list", "negated_command"]);

/**
 * The elements of a chain of statements joined by one operator. The grammar
 * nests a chain as `list`s in a `list`, or `pipeline`s in a `pipeline`.
 *
 * Args:
 *     node: A `list` or `pipeline`.
 *     op: The operator that every link must be.
 *
 * Returns:
 *     The elements, or undefined when a link is another operator, a pipeline
 *     element is a `list`, or the chain holds a comment.
 */
function chainElements(node: Node, op: string): Node[] | undefined {
  const elements: Node[] = [];
  for (const child of node.children) {
    if (!child.isNamed) {
      if (child.type !== op) return undefined;
    } else if (child.type === node.type) {
      const inner = chainElements(child, op);
      if (!inner) return undefined;
      elements.push(...inner);
    } else if (child.type === "comment" || (op === "|" && child.type === "list")) {
      return undefined;
    } else {
      elements.push(child);
    }
  }
  return elements;
}

/** The destinations of a file redirect. */
export function destinations(redirect: Node): Node[] {
  return redirect.childrenForFieldName("destination");
}

/**
 * Splits a `redirected_statement` as zsh reads it. tree-sitter-zsh parses the
 * rest of a heredoc's line as children of the `heredoc_redirect`: words
 * (`sort <<EOF -o f`), redirects (`cat <<EOF > f`), and the chain or pipeline
 * that the line continues into (`cat <<EOF && a`, `cat <<EOF | a`), nested to
 * the right. zsh groups that line from the left, as if the heredoc were not
 * there.
 *
 * Args:
 *     node: A `redirected_statement`.
 *
 * Returns:
 *     The parts, or undefined when the tree may group the line differently
 *     from zsh: mixed operators, `|&`, a pipeline after a `list` or `!` body, a
 *     chain past the heredoc's line, or an unknown child.
 */
export function redirectedParts(node: Node): RedirectedParts | undefined {
  const parts: RedirectedParts = { body: node.childForFieldName("body") ?? undefined, redirects: [], words: [], rest: [], restOp: undefined };
  const addFileRedirect = (fr: Node) => {
    parts.redirects.push(fr);
    parts.words.push(...destinations(fr).slice(1));
  };
  const addHeredocLine = (hr: Node): boolean => {
    let op: string | undefined;
    for (const [i, child] of hr.children.entries()) {
      const field = hr.fieldNameForChild(i);
      const t = child.type;
      if (field === "operator") {
        op = t;
      } else if (!child.isNamed || field === "descriptor" || t === "heredoc_start" || t === "heredoc_body" || t === "heredoc_end") {
        // The heredoc itself.
      } else if (field === "argument") {
        parts.words.push(child);
      } else if (t === "file_redirect") {
        addFileRedirect(child);
      } else if (t === "herestring_redirect") {
        parts.redirects.push(child);
      } else if (field === "right" || t === "pipeline") {
        // zsh reads the lines after the heredoc's line as the heredoc body.
        // The grammar reads them as more of the chain.
        if (child.endPosition.row !== hr.startPosition.row || parts.rest.length > 0 || (field === "right" && op === undefined)) return false;
        // `&& a | b` is a `right: pipeline`, one element of the chain.
        const restOp = field === "right" ? (op as "&&" | "||") : "|";
        if (restOp !== "&&" && restOp !== "||" && restOp !== "|") return false;
        const chainType = field === "right" ? "list" : "pipeline";
        const chain = t === chainType ? chainElements(child, restOp) : [child];
        if (!chain || (restOp === "|" && parts.body && LOOSER_THAN_PIPE.has(parts.body.type))) return false;
        parts.restOp = restOp;
        parts.rest = chain;
      } else {
        return false;
      }
    }
    return true;
  };
  for (const r of node.childrenForFieldName("redirect")) {
    if (r.type === "file_redirect") addFileRedirect(r);
    else parts.redirects.push(r);
    if (r.type === "heredoc_redirect" && !addHeredocLine(r)) return undefined;
  }
  return parts;
}

/**
 * The body text of a `heredoc_redirect` up to its delimiter, and whether the
 * body has an expansion.
 *
 * Args:
 *     hr: A `heredoc_redirect`.
 *     src: The source that the tree was parsed from.
 *
 * Returns:
 *     The body as written, and whether it has an expansion. Empty text and
 *     false when the heredoc has no body or delimiter.
 */
export function heredocText(hr: Node, src: string): { text: string; dynamic: boolean } {
  const body = hr.children.find((c) => c.type === "heredoc_body");
  const end = hr.children.find((c) => c.type === "heredoc_end");
  if (!body || !end) return { text: "", dynamic: false };
  // Slice to the delimiter: `heredoc_body` leaves out the last newline when the body ends in an expansion.
  return { text: src.slice(body.startIndex, end.startIndex), dynamic: body.namedChildCount > 0 };
}
