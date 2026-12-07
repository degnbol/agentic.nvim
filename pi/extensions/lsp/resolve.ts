// Resolves text matches of a name to the symbols they refer to: definition
// replies, symbols grouped by shared definitions, and checks of a qualifier
// such as `Foo` in `Foo:bar`.
import { basename, matchesGlob } from "node:path";
import type { DocumentSymbol, Location, LocationLink, Position, SymbolInformation, SymbolKind } from "vscode-languageserver-protocol/node";
import type { TextMatch } from "./matches.ts";

/**
 * Splits a symbol into its qualifier and name: at the last `::`, else at the
 * last `.` or `:`.
 *
 * @param symbol Such as `Foo:bar`, `a.b.c`, `Foo::bar` or `bar`.
 *
 * @returns The text before the separator (undefined where there is none or it
 *          is empty), and the text after it.
 *
 * @throws {Error} For an empty name: an empty symbol or a trailing separator.
 */
export function splitSymbol(symbol: string): { qualifier: string | undefined; name: string } {
  const colons = symbol.lastIndexOf("::");
  const [end, separatorLength] = colons >= 0 ? [colons, 2] : [Math.max(symbol.lastIndexOf("."), symbol.lastIndexOf(":")), 1];
  const name = symbol.slice(end + separatorLength);
  if (name === "") throw new Error(`The symbol "${symbol}" has no name after its qualifier.`);
  return { qualifier: end > 0 ? symbol.slice(0, end) : undefined, name };
}

/**
 * Normalizes a definition reply to locations. A `LocationLink` becomes its
 * `targetUri` with its `targetSelectionRange`, the range of the name.
 *
 * @param reply The reply of `textDocument/definition` or `textDocument/implementation`.
 *
 * @returns The locations, in the order of the reply.
 */
export function definitionLocations(reply: Location | Location[] | LocationLink[] | null): Location[] {
  const locations = reply === null ? [] : Array.isArray(reply) ? reply : [reply];
  return locations.map((location) => ("targetUri" in location ? { uri: location.targetUri, range: location.targetSelectionRange } : location));
}

/** Returns the key of a location: its URI and range start. Equal keys are one definition. */
export const locationKey = (location: Location) => `${location.uri}:${location.range.start.line}:${location.range.start.character}`;

/** A symbol: its definitions, and the text matches that resolve to them. */
export type MatchedSymbol = { definitions: Location[]; matches: TextMatch[] };

/**
 * Groups text matches by the symbol they resolve to. Definitions that occur
 * in one reply are one symbol, also through other replies: a reply of `A, B`
 * and one of `B, C` make one symbol of `A, B, C`.
 *
 * @param resolved Each match with the definitions of its definition reply.
 *
 * @returns The symbols, in the order of their first match, and the matches
 *          with no definitions.
 */
export function groupByDefinition(resolved: { match: TextMatch; definitions: Location[] }[]): { symbols: MatchedSymbol[]; unresolved: TextMatch[] } {
  const parents = new Map<string, string>();
  const root = (key: string): string => {
    const parent = parents.get(key) ?? key;
    if (parent === key) return key;
    const top = root(parent);
    parents.set(key, top);
    return top;
  };
  const definitions = new Map<string, Location>();
  for (const { definitions: locations } of resolved) {
    const keys = locations.map(locationKey);
    for (const [i, key] of keys.entries()) {
      if (!definitions.has(key)) definitions.set(key, locations[i]);
      parents.set(root(key), root(keys[0]));
    }
  }
  const symbols = new Map<string, MatchedSymbol>();
  const unresolved: TextMatch[] = [];
  for (const { match, definitions: locations } of resolved) {
    if (locations.length === 0) {
      unresolved.push(match);
      continue;
    }
    const top = root(locationKey(locations[0]));
    const symbol = symbols.get(top) ?? { definitions: [], matches: [] };
    symbols.set(top, symbol);
    symbol.matches.push(match);
  }
  for (const [key, location] of definitions) symbols.get(root(key))?.definitions.push(location);
  return { symbols: [...symbols.values()], unresolved };
}

const contains = (range: { start: Position; end: Position }, position: Position) =>
  (range.start.line < position.line || (range.start.line === position.line && range.start.character <= position.character)) &&
  (position.line < range.end.line || (position.line === range.end.line && position.character <= range.end.character));

/**
 * Finds the symbol whose name is at a position in a `textDocument/documentSymbol` reply.
 *
 * @param symbols The reply. `DocumentSymbol`s are searched for the innermost
 *                one whose selection range (its name) holds `position`;
 *                `SymbolInformation`s for the innermost one whose range holds it.
 * @param position A 0-based position, such as the start of a definition.
 *
 * @returns The symbol's kind and name, and the name of the symbol that holds
 *          it (for `SymbolInformation` its `containerName`), undefined at top
 *          level. Undefined when no symbol holds `position`.
 */
export function symbolAt(
  symbols: DocumentSymbol[] | SymbolInformation[],
  position: Position,
): { kind: SymbolKind; name: string; parentName: string | undefined } | undefined {
  if (symbols.length > 0 && "location" in symbols[0]) {
    const holding = (symbols as SymbolInformation[]).filter((symbol) => contains(symbol.location.range, position));
    const innermost = holding.sort((a, b) => b.location.range.start.line - a.location.range.start.line || b.location.range.start.character - a.location.range.start.character)[0];
    return innermost && { kind: innermost.kind, name: innermost.name, parentName: innermost.containerName || undefined };
  }
  const search = (level: DocumentSymbol[], parentName: string | undefined): ReturnType<typeof symbolAt> => {
    for (const symbol of level) {
      if (!contains(symbol.range, position)) continue;
      const inner = search(symbol.children ?? [], symbol.name);
      if (inner) return inner;
      if (contains(symbol.selectionRange, position)) return { kind: symbol.kind, name: symbol.name, parentName };
    }
    return undefined;
  };
  return search(symbols as DocumentSymbol[], undefined);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Checks whether the text of a definition names a qualifier before the name,
 * as in `function Foo:bar(`, `Foo.bar = ` or `Foo::bar`.
 *
 * @param qualifier The qualifier, such as `Foo` or `a.b`.
 * @param definitionLine The text of the definition's line.
 * @param nameCharacter The 0-based UTF-16 character of the name in that line.
 *
 * @returns True when the text before the name ends in the qualifier and a
 *          separator (`.`, `:` or `::`), with the qualifier at the start of
 *          the line or after a non-word character.
 */
export function matchesQualifier(qualifier: string, definitionLine: string, nameCharacter: number): boolean {
  const before = definitionLine.slice(0, nameCharacter);
  return new RegExp(`(^|[^\\p{L}\\p{N}_$])${escapeRegExp(qualifier)}(::|\\.|:)$`, "u").test(before);
}

/** Returns the last part of a qualifier, such as `Foo` of `mod.Foo` or `ns::Foo`. */
export const lastQualifierPart = (qualifier: string) => qualifier.split(/::|\.|:/).at(-1);

/** The documents that quote code and name the symbols of any language. */
const DOCUMENTS = ["*.md", "*.qmd", "*.rmd", "*.txt", "*.typ", "*.tex", "*.ipynb"];
const FORTRAN = ["*.f", "*.f03", "*.f08", "*.f77", "*.f90", "*.f95", "*.for", "*.fortran", "*.fpp", "*.ftn"];
const SHELL = ["*.yaml", "*.yml", "makefile", "justfile", "dockerfile", "package.json"];
const C = ["*.rs", "*.py", "*.lua", "*.jl", ...FORTRAN, "*.r", "*.i", "*.def"];
const R = ["namespace", "description", "*.cpp"];
const SQL = ["*.py", "*.r", "*.jl", "*.ts", "*.js", "*.sh"];
const JAVASCRIPT = ["package.json", "*.html", "*.yaml", "*.yml"];
const WGSL = ["*.rs", "*.ts", "*.js"];

/**
 * File-name globs of the files that can name the symbols of a language,
 * other than the language's own: `all` for every language, and `byLanguage`
 * per LSP language id. Globs match the lower-cased file name.
 */
export const NAMING_FILES: { all: string[]; byLanguage: Record<string, string[]> } = {
  all: DOCUMENTS,
  byLanguage: {
    lua: ["*.vim"],
    vim: ["*.lua"],
    python: ["*.toml", "*.cfg", "*.yaml", "*.yml", "*.sh", "*.zsh", "makefile", "justfile", "dockerfile"],
    sh: SHELL,
    zsh: SHELL,
    c: C,
    cpp: C,
    "cuda-cpp": C,
    fortran: ["*.c", "*.h", "*.cpp", "*.py", "*.jl"],
    rust: ["*.h", "*.py", "cargo.toml"],
    r: R,
    rmd: R,
    quarto: R,
    julia: [],
    matlab: [],
    sql: SQL,
    mysql: SQL,
    cypher: ["*.py", "*.ts", "*.js"],
    bib: [],
    tex: [],
    typst: [],
    javascript: JAVASCRIPT,
    javascriptreact: JAVASCRIPT,
    typescript: JAVASCRIPT,
    typescriptreact: JAVASCRIPT,
    wesl: WGSL,
    wgsl: WGSL,
    json: [],
    jsonc: [],
    yaml: [],
    markdown: [],
  },
};

/** Checks whether a file is a document (`NAMING_FILES.all`), which names symbols but defines none, by its lower-cased file name. */
export function isDocument(file: string): boolean {
  const name = basename(file).toLowerCase();
  return NAMING_FILES.all.some((glob) => matchesGlob(name, glob));
}

/**
 * Checks whether a file is of a kind that can name the symbols of a language
 * (`NAMING_FILES`), by its lower-cased file name.
 *
 * @param file A file path.
 * @param languageId The LSP language id of the symbols.
 */
export function namesLanguage(file: string, languageId: string): boolean {
  const name = basename(file).toLowerCase();
  return isDocument(file) || (NAMING_FILES.byLanguage[languageId] ?? []).some((glob) => matchesGlob(name, glob));
}
