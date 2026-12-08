import { type ChildProcess, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CancellationTokenSource,
  ConfigurationRequest,
  createProtocolConnection,
  DidChangeConfigurationNotification,
  DidChangeTextDocumentNotification,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  ErrorCodes,
  ExitNotification,
  InitializedNotification,
  InitializeRequest,
  type ProtocolConnection,
  type ProtocolRequestType,
  RegistrationRequest,
  type RequestParam,
  type ServerCapabilities,
  ResponseError,
  ShutdownRequest,
  StreamMessageReader,
  StreamMessageWriter,
  UnregistrationRequest,
  WorkDoneProgressCreateRequest,
  WorkspaceFoldersRequest,
} from "vscode-languageserver-protocol/node";
import type { ServerConfig } from "./servers.ts";

/**
 * Returns the value of a `workspace/configuration` section: the value at its
 * dotted path in `settings` (LSP 3.17, `ConfigurationItem.section`).
 *
 * @param settings The settings of a server.
 * @param section A dotted path, such as `basedpyright.analysis`.
 *
 * @returns `settings` for an undefined or empty section, else the value at the
 *          path. `null` where the path is missing or `settings` is undefined.
 */
export function configurationSection(settings: unknown, section: string | undefined): unknown {
  if (!section) return settings ?? null;
  let value = settings;
  for (const key of section.split(".")) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return null;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** Resolves as `promise`, or rejects with `message` after `ms` milliseconds. */
async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The number of characters of a server's stderr that the client keeps. */
const STDERR_CHARS = 4000;

/** A document that the client has open on the server, with the version and text last sent. */
type OpenDocument = { uri: string; version: number; text: string };

/** A client of one language server process, connected over stdio. */
export class LspClient {
  /** Resolves when the server process has exited and closed its stdio. */
  readonly exited: Promise<void>;
  private readonly process: ChildProcess;
  private readonly connection: ProtocolConnection;
  private readonly documents = new Map<string, OpenDocument>();
  /** How the process exited, with the end of its stderr. Undefined while it runs. */
  private exitReason: string | undefined;
  /** The name of the server, as in `ServerConfig`. */
  private readonly name: string;
  private serverCapabilities: ServerCapabilities = {};

  private constructor(name: string, process: ChildProcess, connection: ProtocolConnection) {
    this.name = name;
    this.process = process;
    this.connection = connection;
    let stderr = "";
    process.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_CHARS);
    });
    this.exited = new Promise((resolve) =>
      process.once("close", (code, signal) => {
        this.exitReason = `exited with ${signal ?? `code ${code}`}${stderr.trim() ? `: ${stderr.trim()}` : ""}`;
        connection.dispose();
        resolve();
      }),
    );
  }

  /**
   * Starts a server and initializes it.
   *
   * @param server The server to run.
   * @param root The canonical root directory: the cwd of the process and the
   *        one workspace folder. Undefined: no workspace folder, as Neovim's
   *        single-file mode, and the process runs in the cwd of pi.
   * @param timeoutMs The time the server has to reply to `initialize`.
   *
   * @returns The initialized client.
   *
   * @throws When the process cannot spawn. When it exits, replies with an error
   *         or does not reply to `initialize` in time: then the process is killed.
   */
  static async start(server: ServerConfig, root: string | undefined, timeoutMs: number): Promise<LspClient> {
    const process_ = spawn(server.command, server.args, { cwd: root, env: { ...process.env, ...server.env } });
    await new Promise((resolve, reject) => {
      process_.once("spawn", resolve);
      process_.once("error", reject);
    });
    process_.on("error", () => {});
    const connection = createProtocolConnection(new StreamMessageReader(process_.stdout!), new StreamMessageWriter(process_.stdin!));
    connection.onRequest(ConfigurationRequest.type, (params) => params.items.map((item) => configurationSection(server.settings, item.section)));
    connection.onRequest(RegistrationRequest.type, () => {});
    connection.onRequest(UnregistrationRequest.type, () => {});
    connection.onRequest(WorkDoneProgressCreateRequest.type, () => {});
    const workspaceFolders = root === undefined ? null : [{ uri: pathToFileURL(root).href, name: basename(root) }];
    connection.onRequest(WorkspaceFoldersRequest.type, () => workspaceFolders);
    connection.listen();
    const client = new LspClient(server.name, process_, connection);

    const initialize = connection.sendRequest(InitializeRequest.type, {
      processId: process.pid,
      rootUri: workspaceFolders?.[0].uri ?? null,
      workspaceFolders,
      initializationOptions: server.initializationOptions,
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        workspace: { configuration: true, workspaceFolders: true, symbol: {} },
        textDocument: {
          synchronization: {},
          definition: { linkSupport: true },
          implementation: { linkSupport: true },
          references: {},
          hover: { contentFormat: ["markdown", "plaintext"] },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          callHierarchy: {},
        },
      },
    });
    try {
      client.serverCapabilities = (await withTimeout(initialize, timeoutMs, `${server.name} did not reply to initialize within ${timeoutMs} ms`)).capabilities;
    } catch (error) {
      if (client.exitReason === undefined) {
        process_.kill("SIGKILL");
        throw error;
      }
      throw new Error(`${server.name} ${client.exitReason}`);
    }
    await connection.sendNotification(InitializedNotification.type, {});
    if (server.settings !== undefined) await connection.sendNotification(DidChangeConfigurationNotification.type, { settings: server.settings });
    return client;
  }

  /** What the server can do, from its `initialize` reply. */
  get capabilities(): ServerCapabilities {
    return this.serverCapabilities;
  }

  /**
   * Re-sends every open document that changed on disk since it was last
   * sent: its full text as `didChange`, or `didClose` when the file is gone.
   * A closed document is forgotten, so a later `open` opens it again.
   *
   * @throws When a file cannot be read for a reason other than ENOENT.
   */
  async sync(): Promise<void> {
    for (const [file, document] of this.documents) {
      let text: string;
      try {
        text = await readFile(file, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        this.documents.delete(file);
        await this.connection.sendNotification(DidCloseTextDocumentNotification.type, { textDocument: { uri: document.uri } });
        continue;
      }
      if (text === document.text) continue;
      document.text = text;
      document.version += 1;
      await this.connection.sendNotification(DidChangeTextDocumentNotification.type, {
        textDocument: { uri: document.uri, version: document.version },
        contentChanges: [{ text }],
      });
    }
  }

  /**
   * Opens a file on the server, once per file.
   *
   * @param file The canonical absolute path. Its URI is `pathToFileURL(file)`.
   * @param languageId The LSP language id of the file.
   *
   * @returns True when it opened the file, false when the file was open.
   *
   * @throws When the file cannot be read.
   */
  async open(file: string, languageId: string): Promise<boolean> {
    if (this.documents.has(file)) return false;
    const document = { uri: pathToFileURL(file).href, version: 1, text: await readFile(file, "utf8") };
    this.documents.set(file, document);
    await this.connection.sendNotification(DidOpenTextDocumentNotification.type, { textDocument: { ...document, languageId } });
    return true;
  }

  /**
   * Closes an open file on the server and forgets it. Does nothing for a file that is not open.
   *
   * @param file The canonical absolute path, as given to `open`.
   */
  async close(file: string): Promise<void> {
    const document = this.documents.get(file);
    if (document === undefined) return;
    this.documents.delete(file);
    await this.connection.sendNotification(DidCloseTextDocumentNotification.type, { textDocument: { uri: document.uri } });
  }

  /**
   * Sends a request and waits for the reply.
   *
   * @param type The LSP request type, such as `DefinitionRequest.type`.
   * @param params The parameters of `type`.
   * @param signal Aborting it sends `$/cancelRequest` and rejects at once.
   *
   * @throws When `signal` is aborted, or the server replies with an error.
   *         For a method the server does not have, the error names the
   *         server and the method.
   */
  async request<P, R>(type: ProtocolRequestType<P, R, unknown, unknown, unknown>, params: RequestParam<P>, signal?: AbortSignal): Promise<R> {
    signal?.throwIfAborted();
    const source = new CancellationTokenSource();
    let cancel = () => {};
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => {
        source.cancel();
        reject(signal!.reason);
      };
    });
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await Promise.race([this.connection.sendRequest(type, params, source.token), aborted]);
    } catch (error) {
      if (error instanceof ResponseError && error.code === ErrorCodes.MethodNotFound) throw new Error(`${this.name} does not support ${type.method}.`);
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
      source.dispose();
    }
  }

  /**
   * Shuts the server down: `shutdown`, then `exit`.
   *
   * @param timeoutMs The time the server has to exit, after which it is killed.
   */
  async stop(timeoutMs: number): Promise<void> {
    if (this.exitReason !== undefined) return;
    const graceful = (async () => {
      await this.connection.sendRequest(ShutdownRequest.type);
      await this.connection.sendNotification(ExitNotification.type);
      await this.exited;
    })();
    // On a timeout or a failed shutdown, kill the server.
    await withTimeout(graceful, timeoutMs, "shutdown timed out").catch(() => {
      if (this.exitReason === undefined) this.process.kill("SIGKILL");
    });
  }
}
