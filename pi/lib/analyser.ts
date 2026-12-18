// The call analysis (`call-analysis/`) as a pi extension loads it: with the
// parsers of `pi/dist/`, the user's command data and pi's shell settings.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { type Analyser, createAnalyser } from "../call-analysis/index.ts";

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
 * Returns a loader of the analyser under pi's current shell settings
 * (`shellPath`, `shellCommandPrefix`). It loads the analyser again when the
 * settings change, and after a load that failed.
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
      const created = { settings, promise: createAnalyser({ distDir: WASM_DIR, userCommandsPath, shellPath, shellPrefix: shellCommandPrefix }) };
      loaded = created;
      created.promise.catch(() => {
        if (loaded === created) loaded = undefined;
      });
    }
    return loaded.promise;
  };
}
