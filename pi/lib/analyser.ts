// The call analysis (`call-analysis/`) as a pi extension loads it: with the
// parsers of `pi/dist/`, the user's command data and pi's shell settings.
import { execFile } from "node:child_process";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type ExtensionAPI, getAgentDir, getShellConfig } from "@earendil-works/pi-coding-agent";
import { type Analyser, createAnalyser } from "../call-analysis/index.ts";

/** How long the query of `$path` waits for pi's shell. */
const PATH_QUERY_TIMEOUT_MS = 2000;

/** The directory of `web-tree-sitter.wasm`, `zsh.wasm` and `grammars/`: `pi/dist/`, from the source in `pi/lib/` and from a bundle in `pi/dist/`. */
const WASM_DIR = fileURLToPath(new URL("../dist/", import.meta.url));

/**
 * The path of the user's command data file.
 *
 * @param agentDir pi's agent directory.
 *
 * @returns The absolute path.
 */
export function commandsPath(agentDir: string): string {
  return join(agentDir, "agentic", "commands.json");
}

/**
 * The environment pi gives its shell commands: its own, with pi's bin
 * directory first in `PATH`. A copy of pi's `getShellEnv`
 * (`dist/utils/shell.js`), which pi does not export.
 *
 * @returns The environment.
 */
function shellEnv(): NodeJS.ProcessEnv {
  const binDir = join(getAgentDir(), "bin");
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  const current = process.env[key] ?? "";
  const updated = current.split(delimiter).includes(binDir) ? current : [binDir, current].filter(Boolean).join(delimiter);
  return { ...process.env, [key]: updated };
}

/** The text that the `$path` query prints before the directories, after any output of the shell's startup files. */
const SEARCH_PATH_MARK = "agentic-search-path:";

/** The `$path` query: the mark, then each directory followed by a NUL. */
const SEARCH_PATH_QUERY = `print -rn -- ${SEARCH_PATH_MARK}; for d in "\${path[@]}"; do print -rn -- "\$d"$'\\0'; done`;

/**
 * The directories in the output of the `$path` query.
 *
 * @param stdout The query's output: any text, the mark, then each directory followed by a NUL.
 *
 * @returns The directories in order, empty ones kept; undefined without the mark.
 */
export function searchPathOf(stdout: string): string[] | undefined {
  const at = stdout.indexOf(SEARCH_PATH_MARK);
  if (at < 0) return undefined;
  const list = stdout.slice(at + SEARCH_PATH_MARK.length);
  return list === "" ? [] : list.slice(0, -1).split("\0");
}

/**
 * The `$path` of the shell (zsh) that pi starts for a command, before the
 * command and its prefix: the shell reads its startup files, which may
 * change `PATH`.
 *
 * @param shellPath pi's `shellPath` setting.
 *
 * @returns The directories in order, empty ones kept. Undefined when the shell
 *          does not take its command as an argument, or fails to print
 *          `$path` in time.
 */
async function shellSearchPath(shellPath: string | undefined): Promise<string[] | undefined> {
  try {
    const { shell, args, commandTransport } = getShellConfig(shellPath);
    if ((commandTransport ?? "argv") !== "argv") return undefined;
    // The prefix is not run: the call analysis drops `$path` when the prefix assigns `PATH`.
    const { stdout } = await promisify(execFile)(shell, [...args, SEARCH_PATH_QUERY], {
      env: shellEnv(),
      timeout: PATH_QUERY_TIMEOUT_MS,
      encoding: "utf8",
    });
    return searchPathOf(stdout);
  } catch {
    return undefined;
  }
}

/**
 * Returns a loader of the analyser under pi's current shell settings
 * (`shellPath`, `shellCommandPrefix`). It loads the analyser again when the
 * settings change, and after a load that failed. The analyser gets the
 * `$path` of pi's shell, read at each load.
 *
 * @param pi The extension API.
 *
 * @returns The loader.
 */
export function settingsAnalyser(pi: ExtensionAPI): () => Promise<Analyser> {
  const userCommandsPath = commandsPath(getAgentDir());
  let loaded: { settings: string; promise: Promise<Analyser> } | undefined;
  return () => {
    const { shellPath, shellCommandPrefix } = pi.getSettings();
    const settings = JSON.stringify([shellPath, shellCommandPrefix]);
    if (loaded?.settings !== settings) {
      const promise = shellSearchPath(shellPath).then((searchPath) =>
        createAnalyser({ distDir: WASM_DIR, userCommandsPath, shellPath, shellPrefix: shellCommandPrefix, ...(searchPath ? { searchPath } : {}) }),
      );
      const created = { settings, promise };
      loaded = created;
      created.promise.catch(() => {
        if (loaded === created) loaded = undefined;
      });
    }
    return loaded.promise;
  };
}
