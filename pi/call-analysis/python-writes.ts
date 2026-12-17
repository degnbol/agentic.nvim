// Static analysis of the files that a python source writes, from its tree.
//
// Write calls: `X.write_text(…)`, `X.write_bytes(…)`, `open(X, mode)`,
// `X.open(mode)`, and module opens such as `gzip.open(X, mode)`, where mode
// (positional or `mode=`) is a mode string that holds one of w, a, x or +. X
// resolves through string literals, `Path(…)`, and the one module-level
// assignment of a name.
import type { Node, Parser } from "web-tree-sitter";

/** How a write call changes its file. */
export type PythonWriteMode = "truncate" | "append" | "modify";

/** A file that a python source writes. */
export type PythonWrite = {
  /** The path as the source names it. Absent when it is not a literal. */
  path?: string;
  mode: PythonWriteMode;
};

/** Modules whose `open(path, mode)` opens a file as the builtin does. */
const MODULE_OPEN = new Set(["gzip", "bz2", "lzma", "io", "codecs"]);

/** Time a parse may take. */
const PARSE_TIMEOUT_MS = 1000;

/** Depth of name and `Path(…)` links that a target resolves through. */
const MAX_RESOLVE_DEPTH = 4;

/**
 * The mode of a write by an `open` mode string: `a` appends, `w` and `x`
 * truncate (`x` only creates a file), `r+` modifies.
 */
function openMode(mode: string): PythonWriteMode {
  if (mode.includes("a")) return "append";
  if (mode.includes("w") || mode.includes("x")) return "truncate";
  return "modify";
}

/** The text of a plain string literal, or undefined for another node, an f-string or a concatenation. */
function stringValue(node: Node | null | undefined): string | undefined {
  if (node?.type !== "string") return undefined;
  const parts = node.children.filter((c) => c.type !== "string_start" && c.type !== "string_end");
  if (parts.length === 0) return "";
  return parts.length === 1 && parts[0]!.type === "string_content" ? parts[0]!.text : undefined;
}

/** The positional and keyword arguments of a call. */
function callArgs(call: Node): { positional: Node[]; keyword: Map<string, Node> } {
  const positional: Node[] = [];
  const keyword = new Map<string, Node>();
  for (const arg of call.childForFieldName("arguments")?.namedChildren ?? []) {
    if (arg.type === "keyword_argument") {
      const name = arg.childForFieldName("name");
      const value = arg.childForFieldName("value");
      if (name && value) keyword.set(name.text, value);
    } else if (arg.type !== "comment") {
      positional.push(arg);
    }
  }
  return { positional, keyword };
}

/** The called name of a call, and the object of an attribute call (`x` of `x.open()`). */
function callee(call: Node): { name?: string; object?: Node } {
  const fn = call.childForFieldName("function");
  if (fn?.type === "identifier") return { name: fn.text };
  if (fn?.type === "attribute") return { name: fn.childForFieldName("attribute")?.text, object: fn.childForFieldName("object") ?? undefined };
  return {};
}

/**
 * Every binding of each name, and every call, of a source tree. A binding
 * holds its value only for a module-level `=`: a binding in a function, `+=`,
 * a loop or `as` target, or a parameter holds none.
 */
function scan(root: Node): { bindings: Map<string, (Node | undefined)[]>; calls: Node[] } {
  const bindings = new Map<string, (Node | undefined)[]>();
  const calls: Node[] = [];
  const bind = (name: Node | null | undefined, value?: Node | null) => {
    if (name?.type !== "identifier") return;
    const values = bindings.get(name.text) ?? [];
    values.push(value ?? undefined);
    bindings.set(name.text, values);
  };
  const stack: [Node, boolean][] = [[root, false]];
  while (stack.length) {
    const [node, inFunction] = stack.pop()!;
    const t = node.type;
    if (t === "assignment" || t === "augmented_assignment") {
      bind(node.childForFieldName("left"), t === "assignment" && !inFunction ? node.childForFieldName("right") : undefined);
    } else if (t === "for_statement") {
      bind(node.childForFieldName("left"));
    } else if (t === "as_pattern_target") {
      bind(node.namedChild(0));
    } else if (t === "function_definition" || t === "lambda") {
      for (const param of node.childForFieldName("parameters")?.namedChildren ?? []) {
        bind(param.type === "identifier" ? param : (param.childForFieldName("name") ?? param.namedChild(0)));
      }
    } else if (t === "call") {
      calls.push(node);
    }
    const inner = inFunction || t === "function_definition" || t === "lambda";
    for (const child of node.namedChildren) stack.push([child, inner]);
  }
  return { bindings, calls };
}

/**
 * The files that a python source writes, and whether it reads any file.
 *
 * @param parser A parser with the python language set.
 * @param code The python source.
 * @param dynamic The shell expands the source before python reads it: a
 *                target that holds `$` or a backtick is not the literal it
 *                looks like.
 *
 * @returns One target per write call, in source order, and whether the
 *          source reads a file. A source with a syntax error never runs: it
 *          gives no targets and `reads` false. So does a source whose parse
 *          times out.
 */
export function pythonWrites(parser: Parser, code: string, dynamic: boolean): { targets: PythonWrite[]; reads: boolean } {
  const start = Date.now();
  const tree = parser.parse(code, null, { progressCallback: () => Date.now() - start > PARSE_TIMEOUT_MS });
  if (!tree) return { targets: [], reads: false };
  try {
    if (tree.rootNode.hasError) return { targets: [], reads: false };
    const { bindings, calls } = scan(tree.rootNode);
    const resolve = (node: Node | null | undefined, depth: number): string | undefined => {
      if (!node || depth > MAX_RESOLVE_DEPTH) return undefined;
      if (node.type === "string") return stringValue(node);
      if (node.type === "call") {
        const { name } = callee(node);
        return name === "Path" || name === "PurePath" ? resolve(callArgs(node).positional[0], depth + 1) : undefined;
      }
      if (node.type === "identifier") {
        const values = bindings.get(node.text);
        return values?.length === 1 ? resolve(values[0], depth + 1) : undefined;
      }
      return undefined;
    };
    const targets: PythonWrite[] = [];
    let reads = false;
    // The scan visits calls in reverse source order.
    for (const call of calls.sort((a, b) => a.startIndex - b.startIndex)) {
      const { name, object } = callee(call);
      let target: Node | undefined;
      let mode: PythonWriteMode | undefined;
      if (name === "write_text" || name === "write_bytes") {
        target = object;
        mode = "truncate";
      } else if (name === "read_text" || name === "read_bytes") {
        reads = true;
      } else if (name === "open") {
        const { positional, keyword } = callArgs(call);
        const builtin = !object || MODULE_OPEN.has(object.text);
        target = builtin ? positional[0] : object;
        const modeNode = keyword.get("mode") ?? (builtin ? positional[1] : positional[0]);
        // A literal that is not a mode string makes it another `open`
        // (`Image.open("a.png")`, `webbrowser.open(url)`): no read, no write.
        const text = stringValue(modeNode);
        const isMode = text !== undefined && /^[rwaxbtU+]+$/.test(text);
        const writes = isMode && /[wax+]/.test(text);
        if (writes) mode = openMode(text);
        reads ||= !modeNode || (isMode && !writes);
      }
      if (mode === undefined) continue;
      let path = resolve(target, 0);
      if (path !== undefined && dynamic && /[$`]/.test(path)) path = undefined;
      // Python does not expand `~`: a `~/x` target is a relative path.
      if (path?.startsWith("~")) path = `./${path}`;
      targets.push(path === undefined ? { mode } : { path, mode });
    }
    return { targets, reads };
  } finally {
    tree.delete();
  }
}
