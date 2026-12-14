import { homedir } from "node:os";
import type { Node } from "web-tree-sitter";

/**
 * How a word's value is known: `static`, the text is what the shell delivers;
 * `single`, unknown until it runs, but always one word that does not start
 * with `-`; `dynamic`, unknown, and it may expand to any number of words,
 * options included.
 */
export type Knowledge = "static" | "single" | "dynamic";

/** A word as the shell gives it to the command. */
export type Word = {
  /** The delivered text when static, else the source text. Static arithmetic keeps its source text. */
  text: string;
  knowledge: Knowledge;
};

/** A simple command: its name without a leading system bin directory (`/usr/bin/git` is `git`), and its argument words. */
export type Leaf = { name: string; words: readonly Word[] };

/** Known variables: each name with its value, a literal that `isSafeLiteral` accepts. */
export type Env = ReadonlyMap<string, string>;

/**
 * Whether replacing an unquoted `$name` with `text` gives exactly one word equal
 * to `text`: no IFS whitespace, no glob, brace or tilde character, no
 * character that starts an expansion or a quote. Paths, options and `option=value` words qualify.
 *
 * @param text A delivered word.
 *
 * @returns True when the text is safe to substitute for a variable.
 */
export function isSafeLiteral(text: string): boolean {
  return /^[\w\-./=:+@,]+$/.test(text);
}

/**
 * The word that a word node gives to the command.
 *
 * @param node A word node: an argument, a command name's child, a redirect target.
 * @param env The known variables.
 * @param arithmeticStatic Treat an arithmetic expansion as static. The value is
 *                         an integer. The word keeps the source text, not the value.
 *
 * @returns The word, or undefined when the word is static but its text cannot be
 *          read (an unknown ANSI-C escape, a NUL) or the node is not a word.
 */
export function deliver(node: Node, env: Env, arithmeticStatic = false): Word | undefined {
  const known = knownValue(node, env);
  if (known !== undefined) return { text: known, knowledge: "static" };
  const lead = leadingWord(node);
  // zsh expands `~name`, `~+`, `~1` and `=cmd` (EQUALS) at the start of an
  // unquoted word, to values the check does not know.
  if (lead !== undefined && (/^~(?![/]|$)/.test(lead) || /^=./.test(lead))) return { text: node.text, knowledge: "dynamic" };
  const t = node.type;
  if (t === "concatenation") {
    const joined = resolvedConcatenation(node, env);
    if (joined !== undefined) return { text: joined, knowledge: "static" };
  }
  if (t === "arithmetic_expansion" || t === "string" || t === "concatenation" || DYNAMIC_TYPES.has(t)) {
    if (isDynamic(node, arithmeticStatic)) {
      return { text: node.text, knowledge: t === "string" && isSingleWord(node) ? "single" : "dynamic" };
    }
    // Static arithmetic has no literal text: the word keeps its source text.
    if (node.descendantsOfType("arithmetic_expansion").length > 0) return { text: node.text, knowledge: "static" };
  }
  const text = literalText(node);
  return text === undefined ? undefined : { text, knowledge: "static" };
}

/**
 * The text of a word with its quotes removed and its expansions kept as
 * written: `"open('$f')"` gives `open('$f')`.
 *
 * @param node A word node.
 *
 * @returns The text. A part that is neither a literal, a quoted string nor a
 *          concatenation of them keeps its source text.
 */
export function unquotedText(node: Node): string {
  switch (node.type) {
    case "word":
      return unescapeUnquoted(node.text);
    case "raw_string":
      return node.text.slice(1, -1);
    case "ansi_c_string":
      return ansiCText(node.text) ?? node.text;
    case "string":
      return node.text.startsWith('"') && node.text.endsWith('"') ? unescapeDoubleQuoted(node.text.slice(1, -1)) : node.text;
    case "concatenation": {
      let text = "";
      let at = node.startIndex;
      for (const part of node.namedChildren) {
        text += node.text.slice(at - node.startIndex, part.startIndex - node.startIndex) + unquotedText(part);
        at = part.endIndex;
      }
      return text + node.text.slice(at - node.startIndex);
    }
    default:
      return node.text;
  }
}

/** Node types whose value is only known at runtime. */
const DYNAMIC_TYPES = new Set([
  "glob_pattern",
  "brace_expression",
  "variable_ref",
  "simple_expansion",
  "expansion",
  "command_substitution",
  "process_substitution",
]);

/**
 * Whether a word's value is only known at runtime: an expansion, a
 * substitution, a glob, or a string or concatenation that holds one.
 */
function isDynamic(node: Node, arithmeticStatic: boolean): boolean {
  const t = node.type;
  if (t === "arithmetic_expansion") return !arithmeticStatic;
  if (DYNAMIC_TYPES.has(t)) return true;
  if (t === "string") {
    // Only `string_content`, and arithmetic where it is static, are static
    // children, so a child type a later grammar adds is dynamic.
    return node.namedChildren.some((c) => !(c.type === "string_content" || (c.type === "arithmetic_expansion" && arithmeticStatic)));
  }
  if (t === "concatenation") return node.namedChildren.some((c) => isDynamic(c, arithmeticStatic));
  return false;
}

/**
 * The delivered text of a static word, or undefined when a part is not a
 * static literal or its text cannot be read. `leading`: the node starts the
 * word, where zsh expands a `~`.
 */
function literalText(node: Node, leading = true): string | undefined {
  switch (node.type) {
    case "word":
      // An unquoted leading `~` or `~/` is the home directory. `deliver` makes the other `~` forms dynamic.
      return leading && /^~(\/|$)/.test(node.text) ? homedir() + unescapeUnquoted(node.text.slice(1)) : unescapeUnquoted(node.text);
    case "number":
      return node.text;
    case "raw_string":
      return node.text.slice(1, -1);
    case "ansi_c_string":
      return ansiCText(node.text);
    case "string":
      return isStaticString(node) ? staticStringText(node) : undefined;
    case "concatenation": {
      let text = "";
      for (const [i, part] of node.namedChildren.entries()) {
        const partText = literalText(part, i === 0);
        if (partText === undefined) return undefined;
        text += partText;
      }
      return text;
    }
    default:
      return undefined;
  }
}

/** The source text of the unquoted word that starts `node`, or undefined when `node` starts otherwise. */
function leadingWord(node: Node): string | undefined {
  const first = node.type === "concatenation" ? node.namedChild(0) : node;
  return first?.type === "word" && first.startIndex === node.startIndex ? first.text : undefined;
}

/** The name behind a bare `$name`, `${name}`, or its quoted form `"$name"`, or undefined for any other form. */
function plainVariableName(node: Node): string | undefined {
  const t = node.type;
  if (t === "variable_ref" || t === "expansion" || t === "simple_expansion") {
    const only = node.namedChildCount === 1 ? node.namedChild(0) : null;
    return only?.type === "simple_variable_name" ? only.text : undefined;
  }
  if (t === "string" && node.namedChildCount === 1) return plainVariableName(node.namedChild(0)!);
  return undefined;
}

/** The value of a plain variable reference that `env` knows, or undefined. */
function knownValue(node: Node, env: Env): string | undefined {
  const name = plainVariableName(node);
  return name === undefined ? undefined : env.get(name);
}

/**
 * The text of an unquoted concatenation (`$base/x`) when each part is a static
 * literal or a known variable and passes `isSafeLiteral`. Else undefined.
 */
function resolvedConcatenation(node: Node, env: Env): string | undefined {
  let text = "";
  for (const [i, part] of node.namedChildren.entries()) {
    const partText = literalText(part, i === 0) ?? knownValue(part, env);
    if (partText === undefined || !isSafeLiteral(partText)) return undefined;
    text += partText;
  }
  return text;
}

/**
 * Whether a double-quoted string always delivers one word that is not an option:
 * its expansions are all plain variable references, which do not split inside
 * quotes, and its delivered text before the first expansion is non-empty and does not
 * start with `-`.
 */
function isSingleWord(node: Node): boolean {
  if (!node.text.startsWith('"')) return false;
  const first = node.namedChildren.find((c) => c.type !== "string_content");
  if (!first) return false;
  if (!node.namedChildren.every((c) => c.type === "string_content" || plainVariableName(c) !== undefined)) return false;
  const prefix = unescapeDoubleQuoted(node.text.slice(1, first.startIndex - node.startIndex));
  return prefix !== "" && !prefix.startsWith("-");
}

/** Quote removal for an unquoted word: `\<newline>` is removed, every other `\x` becomes `x`. */
function unescapeUnquoted(text: string): string {
  return text.replace(/\\([\s\S])/g, (_, c: string) => (c === "\n" ? "" : c));
}

/**
 * Quote removal inside double quotes: `\<newline>` is removed, `\$ \` \" \\` become
 * the escaped character, any other backslash stays.
 */
function unescapeDoubleQuoted(text: string): string {
  return text.replace(/\\([\s\S])/g, (_, c: string) => (c === "\n" ? "" : /[$`"\\]/.test(c) ? c : `\\${c}`));
}

/** Whether every named child of a `string` is `string_content`. */
function isStaticString(node: Node): boolean {
  return node.namedChildren.every((c) => c.type === "string_content");
}

/**
 * The delivered text of a double-quoted string with no expansions, read from
 * the source between the quotes: the grammar puts no child over some
 * delivered bytes (`"a$"`, `"$"`). Undefined when the string is not
 * `"`-delimited or a byte outside the children is neither `$` nor whitespace,
 * an unknown grammar gap.
 */
function staticStringText(node: Node): string | undefined {
  const text = node.text;
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return undefined;
  let gapStart = 1;
  for (const child of node.namedChildren) {
    const start = child.startIndex - node.startIndex;
    if (!/^[$\s]*$/.test(text.slice(gapStart, start))) return undefined;
    gapStart = child.endIndex - node.startIndex;
  }
  if (!/^[$\s]*$/.test(text.slice(gapStart, -1))) return undefined;
  return unescapeDoubleQuoted(text.slice(1, -1));
}

/** Single-character escapes of a `$'…'` string (zshmisc(1) § QUOTING). */
const ANSI_C_ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?",
};

/**
 * Quote removal for a `$'…'` string: the single-character escapes, `\NNN`
 * octal and `\xHH` hex. Undefined for any other escape (`\u`, `\c`), or when
 * the word holds a NUL (zsh ends an external command's argument there, but
 * not a builtin's).
 */
function ansiCText(text: string): string | undefined {
  const body = text.slice(2, -1);
  let out = "";
  for (let i = 0; i < body.length; ) {
    if (body[i] !== "\\") {
      out += body[i++];
      continue;
    }
    const rest = body.slice(i + 1);
    const single = ANSI_C_ESCAPES[rest[0] ?? ""];
    const octal = /^[0-7]{1,3}/.exec(rest)?.[0];
    const hex = /^x([0-9A-Fa-f]{1,2})/.exec(rest)?.[1];
    if (single !== undefined) {
      out += single;
      i += 2;
    } else if (octal !== undefined) {
      out += String.fromCharCode(Number.parseInt(octal, 8) % 256);
      i += 1 + octal.length;
    } else if (hex !== undefined) {
      out += String.fromCharCode(Number.parseInt(hex, 16));
      i += 2 + hex.length;
    } else {
      return undefined;
    }
  }
  return out.includes("\0") ? undefined : out;
}
