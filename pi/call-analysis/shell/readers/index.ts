import { spawnSync } from "node:child_process";
import { closeSync, fstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { posix } from "node:path";
import type { RunsItem } from "../../commands/schema.ts";
import { isSafeVarName, SHELL_C_COMMANDS, scriptFileSource } from "../special.ts";
import { type FileAccess, MAX_READ_BYTES } from "../walk.ts";
import type { Word } from "../words.ts";
import { keyPaths } from "./config-keys.ts";
import { isSupportedJust, recipeCommands as justCommands } from "./just.ts";
import { builtinPatterns, type PatternRule, recipeCommands as makeCommands } from "./make.ts";
import type { Code, ReadFile, Reader } from "./types.ts";

/** How long a reader waits for a subprocess. */
const SUBPROCESS_TIMEOUT_MS = 2000;

/** The bytes of a regular file of at most `MAX_READ_BYTES`, or undefined. */
function readRegularFile(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_READ_BYTES) return undefined;
    const buf = Buffer.alloc(st.size);
    const n = readSync(fd, buf, 0, st.size, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** File access through `node:fs`. */
export const nodeFileAccess: FileAccess = {
  realpath: (path) => {
    try {
      return realpathSync(path);
    } catch {
      return undefined;
    }
  },
  exists: (path) => statSync(path, { throwIfNoEntry: false }) !== undefined,
  readFile: readRegularFile,
  isDirectory: (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false,
  isFile: (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false,
  readdir: (path) => {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  },
};

/** Runs a command and waits at most `SUBPROCESS_TIMEOUT_MS`. Undefined when it does not start or does not end in time. */
function run(cmd: string, args: string[], cwd?: string): { status: number | null; stdout: string; stderr: string } | undefined {
  const result = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: SUBPROCESS_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) return undefined;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Whether any word is not static, an option, or a `NAME=value` assignment. */
const hasUnreadWord = (words: readonly Word[]) => words.some((w) => w.knowledge !== "static" || w.text.startsWith("-") || w.text.includes("="));

/**
 * The first file of a name in a list of directories, as `read` sees the files.
 *
 * @param name The file name, without a slash.
 * @param dirs The directories in search order. A relative or empty one is
 *             relative to `cwd`.
 * @param cwd The absolute directory that relative dirs are relative to, or
 *            undefined when not known.
 * @param read The file reader.
 *
 * @returns The absolute path of the file. Undefined when no directory holds
 *          it, or a directory before the one that holds it is relative with
 *          no cwd or may hold a file of unknown bytes.
 */
function searchFile(name: string, dirs: readonly string[], cwd: string | undefined, read: ReadFile): string | undefined {
  for (const dir of dirs) {
    if (!dir.startsWith("/") && cwd === undefined) return undefined;
    const path = posix.join(dir.startsWith("/") ? dir : posix.join(cwd!, dir), name);
    const bytes = read(path);
    if (bytes === false) return undefined;
    if (bytes !== undefined) return path;
  }
  return undefined;
}

/**
 * A reader for a shell that runs a script file, or for `source`/`.`: the
 * file's text as one command, in the command's cwd. A `source`/`.` operand
 * without a slash is searched as zsh searches it (zshbuiltins(1)): `source`
 * in the cwd, then in `$path`; `.` only in `$path`. A `source`d file with a
 * sibling `<path>.zwc` declines: zsh runs the compiled file.
 */
function shellReader(name: string): Reader {
  const isSource = name === "source" || name === ".";
  return (words, cwd, read, _memo, searchPath) => {
    const operand = scriptFileSource(name, words);
    if (operand === undefined) return undefined;
    let path: string | undefined;
    if (isSource && !operand.includes("/")) path = searchFile(operand, name === "source" ? [".", ...searchPath] : searchPath, cwd, read);
    else if (operand.startsWith("/")) path = posix.normalize(operand);
    else if (cwd !== undefined) path = posix.join(cwd, operand);
    if (path === undefined) return undefined;
    if (isSource && read(`${path}.zwc`) !== undefined) return undefined;
    const text = read(path);
    return typeof text === "string" ? { dir: cwd, commands: [text] } : undefined;
  };
}

/** The built-in pattern rules of the `make` on `PATH`, read once. */
let makeBuiltins: PatternRule[] | undefined;

/** GNU make's makefile names, in the order it looks for them. */
const MAKEFILE_NAMES = ["GNUmakefile", "makefile", "Makefile"];

/** The commands GNU make runs for its targets, from the makefile it picks in `cwd`. */
const makeReader: Reader = (words, cwd, read) => {
  if (cwd === undefined || hasUnreadWord(words)) return undefined;
  for (const name of MAKEFILE_NAMES) {
    const text = read(posix.join(cwd, name));
    if (text === undefined) continue;
    if (text === false) return undefined;
    if (!makeBuiltins) {
      const dump = run("make", ["-p", "-f", "/dev/null"]);
      if (!dump?.stdout) return undefined;
      makeBuiltins = builtinPatterns(dump.stdout);
    }
    const commands = makeCommands(
      text,
      words.map((w) => w.text),
      makeBuiltins,
      // A file of unknown bytes may exist.
      (path) => read(posix.join(cwd, path)) !== undefined,
      name,
      isSafeVarName,
    );
    return commands ? { dir: cwd, commands } : undefined;
  }
  return undefined;
};

/**
 * Whether a justfile may hold text that the dump does not show as written: an
 * `import`, or a shell-expanded `x'…'` string.
 */
const justfileHidesText = (text: string) => /(?<![\w])x['"]/.test(text) || /(^|\n)\s*import[\s?]/.test(text);

/**
 * The commands `just` runs for its recipes, from its own parse of the
 * justfile that `cwd` finds. Declines when the bytes `read` gives differ from
 * disk, as `just` reads the disk itself, for a `just` that
 * {@link isSupportedJust} does not support, and when `just --dry-run` lists
 * other commands, as a `just` release can run recipes differently than its dump
 * shows. The dry run runs no code: the commands are read only from a justfile
 * whose assignments are literals and whose `dry-run` setting is `all`.
 */
const justReader: Reader = (words, cwd, read, memo) => {
  if (cwd === undefined || hasUnreadWord(words)) return undefined;
  const versionKey = "just\0--version";
  if (!memo.has(versionKey)) {
    const version = run("just", ["--version"])?.stdout;
    memo.set(versionKey, version !== undefined && isSupportedJust(version));
  }
  if (memo.get(versionKey) !== true) return undefined;
  const key = `just\0${cwd}`;
  if (!memo.has(key)) {
    const result = run("just", ["--dump", "--dump-format", "json"], cwd);
    let dump: unknown;
    try {
      dump = result?.status === 0 ? JSON.parse(result.stdout) : undefined;
    } catch {
      dump = undefined;
    }
    memo.set(key, dump);
  }
  const dump = memo.get(key) as { source?: unknown } | undefined;
  const source = dump?.source;
  if (typeof source !== "string") return undefined;
  const text = readRegularFile(source);
  if (text === undefined || read(source) !== text || justfileHidesText(text)) return undefined;
  const names = words.map((w) => w.text);
  const commands = justCommands(dump, names);
  if (!commands) return undefined;
  const dryRun = run("just", ["--dry-run", "--color", "never", ...names], cwd);
  if (dryRun?.status !== 0 || dryRun.stderr !== commands.map((c) => `${c}\n`).join("")) return undefined;
  return { dir: posix.dirname(source), commands } satisfies Code;
};

/** The reader of each command name that runs code it reads. */
export const READERS: ReadonlyMap<string, Reader> = new Map<string, Reader>([
  ["make", makeReader],
  ["just", justReader],
  ...[...SHELL_C_COMMANDS, "source", "."].map((n): [string, Reader] => [n, shellReader(n)]),
]);

/** A RegExp for a file glob: `*`, `?` and `{a,b}`, case-insensitive. */
function globRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end < 0) re += "\\{";
      else {
        re += `(?:${glob
          .slice(i + 1, end)
          .split(",")
          .map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join("|")})`;
        i = end;
      }
    } else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "is");
}

/** Whether a key path is at or below one of the dotted prefixes; `*` matches one segment. */
function underAny(keyPath: readonly string[], prefixes: readonly string[]): boolean {
  const dotted = `${keyPath.join(".")}.`;
  return prefixes.some((prefix) => {
    const pattern = `${prefix}.`
      .split("*")
      .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^.]+");
    return new RegExp(`^${pattern}`, "s").test(dotted);
  });
}

/** Whether a config file's content makes an item match. A file that cannot be read or parsed matches. */
function fileMatches(item: RunsItem, path: string, fs: FileAccess): boolean {
  if (!item.keys && !item.except_keys) return true;
  const text = fs.readFile(path);
  const paths = text === undefined || !item.format ? undefined : keyPaths(text, item.format);
  if (!paths) return true;
  return paths.some((p) => (item.keys !== undefined && underAny(p, item.keys)) || (item.except_keys !== undefined && !underAny(p, item.except_keys)));
}

/** The files that are not directories which a glob relative to `dir` names. Only its last segment may hold glob syntax. */
function globFiles(dir: string, glob: string, fs: FileAccess): string[] {
  const search = posix.join(dir, posix.dirname(glob));
  const re = globRegExp(posix.basename(glob));
  return fs
    .readdir(search)
    .filter((name) => re.test(name))
    .map((name) => posix.join(search, name))
    .filter((path) => !fs.isDirectory(path));
}

/**
 * The directory an item's path is relative to: the cwd, or for an `operand`
 * anchor the one static operand that is a directory. Undefined when an
 * argument is not static, or when there are no directory operands or several.
 */
function anchorDir(item: RunsItem, words: readonly Word[], cwd: string, fs: FileAccess): string | undefined {
  if (item.anchor !== "operand") return cwd;
  const dirs: string[] = [];
  for (const w of words) {
    if (w.knowledge !== "static") return undefined;
    if (w.text.startsWith("-")) continue;
    const path = w.text.startsWith("/") ? w.text : posix.join(cwd, w.text);
    if (fs.isDirectory(path)) dirs.push(path);
  }
  return dirs.length === 1 ? dirs[0] : undefined;
}

/**
 * Whether a command may load code from a config file that one of `items`
 * matches, as `fs` shows the files. An item whose anchor is not known
 * matches.
 *
 * @param items The `runs` items of the command's entry.
 * @param words The words after the command name.
 * @param cwd The absolute directory the command runs in.
 * @param fs The files the command sees.
 *
 * @returns True when a config file may make the command run code.
 */
export function runsCode(items: readonly RunsItem[], words: readonly Word[], cwd: string, fs: FileAccess): boolean {
  return items.some((item) => {
    const anchor = anchorDir(item, words, cwd, fs);
    if (anchor === undefined) return true;
    const dirs = [anchor];
    for (let d = anchor; item.up && d !== "/"; ) {
      d = posix.dirname(d);
      dirs.push(d);
    }
    return dirs.some((dir) => globFiles(dir, item.path, fs).some((path) => fileMatches(item, path, fs)));
  });
}
