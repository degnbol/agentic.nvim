// Formats LSP replies as text. Paths are relative to `cwd` where under it,
// else absolute. Positions are 1-based, and a column counts UTF-16 code units.
// A null or empty reply gives `No results.`.
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type CallHierarchyItem,
  type DocumentSymbol,
  type Hover,
  type Location,
  type LocationLink,
  type MarkedString,
  MarkupContent,
  type Position,
  SymbolKind,
  type SymbolInformation,
  type WorkspaceSymbol,
} from "vscode-languageserver-protocol/node";
import { isUnder } from "../../lib/paths.ts";
import type { TextMatch } from "./matches.ts";

const NO_RESULTS = "No results.";

const KIND_NAMES = new Map(Object.entries(SymbolKind).map(([name, kind]) => [kind as number, name]));

/** Returns a path relative to `cwd` where under it, else as given. */
export const displayPath = (path: string, cwd: string) => (isUnder(path, cwd) ? relative(cwd, path) : path);

/** Returns the path of a `file:` URI, relative to `cwd` where under it; other URIs as given. */
const displayUri = (uri: string, cwd: string) => (uri.startsWith("file:") ? displayPath(fileURLToPath(uri), cwd) : uri);

/** Returns the 1-based `line:column` of a 0-based position. */
const displayPosition = (position: Position) => `${position.line + 1}:${position.character + 1}`;

/**
 * Formats a definition, implementation or references reply.
 *
 * @param result The reply.
 * @param cwd The canonical directory that paths are relative to.
 *
 * @returns One `path:line:column` per location.
 */
export function formatLocations(result: Location | Location[] | LocationLink[] | null, cwd: string): string {
  const locations = result === null ? [] : Array.isArray(result) ? result : [result];
  const lines = locations.map((location) =>
    "targetUri" in location
      ? `${displayUri(location.targetUri, cwd)}:${displayPosition(location.targetSelectionRange.start)}`
      : `${displayUri(location.uri, cwd)}:${displayPosition(location.range.start)}`,
  );
  return lines.join("\n") || NO_RESULTS;
}

/** A call hierarchy item, a caller or a callee, with the locations of its call sites. */
export type Call = { item: CallHierarchyItem; sites: Location[] };

/**
 * Formats call hierarchy items with their call sites.
 *
 * @param calls The items, each with the locations of its call sites.
 * @param cwd The canonical directory that paths are relative to.
 *
 * @returns Per item, a `kind name path:line:column` line, where the position
 *          is that of the item's name, then one `path:line:column` line per
 *          distinct call site, indented two spaces.
 */
export function formatCalls(calls: Call[], cwd: string): string {
  const lines = calls.flatMap(({ item, sites }) => [
    `${KIND_NAMES.get(item.kind) ?? item.kind} ${item.name} ${displayUri(item.uri, cwd)}:${displayPosition(item.selectionRange.start)}`,
    ...new Set(sites.map((site) => `  ${displayUri(site.uri, cwd)}:${displayPosition(site.range.start)}`)),
  ]);
  return lines.join("\n") || NO_RESULTS;
}

/** Returns a marked string as markdown. */
const markdown = (marked: MarkedString) => (typeof marked === "string" ? marked : `\`\`\`${marked.language}\n${marked.value}\n\`\`\``);

/**
 * Formats a hover reply.
 *
 * @param hover The reply.
 *
 * @returns The markdown or plain text of the contents. Marked strings are joined by blank lines.
 */
export function formatHover(hover: Hover | null): string {
  if (hover === null) return NO_RESULTS;
  const { contents } = hover;
  const text = Array.isArray(contents) ? contents.map(markdown).join("\n\n") : MarkupContent.is(contents) ? contents.value : markdown(contents);
  return text.trim() || NO_RESULTS;
}

/**
 * Formats a document or workspace symbol reply.
 *
 * @param symbols The reply.
 * @param cwd The canonical directory that paths are relative to.
 *
 * @returns One `kind name path:line` line per symbol, where kind is the
 *          `SymbolKind` name, such as `Class`. A document symbol has no
 *          path, so its line is `kind name line`, indented two spaces per depth. A
 *          workspace symbol with no range gives `kind name path`.
 */
export function formatSymbols(symbols: DocumentSymbol[] | SymbolInformation[] | WorkspaceSymbol[] | null, cwd: string): string {
  const lines: string[] = [];
  const add = (symbol: DocumentSymbol | SymbolInformation | WorkspaceSymbol, depth: number) => {
    const head = `${"  ".repeat(depth)}${KIND_NAMES.get(symbol.kind) ?? symbol.kind} ${symbol.name}`;
    if ("selectionRange" in symbol) {
      lines.push(`${head} ${symbol.selectionRange.start.line + 1}`);
      for (const child of symbol.children ?? []) add(child, depth + 1);
      return;
    }
    const path = displayUri(symbol.location.uri, cwd);
    lines.push("range" in symbol.location ? `${head} ${path}:${symbol.location.range.start.line + 1}` : `${head} ${path}`);
  };
  for (const symbol of symbols ?? []) add(symbol, 0);
  return lines.join("\n") || NO_RESULTS;
}

/** Text matches of a name, by what they refer to. */
export type MatchGroups = {
  /** Uses of the symbol: in the server's reply, or resolved to its definition. */
  confirmed: TextMatch[];
  /** Matches that no server resolved. */
  unresolved: TextMatch[];
  /** Matches that resolve to another symbol, by one of its definitions. */
  other: { definition: Location; matches: TextMatch[] }[];
  /** Matches in files of another language. */
  otherLanguage: TextMatch[];
};

/**
 * Formats text matches by group.
 *
 * @param groups The matches.
 * @param cwd The canonical directory that paths are relative to.
 *
 * @returns Per group that has matches, a heading line, then one
 *          `path:line:column` line per match. Under `Other definitions:`,
 *          one line per definition, then its matches indented two spaces.
 */
export function formatMatchGroups(groups: MatchGroups, cwd: string): string {
  const line = (match: TextMatch) => `${displayPath(match.file, cwd)}:${displayPosition(match)}`;
  const section = (heading: string, lines: string[]) => (lines.length === 0 ? [] : [heading, ...lines]);
  return [
    ...section("Confirmed:", groups.confirmed.map(line)),
    ...section("Unresolved:", groups.unresolved.map(line)),
    ...section(
      "Other definitions:",
      groups.other.flatMap(({ definition, matches }) => [
        `${displayUri(definition.uri, cwd)}:${displayPosition(definition.range.start)}`,
        ...matches.map((match) => `  ${line(match)}`),
      ]),
    ),
    ...section("Other languages:", groups.otherLanguage.map(line)),
  ].join("\n");
}

/**
 * Formats the counts of the match groups as one line.
 *
 * @param counts The number of matches per group.
 * @param tempFile The file that holds all matches, if any.
 *
 * @returns The counts, then the path of `tempFile` where given.
 */
export function formatSummary(counts: Record<keyof MatchGroups, number>, tempFile: string | undefined): string {
  const summary = `${counts.confirmed} confirmed, ${counts.unresolved} unresolved, ${counts.other} other-symbol and ${counts.otherLanguage} other-language matches.`;
  return tempFile === undefined ? summary : `${summary} All matches: ${tempFile}`;
}

/**
 * Formats named definitions.
 *
 * @param definitions The symbol kind, name and location of each definition.
 * @param cwd The canonical directory that paths are relative to.
 *
 * @returns One `kind name path:line` line per definition; `name path:line` where the kind is unknown.
 */
export function formatDefinitions(definitions: { kind: SymbolKind | undefined; name: string; location: Location }[], cwd: string): string {
  return definitions
    .map(({ kind, name, location }) => {
      const head = kind === undefined ? name : `${KIND_NAMES.get(kind) ?? kind} ${name}`;
      return `${head} ${displayUri(location.uri, cwd)}:${location.range.start.line + 1}`;
    })
    .join("\n");
}
