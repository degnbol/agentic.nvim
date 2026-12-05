// The definitions in a source file, found with the upstream tree-sitter tags
// query of its grammar and the local queries in `queries/`.
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Language, type Node, Parser, Query } from "web-tree-sitter";

export interface Definition {
  /** The name as written at the definition: `bar`. */
  name: string;
  /** The name with its table, class or object prefix: `M.bar`, `M:baz`, `C.m`. */
  qualified: string;
  /** The kind of the tags query capture: `function`, `method`, `class`, `interface`, `module`, `constant`, `variable`, `field`, `type` or `enum`. */
  kind: string;
  /** The line where the definition starts, from 1. */
  line: number;
  /** The first line of the definition, trimmed. */
  signature: string;
}

/** A tree-sitter grammar, as paths relative to this module. */
interface Grammar {
  /** The WebAssembly build of the grammar. */
  wasm: string;
  /**
   * The tags queries, joined in this order to form the query. For a node
   * that two patterns capture, the first pattern in the joined query wins.
   */
  tags: string[];
}

// `make pi-build` copies the grammar builds and their upstream tags queries to pi/dist/grammars/.
// These paths resolve from the source in pi/plans/ and from the bundle in pi/dist/ alike;
// `../plans/queries/` is `./queries/` from the source.
const DIST = "../dist/grammars/";
const QUERIES = "../plans/queries/";
// The upstream queries first, so that their kinds win; the local queries add definitions they do not have.
const JS_TAGS = [`${DIST}javascript.tags.scm`, `${QUERIES}javascript.scm`];
// The TypeScript tags query covers only signatures, abstract classes, modules and interfaces; the JavaScript one adds functions, classes and methods.
const TS_TAGS = [...JS_TAGS, `${DIST}typescript.tags.scm`, `${QUERIES}typescript.scm`];
const JS: Grammar = { wasm: `${DIST}javascript.wasm`, tags: JS_TAGS };
const GRAMMARS: Record<string, Grammar> = {
  ".lua": { wasm: `${DIST}lua.wasm`, tags: [`${DIST}lua.tags.scm`, `${QUERIES}lua.scm`] },
  ".py": { wasm: `${DIST}python.wasm`, tags: [`${DIST}python.tags.scm`, `${QUERIES}python.scm`] },
  ".ts": { wasm: `${DIST}typescript.wasm`, tags: TS_TAGS },
  ".tsx": { wasm: `${DIST}tsx.wasm`, tags: TS_TAGS },
  ".js": JS,
  ".mjs": JS,
};

/** The parent node types whose text is a qualified name when the captured name is their last part. */
const MEMBER = new Set(["dot_index_expression", "method_index_expression", "member_expression"]);

let initialised: Promise<void> | undefined;
const loaded = new Map<Grammar, Promise<{ parser: Parser; query: Query }>>();

const resolveFile = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Returns the parser and the tags query of a grammar, loaded once per process. */
function load(grammar: Grammar): Promise<{ parser: Parser; query: Query }> {
  if (!loaded.has(grammar))
    loaded.set(
      grammar,
      (async () => {
        // The runtime is `web-tree-sitter.wasm` in pi/dist/.
        initialised ??= Parser.init({ locateFile: (name: string) => resolveFile(`../dist/${name}`) });
        await initialised;
        const language = await Language.load(resolveFile(grammar.wasm));
        const source = await Promise.all(grammar.tags.map((tags) => readFile(resolveFile(tags), "utf8")));
        const parser = new Parser();
        parser.setLanguage(language);
        return { parser, query: new Query(language, source.join("\n")) };
      })(),
    );
  return loaded.get(grammar)!;
}

/** A definition match of the tags query. */
interface Match {
  /** The node of the `@definition.*` capture. */
  node: Node;
  /** The node of the `@name` capture. */
  name: Node;
  /** The capture name after `definition.`: `function`, `class`, etc. */
  kind: string;
  /** The index of the pattern in the query. */
  pattern: number;
}

/** The definition kinds whose names prefix the names of the definitions inside them. A function is not one: its locals have no name outside it. */
const SCOPES = new Set(["class", "interface", "module"]);

/**
 * Returns the qualified name of a definition: the text of the member
 * expression that its name ends, without white space, or else its name;
 * after the qualified name of the closest enclosing class, interface or
 * module definition and a `.`.
 *
 * Args:
 *     match: The definition.
 *     byNode: The definitions of the file by the id of their definition node.
 */
function qualify(match: Match, byNode: Map<number, Match>): string {
  const parent = match.name.parent;
  const own = parent && MEMBER.has(parent.type) ? parent.text.replace(/\s+/g, "") : match.name.text;
  let outer = match.node.parent;
  while (outer && !SCOPES.has(byNode.get(outer.id)?.kind ?? "")) outer = outer.parent;
  return outer ? `${qualify(byNode.get(outer.id)!, byNode)}.${own}` : own;
}

/**
 * Returns the definitions in a source file, by the tags query of the grammar
 * of its extension: `.lua`, `.py`, `.ts`, `.tsx`, `.js` or `.mjs`.
 *
 * Args:
 *     path: The file.
 *
 * Returns:
 *     The definitions in source order; undefined for an unsupported
 *     extension.
 */
export async function definitions(path: string): Promise<Definition[] | undefined> {
  const grammar = GRAMMARS[extname(path)];
  if (grammar === undefined) return undefined;
  const { parser, query } = await load(grammar);
  const tree = parser.parse(await readFile(path, "utf8"))!;
  try {
    // A node that more than one pattern captures takes the first pattern of the query.
    const byNode = new Map<number, Match>();
    for (const { captures, patternIndex } of query.matches(tree.rootNode)) {
      const definition = captures.find((c) => c.name.startsWith("definition."));
      const name = captures.find((c) => c.name === "name");
      if (definition === undefined || name === undefined) continue;
      const known = byNode.get(definition.node.id);
      if (known === undefined || patternIndex < known.pattern)
        byNode.set(definition.node.id, { node: definition.node, name: name.node, kind: definition.name.slice("definition.".length), pattern: patternIndex });
    }
    const matches = [...byNode.values()].sort((a, b) => a.node.startIndex - b.node.startIndex);
    return matches.map((match) => ({
      name: match.name.text,
      qualified: qualify(match, byNode),
      kind: match.kind,
      line: match.node.startPosition.row + 1,
      signature: match.node.text.split("\n")[0].trim(),
    }));
  } finally {
    tree.delete();
  }
}

/** Returns {@link definitions} of each file, by path. */
export async function definitionsByPath(paths: string[]): Promise<Map<string, Definition[] | undefined>> {
  return new Map(await Promise.all(paths.map(async (path) => [path, await definitions(path)] as const)));
}
