/**
 * The static analysis of tool calls: what a call reads, writes, sends and
 * runs (its effects), and the parts of it that the analysis cannot see (its
 * unknowns). It gives facts, no verdict. A shell command is parsed as zsh and
 * walked (`shell/walk.ts`); its simple commands are described by command
 * data (`commands/`); other tools by `toolEffects`.
 */
import { basename, posix } from "node:path";
import type { Parser } from "web-tree-sitter";
import { fileVersion } from "../lib/file-version.ts";
import { classify, patternHolds } from "./commands/classify.ts";
import bundledCommands from "./commands/commands.json" with { type: "json" };
import { loadCommands } from "./commands/load.ts";
import type { Commands, Pattern } from "./commands/schema.ts";
import { loadPython, loadZsh } from "./shell/parse.ts";
import { nodeFileAccess, READERS, runsCode } from "./shell/readers/index.ts";
import { type Analysis, analyse } from "./shell/walk.ts";
import type { Leaf } from "./shell/words.ts";
import type { Range } from "./unknown.ts";

export { type Commands, EFFECT_KINDS, type EffectKind, NET_MODES, type NetMode, type Pattern, WRITE_MODES, type WriteMode } from "./commands/schema.ts";
export type { Analysis, Cwds, Effect, FileAccess, WalkLeaf } from "./shell/walk.ts";
export { commandsFrom } from "./commands/load.ts";
export { loadPython, loadZsh } from "./shell/parse.ts";
export { leafKey, netTarget } from "./shell/walk.ts";
export type { Leaf, Word } from "./shell/words.ts";
export { nodeFileAccess } from "./shell/readers/index.ts";
export { type Replacement, type ToolEffect, type ToolEffects, toolEffects } from "./tools.ts";
export type { Range, Unknown, UnknownCode } from "./unknown.ts";

/** The analysis of shell commands, with its parsers and command data loaded. */
export type Analyser = {
  /**
   * Analyses a shell command as pi runs it: after the shell prefix, under
   * pi's shell.
   *
   * @param src The command.
   * @param cwd The absolute directory the command starts in; undefined when not known.
   *
   * @returns The analysis of the command, without the prefix's parts; ranges
   *          index the command. Under a shell other than zsh, one
   *          `structure` unknown.
   */
  analyse(src: string, cwd: string | undefined): Analysis;
  /**
   * Whether a pattern of command data holds for a simple command (`patternHolds`).
   *
   * @param leaf The simple command.
   * @param pattern The pattern, with option identifiers without dashes.
   *
   * @returns `every`, `some` or undefined.
   */
  patternHolds(leaf: Leaf, pattern: Pattern): "every" | "some" | undefined;
  /** Why pi's shell is not the one the analysis models (zsh); undefined when it is. */
  readonly shellMismatch: string | undefined;
  /** The errors of the user's command data file, which is then left out. Empty when it loads or is missing. */
  readonly userErrors: readonly string[];
};

/**
 * Loads the parsers and the command data, and returns the analysis of shell
 * commands. The user's command data file is read again when it changes.
 *
 * @param options.distDir The directory with `web-tree-sitter.wasm`, `zsh.wasm` and `grammars/` (`pi/dist/`).
 * @param options.userCommandsPath The user's command data, merged over the bundled data.
 * @param options.shellPath pi's `shellPath` setting.
 * @param options.shellPrefix Code pi runs before every shell command, on its own line (pi's `shellCommandPrefix`).
 * @param options.searchPath The directories of `$path` in pi's shell, in order, where `source` and `.` search. Without it, they search no `$path`.
 *
 * @returns The analyser.
 *
 * @throws When a parser does not load or the bundled command data are not valid.
 */
export async function createAnalyser(options: {
  distDir: string;
  userCommandsPath?: string;
  shellPath?: string;
  shellPrefix?: string;
  searchPath?: readonly string[];
}): Promise<Analyser> {
  const [zsh, python] = await Promise.all([loadZsh(options.distDir), loadPython(options.distDir)]);
  const userPath = options.userCommandsPath;
  let version: string | undefined;
  let loaded: LoadedCommands | undefined;
  const commands = () => {
    const now = userPath === undefined ? "" : fileVersion(userPath);
    if (!loaded || now !== version) {
      loaded = loadCommands(bundledCommands, userPath);
      version = now;
    }
    return loaded;
  };
  commands();
  return analyserOf({ zsh, python }, commands, options);
}

/** Command data, with the errors of the user's file. */
export type LoadedCommands = { commands: Commands; userErrors: readonly string[] };

/**
 * The analyser of loaded parsers and command data (`createAnalyser`).
 *
 * @param parsers The zsh parser, and the python parser that finds the files inline python writes.
 * @param commands Gives the current command data at each use.
 * @param shell pi's `shellPath` and `shellCommandPrefix` settings, and the `$path` of that shell.
 *
 * @returns The analyser.
 */
export function analyserOf(
  parsers: { zsh: Parser; python: Parser },
  commands: () => LoadedCommands,
  shell: { shellPath?: string; shellPrefix?: string; searchPath?: readonly string[] },
): Analyser {
  const shellMismatch = mismatch(shell.shellPath);
  const prefix = shell.shellPrefix ? `${shell.shellPrefix}\n` : "";
  return {
    analyse(src, cwd) {
      if (shellMismatch !== undefined) return { leaves: [], effects: [], unknowns: [{ code: "structure", subject: src, detail: shellMismatch, ...(cwd === undefined ? {} : { cwds: [posix.normalize(cwd)] }) }] };
      const data = commands().commands;
      const analysis = analyse(prefix + src, {
        parser: parsers.zsh,
        classify: (leaf) => classify(leaf, data),
        cwd,
        readers: READERS,
        ...(shell.searchPath ? { searchPath: shell.searchPath } : {}),
        runsCode,
        fs: nodeFileAccess,
        pythonParser: parsers.python,
      });
      return prefix ? withoutPrefix(analysis, Buffer.byteLength(prefix)) : analysis;
    },
    patternHolds: (leaf, pattern) => patternHolds(leaf, pattern, commands().commands),
    shellMismatch,
    get userErrors() {
      return commands().userErrors;
    },
  };
}

/**
 * Why pi's shell is not the one the analysis models.
 *
 * @param shellPath pi's `shellPath` setting.
 *
 * @returns The reason, or undefined when pi runs commands with zsh.
 */
function mismatch(shellPath: string | undefined): string | undefined {
  if (shellPath === undefined || basename(shellPath) !== "zsh") return `pi runs commands with ${shellPath ?? "its default shell"}, and the analysis models zsh`;
  return undefined;
}

/**
 * The analysis of a command that runs after a prefix, as an analysis of the
 * command: ranges move to the command's text, and a range that starts in the
 * prefix starts at 0. The prefix's leaves, unknowns and effects are left
 * out, as the prefix is trusted; leaf indices follow.
 *
 * @param analysis The analysis of the prefix and the command as one source.
 * @param offset The UTF-8 bytes of the prefix, with its line end.
 *
 * @returns The analysis of the command.
 */
function withoutPrefix(analysis: Analysis, offset: number): Analysis {
  const shift = (r: Range): Range => [Math.max(0, r[0] - offset), Math.max(0, r[1] - offset)];
  const index = new Map<number, number>();
  const leaves = analysis.leaves.flatMap((l, i) => {
    if (l.range[0] < offset) return [];
    index.set(i, index.size);
    return [{ ...l, range: shift(l.range) }];
  });
  const leaf = (i: number | undefined) => (i === undefined || !index.has(i) ? {} : { leaf: index.get(i)! });
  return {
    leaves,
    effects: analysis.effects.filter((e) => e.range[0] >= offset).map(({ leaf: i, ...e }) => ({ ...e, range: shift(e.range), ...leaf(i) })),
    unknowns: analysis.unknowns
      .filter((u) => !u.range || u.range[1] > offset)
      .map(({ leaf: i, ...u }) => ({ ...u, ...(u.range ? { range: shift(u.range) } : {}), ...leaf(i) })),
  };
}
