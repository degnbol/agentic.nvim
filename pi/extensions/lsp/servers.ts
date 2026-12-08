import { extname } from "node:path";
import { rootOf } from "./roots.ts";

/**
 * A language server of `servers.json`: general server metadata, exported from
 * the Neovim config. The keys it shares with Claude Code's `.lsp.json` have
 * the same meaning.
 */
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
  /** Neovim's `root_markers`: priority levels, highest first. A level is a name, or a list of names. */
  rootMarkers?: (string | string[])[];
  /** True when Neovim's config finds the root with a function, which `servers.json` cannot hold. */
  rootDirFunction?: boolean;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads the servers of a parsed `servers.json`.
 *
 * @param json An object of server configurations by server name.
 *
 * @returns The servers in the order of the file. `args` is empty where the file has none.
 *
 * @throws When `json` is not an object, or a server has no `command`, an invalid
 *         `args`, a missing or empty `extensionToLanguage`, an invalid
 *         `rootMarkers` or a `rootDirFunction` that is not a boolean. The
 *         message names the server.
 */
export function parseServers(json: unknown): ServerConfig[] {
  if (!isObject(json)) throw new Error("servers.json must hold an object of servers by name");
  return Object.entries(json).map(([name, config]) => {
    if (!isObject(config) || typeof config.command !== "string") throw new Error(`server ${name} has no command`);
    const { args = [], extensionToLanguage } = config;
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) throw new Error(`server ${name}: args must be an array of strings`);
    if (!isObject(extensionToLanguage) || Object.keys(extensionToLanguage).length === 0) throw new Error(`server ${name} has an empty extensionToLanguage`);
    const isNames = (level: unknown) => typeof level === "string" || (Array.isArray(level) && level.every((name) => typeof name === "string"));
    if (config.rootMarkers !== undefined && !(Array.isArray(config.rootMarkers) && config.rootMarkers.every(isNames))) {
      throw new Error(`server ${name}: rootMarkers must be an array of names and arrays of names`);
    }
    if (config.rootDirFunction !== undefined && typeof config.rootDirFunction !== "boolean") throw new Error(`server ${name}: rootDirFunction must be a boolean`);
    return { ...config, name, args, extensionToLanguage } as ServerConfig;
  });
}

/**
 * Returns the root directory of a server for a file: the root that its
 * `rootMarkers` give, for every server. With no marker found, a server with
 * `rootDirFunction` is rooted at `cwd`, as ts_ls's function falls back to
 * Neovim's cwd; any other server has no root.
 *
 * @param server The server.
 * @param file An absolute path.
 * @param cwd The directory of the session.
 *
 * @returns The root directory, or undefined for no root.
 */
export function serverRoot(server: ServerConfig, file: string, cwd: string): string | undefined {
  return rootOf(file, server.rootMarkers ?? []) ?? (server.rootDirFunction ? cwd : undefined);
}

/**
 * Returns the first server that handles the extension of `file`. A dotfile
 * such as `.envrc` has no extension, so it matches no server.
 *
 * @param servers The servers to search, in order.
 * @param file A file path.
 *
 * @returns The server and the language id of the file, or undefined.
 */
export function serverFor(servers: ServerConfig[], file: string): { server: ServerConfig; languageId: string } | undefined {
  const extension = extname(file).toLowerCase();
  for (const server of servers) {
    const languageId = server.extensionToLanguage[extension];
    if (languageId !== undefined) return { server, languageId };
  }
  return undefined;
}
