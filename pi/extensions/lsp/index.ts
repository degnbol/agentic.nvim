// The `lsp` tool: code navigation through the language servers of
// `$XDG_CONFIG_HOME/lsp/servers.json`. A symbol name is enough to find a
// target: the tool resolves the name's text matches to definitions.
// findReferences and incomingCalls also list the text matches of the name
// that the server's reply misses.
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, type ExtensionAPI, truncateHead } from "@earendil-works/pi-coding-agent";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Type from "typebox";
import type { Location, Position } from "vscode-languageserver-protocol/node";
import { canonical, isUnder, toolPath } from "../../lib/paths.ts";
import { LspClient } from "./client.ts";
import { displayPath, formatCalls, formatDefinitions, formatLocations, formatMatchGroups, formatSummary, type MatchGroups } from "./format.ts";
import { type TextMatch, textMatches, wordAt } from "./matches.ts";
import { Pass, type Served } from "./pass.ts";
import { incomingCalls, type Operation, references, toRequest, type UseOperation } from "./requests.ts";
import { groupByDefinition, isDocument, lastQualifierPart, locationKey, type MatchedSymbol, matchesQualifier, namesLanguage, splitSymbol } from "./resolve.ts";
import { parseServers, type ServerConfig, serverFor, serverRoot } from "./servers.ts";

const START_MS = 30_000;
const STOP_MS = 5_000;
/** Room that pi's output limits keep for the summary line and the truncation note. */
const HEAD_LINES = 2;
const HEAD_BYTES = 1024;
/** The number of definitions that an error lists; a temp file holds them all. */
const ERROR_DEFINITIONS = 20;

const Params = Type.Object({
  operation: Type.Enum(["goToDefinition", "findReferences", "hover", "documentSymbol", "workspaceSymbol", "goToImplementation", "incomingCalls", "outgoingCalls"]),
  path: Type.Optional(Type.String({ description: "A file or directory to look for symbol in. Default: the cwd. A file for line and for documentSymbol." })),
  symbol: Type.Optional(
    Type.String({ description: "The symbol: a name, or a qualified name such as Foo.bar, Foo:bar or Foo::bar. Enough on its own for all operations but documentSymbol." }),
  ),
  line: Type.Optional(Type.Integer({ minimum: 1, description: "1-based line in the file path. With symbol, only the matches on this line; without symbol, needs character." })),
  character: Type.Optional(Type.Integer({ minimum: 1, description: "1-based column. Needs line." })),
});

const isUseOperation = (operation: Operation): operation is UseOperation => operation === "findReferences" || operation === "incomingCalls";

/** Returns the line of a file at a 0-based index, or an empty string past its end. */
async function lineOf(file: string, line: number): Promise<string> {
  return (await readFile(file, "utf8")).split("\n")[line] ?? "";
}

/**
 * Returns, per language server and root, the first file of the text matches
 * that the server handles under that root (`serverRoot`).
 */
function firstFilePerRoot(servers: ServerConfig[], matches: TextMatch[], cwd: string): string[] {
  const files = new Map<string, string>();
  for (const { file } of matches) {
    const server = serverFor(servers, file)?.server;
    if (server === undefined) continue;
    const key = JSON.stringify([server.name, serverRoot(server, file, cwd)]);
    if (!files.has(key)) files.set(key, file);
  }
  return [...files.values()];
}

const matchKey = (match: TextMatch) => `${match.file}:${match.line}:${match.character}`;
/** Returns a location as a text match; a URI that is not `file:` stays as the match's file. */
const locationMatch = (location: Location): TextMatch => ({
  file: location.uri.startsWith("file:") ? fileURLToPath(location.uri) : location.uri,
  ...location.range.start,
});
const byPosition = (a: TextMatch, b: TextMatch) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.character - b.character);

/**
 * Returns an error that lists the definitions of symbols, with their kind and
 * name where their server gives them.
 *
 * @param message The first line of the error message.
 * @param symbols The symbols.
 * @param pass Finds the kind and name of each definition.
 * @param name The name to show where the server gives none.
 * @param cwd The canonical directory that paths are relative to.
 */
async function definitionsError(message: string, symbols: MatchedSymbol[], pass: Pass, name: string, cwd: string): Promise<Error> {
  const definitions = await Promise.all(
    symbols.flatMap((symbol) => symbol.definitions).map(async (location) => {
      const symbol = await pass.symbolAt(location);
      return { kind: symbol?.kind, name: symbol?.name ?? name, location };
    }),
  );
  const shown = formatDefinitions(definitions.slice(0, ERROR_DEFINITIONS), cwd);
  if (definitions.length <= ERROR_DEFINITIONS) return new Error(`${message}\n${shown}`);
  const tempFile = await writeTemp(formatDefinitions(definitions, cwd));
  return new Error(`${message}\n${shown}\n[and ${definitions.length - ERROR_DEFINITIONS} more. All: ${tempFile}]`);
}

/** Writes text to a new temp file and returns its path. */
async function writeTemp(text: string): Promise<string> {
  const file = join(await mkdtemp(join(tmpdir(), "pi-lsp-")), "output.txt");
  await writeFile(file, text);
  return file;
}

/**
 * Finds the one symbol that the text matches of a qualified name resolve to.
 *
 * @param symbol The symbol, such as `Foo:bar`.
 * @param matches The text matches of its name.
 * @param pass The pass that resolves the matches.
 * @param cwd The canonical directory that paths in errors are relative to.
 *
 * @returns The definitions of the symbol.
 *
 * @throws {Error} When no match resolves, or the matches resolve to several
 *         symbols that the qualifier does not tell apart. The message lists them.
 */
async function resolveSymbol(symbol: string, matches: TextMatch[], pass: Pass, cwd: string): Promise<Location[]> {
  const { qualifier, name } = splitSymbol(symbol);
  // Documents seldom define a symbol, so their matches get requests only when no other match resolves.
  const resolve = (some: TextMatch[]) => Promise.all(some.map(async (match) => ({ match, definitions: await pass.definitions(match) })));
  let { symbols } = groupByDefinition(await resolve(matches.filter((match) => !isDocument(match.file))));
  if (symbols.length === 0) ({ symbols } = groupByDefinition(await resolve(matches.filter((match) => isDocument(match.file)))));
  if (symbols.length === 0) throw new Error(`No server resolved the ${matches.length} text matches of "${name}" to a definition.`);
  let candidates = symbols;
  if (qualifier !== undefined) {
    // A line is qualified when one of its definitions is: in `Foo.bar = function`, a server can give the value too.
    const qualified = await Promise.all(
      symbols.map(async ({ definitions }) => {
        const lines = new Map<string, boolean>();
        await Promise.all(
          definitions.map(async (location) => {
            const text = await lineOf(fileURLToPath(location.uri), location.range.start.line);
            const check = matchesQualifier(qualifier, text, location.range.start.character) || (await pass.symbolAt(location))?.parentName === lastQualifierPart(qualifier);
            const line = `${location.uri}:${location.range.start.line}`;
            lines.set(line, check || (lines.get(line) ?? false));
          }),
        );
        const checks = [...lines.values()];
        return checks.every(Boolean) ? "all" : checks.some(Boolean) ? "some" : "none";
      }),
    );
    candidates = symbols.filter((_, i) => qualified[i] === "all");
    const ambiguous = symbols.filter((_, i) => qualified[i] === "some");
    if (candidates.length === 0 && ambiguous.length > 0) {
      throw await definitionsError(`"${symbol}" is ambiguous: one reply gives definitions of other symbols too. Give line and character.`, ambiguous, pass, name, cwd);
    }
    if (candidates.length === 0) throw await definitionsError(`No definition of "${name}" matches "${qualifier}". The definitions:`, symbols, pass, name, cwd);
  }
  if (candidates.length > 1) {
    throw await definitionsError(`"${symbol}" names ${candidates.length} symbols. Give a qualifier, or line and character:`, candidates, pass, name, cwd);
  }
  return candidates[0].definitions;
}

/**
 * Groups the text matches of a symbol's name by what they refer to. The
 * matches in `listed` are confirmed. A match in a file of the target's server
 * is resolved to its definitions. A match in another file is unresolved where
 * that file can name the symbols of the target's language, else of another language.
 *
 * @param matches The text matches of the name.
 * @param listed The uses that the server listed.
 * @param target The definitions of the symbol.
 * @param served The target's file on its server.
 * @param pass The pass that resolves the matches.
 *
 * @returns The groups. `confirmed` includes `listed`.
 */
async function groupMatches(matches: TextMatch[], listed: TextMatch[], target: Location[], served: Served, pass: Pass): Promise<MatchGroups> {
  const listedKeys = new Set(listed.map((match) => matchKey(match)));
  const targetKeys = new Set(target.map(locationKey));
  const groups: MatchGroups = { confirmed: [...listed], unresolved: [], other: [], otherLanguage: [] };
  const otherSymbol: { match: TextMatch; definitions: Location[] }[] = [];
  await Promise.all(
    matches.map(async (match) => {
      if (listedKeys.has(matchKey(match))) return;
      if (serverFor([served.server], match.file) === undefined) {
        (namesLanguage(match.file, served.languageId) ? groups.unresolved : groups.otherLanguage).push(match);
        return;
      }
      const definitions = await pass.definitions(match);
      if (definitions.length === 0) groups.unresolved.push(match);
      else if (definitions.some((definition) => targetKeys.has(locationKey(definition)))) groups.confirmed.push(match);
      else otherSymbol.push({ match, definitions });
    }),
  );
  groups.other = groupByDefinition(otherSymbol).symbols.map(({ definitions, matches }) => ({ definition: definitions[0], matches: matches.sort(byPosition) }));
  for (const list of [groups.confirmed, groups.unresolved, groups.otherLanguage]) list.sort(byPosition);
  return groups;
}

/**
 * Returns the tool result: `body`, cut to pi's output limits, after the
 * summary line when there are `groups`. `full` goes to a temp file when the
 * body is cut or `groups` has matches of other symbols or languages.
 */
async function toolText(body: string, full: string, groups: MatchGroups | undefined) {
  const truncation = truncateHead(body, { maxLines: DEFAULT_MAX_LINES - HEAD_LINES, maxBytes: DEFAULT_MAX_BYTES - HEAD_BYTES });
  const counts = groups && { confirmed: groups.confirmed.length, unresolved: groups.unresolved.length, other: groups.other.flatMap((symbol) => symbol.matches).length, otherLanguage: groups.otherLanguage.length };
  const tempFile = truncation.truncated || (counts && counts.other + counts.otherLanguage > 0) ? await writeTemp(full) : undefined;
  const lines = [...(counts ? [formatSummary(counts, tempFile)] : []), truncation.content];
  if (truncation.truncated) lines.push(`[Output truncated: ${truncation.outputLines} of ${truncation.totalLines} lines. Full output: ${tempFile}]`);
  return { content: [{ type: "text" as const, text: lines.filter(Boolean).join("\n") }], details: undefined };
}

export default function (pi: ExtensionAPI) {
  let servers: ServerConfig[] | Error = new Error("servers.json is not loaded");
  const clients = new Map<string, Promise<LspClient>>();

  /**
   * Returns the running client of `server` for `file`: one client per root
   * (`serverRoot`), started on first use. A client that fails to start or
   * exits is forgotten.
   *
   * @param server The server of `file`.
   * @param file A canonical absolute path.
   * @param cwd The canonical cwd of the session.
   */
  function client(server: ServerConfig, file: string, cwd: string): Promise<LspClient> {
    const root = serverRoot(server, file, cwd);
    const key = JSON.stringify([server.name, root]);
    const running = clients.get(key);
    if (running) return running;
    const started = LspClient.start(server, root, START_MS);
    const forget = () => clients.get(key) === started && clients.delete(key);
    started.then((lsp) => lsp.exited.then(forget), forget);
    clients.set(key, started);
    return started;
  }

  pi.on("session_start", async (_event, ctx) => {
    const file = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "lsp/servers.json");
    try {
      servers = parseServers(JSON.parse(await readFile(file, "utf8")));
    } catch (error) {
      servers = new Error(`LSP: ${file}: ${(error as Error).message}`);
      ctx.ui.notify(servers.message, "warning");
    }
  });

  pi.on("session_shutdown", async () => {
    const running = [...clients.values()];
    clients.clear();
    await Promise.all(running.map((started) => started.then((lsp) => lsp.stop(STOP_MS), () => undefined)));
  });

  pi.registerTool({
    name: "lsp",
    label: "LSP",
    description:
      "Code navigation through language servers: goToDefinition, findReferences, hover (type and documentation), documentSymbol (symbols of a file), workspaceSymbol (symbols by name), goToImplementation, incomingCalls (the callers of a function, with their call sites), outgoingCalls (the functions it calls, with the call sites). Give a symbol, a line and character, or both. findReferences and incomingCalls also list the text matches of the name that the server does not list.",
    promptSnippet: "Code navigation through language servers: definitions, references, types, symbols, callers and callees",
    promptGuidelines: ["Use lsp over grep to find definitions, references and types. A symbol name is enough: lsp finds its definition."],
    parameters: Params,
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (servers instanceof Error) throw servers;
      const { operation, symbol, line, character } = params;
      if (character !== undefined && line === undefined) throw new Error("character needs line.");
      if (line !== undefined && character === undefined && symbol === undefined) throw new Error("line needs character or symbol.");
      const cwd = canonical(ctx.cwd);
      const path = canonical(toolPath(params.path ?? ".", ctx.cwd));
      const isFile = (await stat(path)).isFile();
      if ((line !== undefined || operation === "documentSymbol") && !isFile) {
        throw new Error(`${line !== undefined ? "line" : "documentSymbol"} needs path to be a file, not the directory ${path}.`);
      }
      if (operation === "workspaceSymbol" && symbol === undefined) throw new Error("workspaceSymbol needs symbol.");
      if (operation !== "documentSymbol" && operation !== "workspaceSymbol" && symbol === undefined && line === undefined) {
        throw new Error(`${operation} needs symbol, or line and character.`);
      }
      const noServer = (file: string) => new Error(`No language server for ${extname(file) || basename(file)} files.`);
      const pass = new Pass(servers, (server, file) => client(server, file, cwd), signal);
      let target: string | undefined;
      try {
        if (operation === "documentSymbol" || operation === "workspaceSymbol") {
          const files = isFile ? [path] : firstFilePerRoot(servers, await textMatches(splitSymbol(symbol!).name, [path], signal), cwd);
          if (files.length === 0) throw new Error(`No file in ${displayPath(path, cwd) || "."} that a server handles has a text match of "${splitSymbol(symbol!).name}", so no server was asked. Give path as a file of the language.`);
          const texts = [];
          for (const file of files) {
            const served = await pass.serve(file);
            if (served === undefined) throw noServer(file);
            texts.push(await toRequest(operation, pathToFileURL(file).href, undefined, symbol)(served.send, cwd));
          }
          const body = texts.join("\n") || "No results.";
          return toolText(body, body, undefined);
        }

        // The target: the file and position to send the operation at, and the definitions of its symbol.
        let position: Position;
        let definitions: Location[] | undefined;
        const name = symbol === undefined ? undefined : splitSymbol(symbol).name;
        if (line !== undefined && character !== undefined) {
          target = path;
          position = { line: line - 1, character: character - 1 };
          const word = wordAt(await lineOf(path, position.line), position.character);
          if (name !== undefined && word !== name) throw new Error(`${displayPath(path, cwd)}:${line}:${character} is on "${word}", not on "${name}".`);
        } else {
          const matches = (await textMatches(name!, [path], signal)).filter((match) => line === undefined || match.line === line - 1);
          if (matches.length === 0) throw new Error(`No text match of "${name}" in ${displayPath(path, cwd) || "."}${line === undefined ? "" : ` on line ${line}`}.`);
          definitions = await resolveSymbol(symbol!, matches, pass, cwd);
          target = fileURLToPath(definitions[0].uri);
          position = definitions[0].range.start;
        }
        const served = await pass.serve(target);
        if (served === undefined) throw noServer(target);
        const at = { textDocument: { uri: pathToFileURL(target).href }, position };
        if (operation === "goToDefinition" && definitions !== undefined) {
          const body = formatLocations(definitions, cwd);
          return toolText(body, body, undefined);
        }
        if (!isUseOperation(operation)) {
          const body = await toRequest(operation, at.textDocument.uri, position, symbol)(served.send, cwd);
          return toolText(body, body, undefined);
        }

        definitions ??= await pass.definitions({ file: target, ...position });
        const nameAt = async (file: string, at: Position) => wordAt(await lineOf(file, at.line), at.character);
        const useName = name ?? ((definitions[0] && (await nameAt(fileURLToPath(definitions[0].uri), definitions[0].range.start))) || (await nameAt(target, position)));
        if (useName === "") throw new Error(`${displayPath(target, cwd)}:${position.line + 1}:${position.character + 1} is not on a name.`);
        const calls = operation === "incomingCalls" ? await incomingCalls(served.send, at) : undefined;
        const listed = (calls ? calls.flatMap((call) => call.sites) : await references(served.send, at)).map(locationMatch);
        const roots = isUnder(path, cwd) ? [cwd] : [cwd, path];
        const groups = await groupMatches(await textMatches(useName, roots, signal), listed, definitions, served, pass);
        const shown = { ...groups, other: [], otherLanguage: [] };
        const full = formatMatchGroups(groups, cwd);
        if (calls === undefined) return toolText(formatMatchGroups(shown, cwd), full, groups);
        // The call sites are listed with their callers. The groups add the other uses.
        const sites = new Set(listed.map(matchKey));
        const uses = { ...shown, confirmed: shown.confirmed.filter((match) => !sites.has(matchKey(match))) };
        return toolText([calls.length > 0 ? formatCalls(calls, cwd) : "", formatMatchGroups(uses, cwd)].filter(Boolean).join("\n"), full, groups);
      } finally {
        await pass.close(target === undefined ? [path] : [path, target]);
      }
    },
  });
}
