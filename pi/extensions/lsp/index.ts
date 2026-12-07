// The `lsp` tool: code navigation through the language servers of
// `$XDG_CONFIG_HOME/lsp/servers.json`, with the operation names and 1-based
// positions of Claude Code's LSP tool.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import Type from "typebox";
import { canonical, toolPath } from "../../lib/paths.ts";
import { LspClient } from "./client.ts";
import { toRequest } from "./requests.ts";
import { parseServers, type ServerConfig, serverFor } from "./servers.ts";

const START_MS = 30_000;
const STOP_MS = 5_000;

const Params = Type.Object({
  operation: Type.Enum(["goToDefinition", "findReferences", "hover", "documentSymbol", "workspaceSymbol", "goToImplementation", "incomingCalls", "outgoingCalls"]),
  filePath: Type.String({ description: "The file. For workspaceSymbol, a file of the language to search." }),
  line: Type.Optional(Type.Integer({ minimum: 1, description: "1-based line. Needed by all operations but documentSymbol and workspaceSymbol." })),
  character: Type.Optional(Type.Integer({ minimum: 1, description: "1-based column. Needed by all operations but documentSymbol and workspaceSymbol." })),
  query: Type.Optional(Type.String({ description: "The symbol name to search. Needed by workspaceSymbol." })),
});

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: undefined });

export default function (pi: ExtensionAPI) {
  let servers: ServerConfig[] | Error = new Error("servers.json is not loaded");
  const clients = new Map<string, Promise<LspClient>>();

  /**
   * Returns the running client of `server`, started in `root` on first use.
   * A later call reuses that client, whatever its `root`. A client that
   * fails to start or exits is forgotten.
   */
  function client(server: ServerConfig, root: string): Promise<LspClient> {
    const running = clients.get(server.name);
    if (running) return running;
    const started = LspClient.start(server, root, START_MS);
    const forget = () => clients.get(server.name) === started && clients.delete(server.name);
    started.then((lsp) => lsp.exited.then(forget), forget);
    clients.set(server.name, started);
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
      "Code navigation through language servers: goToDefinition, findReferences, hover (type and documentation), documentSymbol (symbols of a file), workspaceSymbol (symbols by name), goToImplementation, incomingCalls (the callers of the function at the position, with their call sites), outgoingCalls (the functions it calls, with the call sites).",
    promptSnippet: "Code navigation through language servers: definitions, references, types, symbols, callers and callees",
    promptGuidelines: ["Use lsp over grep to find definitions, references and types."],
    parameters: Params,
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (servers instanceof Error) throw servers;
      const file = canonical(toolPath(params.filePath, ctx.cwd));
      const match = serverFor(servers, file);
      if (!match) throw new Error(`No language server for ${extname(file) || basename(file)} files.`);
      const { line, character } = params;
      const position = line === undefined || character === undefined ? undefined : { line: line - 1, character: character - 1 };
      const request = toRequest(params.operation, pathToFileURL(file).href, position, params.query);
      const root = canonical(ctx.cwd);
      const lsp = await client(match.server, root);
      signal?.throwIfAborted();
      await lsp.sync();
      await lsp.open(file, match.languageId);
      return text(await request((type, params) => lsp.request(type, params, signal), root));
    },
  });
}
