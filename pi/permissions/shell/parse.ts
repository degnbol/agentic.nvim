import { Language, type Node, Parser, type Tree } from "web-tree-sitter";
import { type Cause, cause, utf8Range } from "../cause.ts";
import { readsValue } from "./arithmetic.ts";

/** Time a parse may take. Grammar bugs can make a parse never finish. */
const PARSE_TIMEOUT_MS = 1000;

export type ParseResult = { ok: true; tree: Tree } | { ok: false; cause: Cause };

/** The init of the web-tree-sitter runtime, per WASM directory. */
const runtimes = new Map<string, Promise<void>>();
const parsers = new Map<string, Promise<Parser>>();

/**
 * Loads the parser of a grammar once per file. A failed load is not kept, so
 * a later call tries again.
 *
 * @param wasmDir The directory with `web-tree-sitter.wasm`.
 * @param grammar The grammar's WASM file, relative to `wasmDir`.
 *
 * @returns A parser for the grammar.
 */
function loadGrammar(wasmDir: string, grammar: string): Promise<Parser> {
  const key = `${wasmDir}/${grammar}`;
  let parser = parsers.get(key);
  if (!parser) {
    parser = (async () => {
      let runtime = runtimes.get(wasmDir);
      if (!runtime) {
        runtime = Parser.init({ locateFile: (name: string) => `${wasmDir}/${name}` });
        runtimes.set(wasmDir, runtime);
        runtime.catch(() => runtimes.delete(wasmDir));
      }
      await runtime;
      const loaded = new Parser();
      loaded.setLanguage(await Language.load(key));
      return loaded;
    })();
    parsers.set(key, parser);
    parser.catch(() => parsers.delete(key));
  }
  return parser;
}

/**
 * Loads the zsh parser once per directory.
 *
 * @param wasmDir The directory with `web-tree-sitter.wasm` and `zsh.wasm`.
 *
 * @returns A parser for zsh.
 */
export const loadZsh = (wasmDir: string) => loadGrammar(wasmDir, "zsh.wasm");

/**
 * Loads the python parser once per directory.
 *
 * @param wasmDir The directory with `web-tree-sitter.wasm` and `grammars/python.wasm`.
 *
 * @returns A parser for python.
 */
export const loadPython = (wasmDir: string) => loadGrammar(wasmDir, "grammars/python.wasm");

/**
 * Parses zsh source into a tree that matches what zsh runs. Refuses when the
 * tree may not match: a timeout, a parse error, syntax the grammar parses
 * differently from zsh (a hidden backtick substitution, a line continuation
 * inside a word, a redirect glued to a glob), or a word expansion that runs
 * code or assigns a parameter.
 *
 * @param parser A parser with the zsh language set.
 * @param src The source.
 * @param timeoutMs The time the parse may take.
 *
 * @returns The tree, which the caller must delete, or the cause of the refusal.
 */
export function parse(parser: Parser, src: string, timeoutMs = PARSE_TIMEOUT_MS): ParseResult {
  const start = Date.now();
  const tree = parser.parse(src, null, { progressCallback: () => Date.now() - start > timeoutMs });
  if (!tree) return { ok: false, cause: misparseCause("unparsed", src, 0, src.length, "the parse timed out") };
  const refusal = misparse(tree.rootNode, src);
  if (refusal) {
    tree.delete();
    return { ok: false, cause: refusal };
  }
  return { ok: true, tree };
}

function misparseCause(code: "unparsed" | "redirect", src: string, start: number, end: number, detail?: string): Cause {
  return cause(code, { range: utf8Range(src, start, end), ...(detail ? { detail } : {}) });
}

/** Every node of the tree under `root`, `root` included, in document order. A cursor walk, so deep nesting cannot overflow the stack. */
function descendants(root: Node): Node[] {
  const nodes: Node[] = [];
  const cursor = root.walk();
  for (;;) {
    nodes.push(cursor.currentNode);
    if (cursor.gotoFirstChild()) continue;
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) {
        cursor.delete();
        return nodes;
      }
    }
  }
}

/** The cause of a reason that the tree may not match what zsh runs, or undefined. */
function misparse(root: Node, src: string): Cause | undefined {
  const nodes = descendants(root);
  if (root.hasError) {
    const bad = nodes.find((n) => n.isError || n.isMissing) ?? root;
    return misparseCause("unparsed", src, bad.startIndex, bad.endIndex);
  }
  const glued = nodes.find(isGluedRedirect);
  if (glued) return misparseCause("redirect", src, glued.startIndex, glued.endIndex, "a redirect glued to a glob or brace");
  if (/[`\\]/.test(src)) {
    const literal = literalSpans(nodes);
    const hidden = hiddenBacktick(nodes, src, literal);
    if (hidden !== undefined) {
      return misparseCause("unparsed", src, hidden, hidden + 1, "a backtick substitution the parse does not show");
    }
    const continuation = continuationInWord(nodes, src, literal);
    if (continuation !== undefined) {
      return misparseCause("unparsed", src, continuation, continuation + 2, "a line continuation inside a word");
    }
  }
  const effect = nodes.find((n) => hasSideEffect(n, src));
  if (effect) return misparseCause("unparsed", src, effect.startIndex, effect.endIndex, "an expansion that runs code or assigns a parameter");
  return undefined;
}

/**
 * Whether `node` is a glob or brace word with an unquoted, unescaped `>` or
 * `<` in it. The grammar reads a redirect glued to a glob or brace (`ls >x*`,
 * `echo *>f`, `echo a>{b,c}`) as part of the word, wherever the word is. The
 * numeric glob `<1-5>` is the one such character a glob can hold.
 */
function isGluedRedirect(node: Node): boolean {
  if (node.type !== "glob_pattern" && node.type !== "brace_expression") return false;
  const text = node.text.replace(/<\d*-\d*>/g, "");
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = undefined;
      else if (c === "\\" && quote === '"') i++;
    } else if (c === "\\") i++;
    else if (c === "'" || c === '"') quote = c;
    else if (c === ">" || c === "<") return true;
  }
  return false;
}

/** A range [start, end) in UTF-16 string indices. */
type Span = readonly [number, number];

/**
 * Makes a membership test for the union of `spans`, sorted by start. The test
 * keeps state: give it indices in ascending order only.
 */
function ascendingCover(spans: Span[]): (i: number) => boolean {
  const merged: [number, number][] = [];
  for (const [s, e] of spans) {
    const last = merged.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  let k = 0;
  return (i) => {
    while (k < merged.length && merged[k]![1] <= i) k++;
    return k < merged.length && i >= merged[k]![0];
  };
}

/** Whether the character at index `i` follows an odd run of backslashes. */
function isEscaped(src: string, i: number): boolean {
  let n = 0;
  while (i - n > 0 && src[i - n - 1] === "\\") n++;
  return n % 2 === 1;
}

/** Whether a `heredoc_body` has a quoted delimiter (`<<'EOF'`, `<<"EOF"`, `<<\EOF`), which makes the body literal. */
function heredocIsLiteral(body: Node): boolean {
  const start = body.parent?.children.find((c) => c.type === "heredoc_start");
  return start !== undefined && /['"\\]/.test(start.text);
}

/**
 * Spans where zsh neither runs a backtick substitution nor joins a
 * backslash-newline: single-quoted and `$'…'` strings, comments, and
 * quoted-delimiter heredoc bodies.
 */
function literalSpans(nodes: Node[]): Span[] {
  return nodes
    .filter(
      (n) =>
        n.type === "raw_string" ||
        n.type === "ansi_c_string" ||
        n.type === "comment" ||
        (n.type === "heredoc_body" && heredocIsLiteral(n)),
    )
    .map((n) => [n.startIndex, n.endIndex] as const);
}

/**
 * The index of a backtick that is neither a `command_substitution` delimiter
 * nor literal text, so a substitution that zsh runs and the tree does not show.
 * Any backtick inside a backtick body counts, even in quotes or a comment: zsh
 * ends the body at the first unescaped one, and the grammar gives no node for
 * an escaped (nested) one.
 */
function hiddenBacktick(nodes: Node[], src: string, literal: Span[]): number | undefined {
  if (!src.includes("`")) return undefined;
  const delimiters = new Set<number>();
  const bodies: Span[] = [];
  for (const n of nodes) {
    if (n.type === "command_substitution" && src[n.startIndex] === "`") {
      delimiters.add(n.startIndex);
      delimiters.add(n.endIndex - 1);
      bodies.push([n.startIndex + 1, n.endIndex - 1]);
    }
  }
  const inBody = ascendingCover(bodies);
  const inLiteral = ascendingCover(literal);
  for (let i = src.indexOf("`"); i >= 0; i = src.indexOf("`", i + 1)) {
    if (inBody(i)) return i;
    if (!delimiters.has(i) && !inLiteral(i) && !isEscaped(src, i)) return i;
  }
  return undefined;
}

/**
 * The index of an unescaped, unquoted backslash-newline that directly follows
 * a word character (anything but a blank or `|`, `&`, `;`). zsh removes the
 * pair before it splits words, so `a\<newline>b` is the word `ab`. The grammar
 * ends the command at the newline.
 */
function continuationInWord(nodes: Node[], src: string, literal: Span[]): number | undefined {
  if (!src.includes("\\\n")) return undefined;
  const inLiteral = ascendingCover(literal);
  const inQuoted = ascendingCover(
    nodes.filter((n) => n.type === "string_content" || n.type === "heredoc_body").map((n) => [n.startIndex, n.endIndex] as const),
  );
  for (let i = src.indexOf("\\\n"); i >= 0; i = src.indexOf("\\\n", i + 1)) {
    if (i > 0 && (!/[\s|&;]/.test(src[i - 1]!) || isEscaped(src, i - 1)) && !isEscaped(src, i) && !inLiteral(i) && !inQuoted(i)) return i;
  }
  return undefined;
}

/** Whether a subscript of `node`, the text between its anonymous `[` and `]` children, reads a value. */
function subscriptReadsValue(node: Node, src: string): boolean {
  let open: number | undefined;
  for (const child of node.children) {
    if (child.type === "[" && !child.isNamed) open = child.endIndex;
    else if (child.type === "]" && !child.isNamed && open !== undefined) {
      if (readsValue(src.slice(open, child.startIndex))) return true;
      open = undefined;
    }
  }
  return false;
}

/** `[[ … ]]` operators whose operands zsh evaluates as arithmetic. */
const ARITHMETIC_TEST_OPERATORS = new Set(["-eq", "-ne", "-lt", "-le", "-gt", "-ge"]);

/** Whether `node` is a `[[ … ]]` arithmetic comparison with an operand that reads a value. `[ … ]` compares without arithmetic. */
function comparisonReadsValue(node: Node): boolean {
  let test = node.parent;
  while (test && test.type !== "test_command") test = test.parent;
  if (test?.child(0)?.type !== "[[") return false;
  let arithmetic = false;
  let reads = false;
  for (const child of node.children) {
    if (child.type === "test_operator") arithmetic = ARITHMETIC_TEST_OPERATORS.has(child.text);
    else if (child.isNamed && readsValue(child.text)) reads = true;
  }
  return arithmetic && reads;
}

/**
 * Per node type, the test for syntax that makes zsh run code, or assign a
 * parameter, while it expands a word (zshexpn(1) § Parameter Expansion,
 * § Parameter Expansion Flags, § Glob Qualifiers). Flag and qualifier patterns
 * match the whole text, arguments included, so a delimiter character can only
 * add a false positive, never hide a flag.
 */
const SIDE_EFFECT_SYNTAX: Record<string, (node: Node) => boolean> = {
  // `e` re-expands the value, `P` reads it as a parameter name (whose subscript
  // runs substitutions), `#`/`l`/`r`/`I` evaluate arithmetic, and `%`
  // prompt-expands, which runs substitutions under PROMPT_SUBST.
  expansion_flags: (n) => /[ePlrI#%]/.test(n.text),
  // `+cmd`, `e…` and `oe…` run code, `[…]` evaluates arithmetic, and zsh
  // substitutes a `$` or backtick in an argument (`P:…:`, `:s/…/…/`).
  zsh_glob_qualifier: (n) => /[e[$`]|\+[A-Za-z_]/.test(n.text),
  // `~` (GLOB_SUBST) applies glob qualifiers in the value, code-running ones included.
  expansion_style: (n) => n.text.includes("~"),
  arithmetic_expansion: (n) => readsValue(n.text.slice(1)),
  expansion_substring: (n) =>
    ["offset", "length"].some((field) => {
      const part = n.childForFieldName(field);
      return part !== null && readsValue(part.text);
    }),
  // An element's `[key]=` index, which the grammar parses as a glob.
  array: (n) =>
    n.children.some((c) => {
      const key = /^\[(.*?)\]=/.exec(c.text)?.[1];
      return key !== undefined && readsValue(key);
    }),
  binary_expression: comparisonReadsValue,
  // `[[ -v name[sub] ]]` evaluates the subscript as arithmetic, `[[ -t fd ]]` the operand.
  unary_expression: (n) => {
    const operands = n.namedChildren.filter((c) => c.type !== "test_operator");
    if (n.child(0)?.text === "-t") return operands.some((c) => readsValue(c.text));
    return n.child(0)?.text === "-v" && operands.some((c) => readsValue(/\[(.*)\]/s.exec(c.text)?.[1] ?? ""));
  },
  // `=`, `:=` and `::=` assign the parameter, and the name may be one that
  // changes execution (`${path::=…}`).
  expansion_default: (n) => n.children.some((c) => c.type === "=" || c.type === ":=" || c.type === "::="),
};

/** Whether expanding `node` can run code or assign a parameter: its `SIDE_EFFECT_SYNTAX` test is true, or it has a subscript that reads a value. */
function hasSideEffect(node: Node, src: string): boolean {
  const t = node.type;
  if (SIDE_EFFECT_SYNTAX[t]?.(node)) return true;
  return (t === "subscript" || t === "variable_ref" || t.startsWith("expansion")) && subscriptReadsValue(node, src);
}
