import { extname } from "node:path";

/** A language server of `servers.json`: a subset of Claude Code's `.lsp.json` format. */
export type ServerConfig = {
  name: string;
  command: string;
  args: string[];
  /** Merged over the environment of the pi process. */
  env?: Record<string, string>;
  /** Language ids by file extension, lower-case with a leading dot (`.py`). */
  extensionToLanguage: Record<string, string>;
  /** Sent in `initialize`. */
  initializationOptions?: unknown;
  /** Answers `workspace/configuration`. Also sent once as `workspace/didChangeConfiguration`. */
  settings?: unknown;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads the servers of a parsed `servers.json`.
 *
 * Args:
 *     json: An object of server configurations by server name.
 *
 * Returns:
 *     The servers in the order of the file. `args` is empty where the file has none.
 *
 * Throws:
 *     When `json` is not an object, or a server has no `command`, an invalid
 *     `args` or a missing or empty `extensionToLanguage`. The message names the server.
 */
export function parseServers(json: unknown): ServerConfig[] {
  if (!isObject(json)) throw new Error("servers.json must hold an object of servers by name");
  return Object.entries(json).map(([name, config]) => {
    if (!isObject(config) || typeof config.command !== "string") throw new Error(`server ${name} has no command`);
    const { args = [], extensionToLanguage } = config;
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) throw new Error(`server ${name}: args must be an array of strings`);
    if (!isObject(extensionToLanguage) || Object.keys(extensionToLanguage).length === 0) throw new Error(`server ${name} has an empty extensionToLanguage`);
    return { ...config, name, args, extensionToLanguage } as ServerConfig;
  });
}

/**
 * Returns the first server that handles the extension of `file`. A dotfile
 * such as `.envrc` has no extension, so it matches no server.
 *
 * Args:
 *     servers: The servers to search, in order.
 *     file: A file path.
 *
 * Returns:
 *     The server and the language id of the file, or undefined.
 */
export function serverFor(servers: ServerConfig[], file: string): { server: ServerConfig; languageId: string } | undefined {
  const extension = extname(file).toLowerCase();
  for (const server of servers) {
    const languageId = server.extensionToLanguage[extension];
    if (languageId !== undefined) return { server, languageId };
  }
  return undefined;
}
