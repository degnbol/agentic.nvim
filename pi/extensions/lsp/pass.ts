import { fileURLToPath, pathToFileURL } from "node:url";
import { DefinitionRequest, DocumentSymbolRequest, type Location } from "vscode-languageserver-protocol/node";
import type { LspClient } from "./client.ts";
import type { TextMatch } from "./matches.ts";
import type { Send } from "./requests.ts";
import { definitionLocations, symbolAt } from "./resolve.ts";
import { type ServerConfig, serverFor } from "./servers.ts";

/** The language server of an open file: its client, its configuration, the LSP language id of the file, and a `Send` to it. */
export type Served = { lsp: LspClient; server: ServerConfig; languageId: string; send: Send };

/**
 * Opens files on their language servers and sends requests about them.
 * Starts servers on demand, syncs each client once before its first request,
 * and opens each file once. `close` closes the files that it opened.
 */
export class Pass {
  private readonly synced = new Map<LspClient, Promise<void>>();
  private readonly files = new Map<string, Promise<Served | undefined>>();
  private readonly opened: [LspClient, string][] = [];
  private readonly servers: ServerConfig[];
  private readonly client: (server: ServerConfig, file: string) => Promise<LspClient>;
  private readonly signal: AbortSignal | undefined;

  /**
   * @param servers The server configurations.
   * @param client Returns the client of a server for a canonical file, and starts the server where needed.
   * @param signal Aborts the requests.
   */
  constructor(servers: ServerConfig[], client: (server: ServerConfig, file: string) => Promise<LspClient>, signal: AbortSignal | undefined) {
    this.servers = servers;
    this.client = client;
    this.signal = signal;
  }

  /**
   * Opens a file on its language server.
   *
   * @param file A canonical absolute path.
   *
   * @returns The server, the language id and a `Send` for the file, or
   *          undefined for a file that no server handles.
   */
  serve(file: string): Promise<Served | undefined> {
    let served = this.files.get(file);
    if (served === undefined) {
      served = this.open(file);
      this.files.set(file, served);
    }
    return served;
  }

  private async open(file: string): Promise<Served | undefined> {
    const match = serverFor(this.servers, file);
    if (match === undefined) return undefined;
    const lsp = await this.client(match.server, file);
    this.signal?.throwIfAborted();
    let synced = this.synced.get(lsp);
    if (synced === undefined) {
      synced = lsp.sync();
      this.synced.set(lsp, synced);
    }
    await synced;
    if (await lsp.open(file, match.languageId)) this.opened.push([lsp, file]);
    return { lsp, ...match, send: (type, params) => lsp.request(type, params, this.signal) };
  }

  /**
   * Returns the definitions of the symbol at a text match.
   *
   * @param match The match, in a canonical file.
   *
   * @returns The definitions in files (`file:` URIs); none for a file that no
   *          server handles, or whose server has no `textDocument/definition`.
   */
  async definitions(match: TextMatch): Promise<Location[]> {
    const served = await this.serve(match.file);
    if (served === undefined || !served.lsp.capabilities.definitionProvider) return [];
    const reply = await served.send(DefinitionRequest.type, { textDocument: { uri: pathToFileURL(match.file).href }, position: match });
    return definitionLocations(reply).filter((location) => location.uri.startsWith("file:"));
  }

  /**
   * Finds the symbol defined at a location, from its server's `textDocument/documentSymbol` reply.
   *
   * @param location The location of the definition.
   *
   * @returns The kind and name of the symbol and the name of its parent. Undefined
   *          for a file that no server handles, a server with no
   *          `textDocument/documentSymbol`, or where no symbol is at `location`.
   */
  async symbolAt(location: Location): Promise<ReturnType<typeof symbolAt>> {
    const served = await this.serve(fileURLToPath(location.uri));
    if (served === undefined || !served.lsp.capabilities.documentSymbolProvider) return undefined;
    const symbols = await served.send(DocumentSymbolRequest.type, { textDocument: { uri: location.uri } });
    return symbols ? symbolAt(symbols, location.range.start) : undefined;
  }

  /**
   * Closes the files that this pass opened, except `keep`. Ignores errors.
   *
   * @param keep Canonical absolute paths to leave open.
   */
  async close(keep: string[]): Promise<void> {
    await Promise.all(this.opened.filter(([, file]) => !keep.includes(file)).map(([lsp, file]) => lsp.close(file).catch(() => {})));
  }
}
