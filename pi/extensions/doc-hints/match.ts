// The triggers that markdown files declare in YAML frontmatter, and matchers
// over them. Frontmatter form: agents/docs/EDITING.md in the dotfiles repo.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parse } from "yaml";
import { splitFrontmatter } from "../../lib/frontmatter.ts";
import { canonical, expandHome } from "../../lib/paths.ts";

export type Kind = "words" | "paths" | "commands";

export interface Trigger {
  /** Absolute path of the doc file. */
  file: string;
  kind: Kind;
  /** The entry as written in the frontmatter. */
  pattern: string;
  /** Whether the entry is a `paths` exclusion (starts with `!`): its file matches no path that it matches. */
  exclude: boolean;
  /** Whether an edit of a matching path needs the file read first. */
  require: boolean;
  /** Whether the doc text, not a pointer to the file, goes to the agent. */
  inject: boolean;
  /**
   * For `words`, matches the entry between non-word characters,
   * case-insensitive unless it has an uppercase letter. For `paths`, matches
   * a whole path (the entry without its `!`). For `commands`, matches the
   * command name.
   */
  regex: RegExp;
}

const KINDS: readonly string[] = ["words", "paths", "commands"];
const NON_WORD = "[^A-Za-z0-9_]";

/**
 * Converts a path pattern to an anchored regular expression: `/**` matches
 * nothing or `/` and any characters, another `**` any characters, `*` and `?`
 * any but `/`, a leading `~/` is the home directory.
 */
function globRegex(glob: string): RegExp {
  const segment = (part: string) =>
    part.split(/([*?])/).map((p) => (p === "*" ? "[^/]*" : p === "?" ? "[^/]" : RegExp.escape(p))).join("");
  const source = expandHome(glob)
    .split("/**")
    .map((part) => part.split("**").map(segment).join(".*"))
    .join("(/.*)?");
  return new RegExp(`^${source}$`);
}

/** Returns the regular expression of the trigger entry `pattern` of `kind` (see {@link Trigger.regex}). */
function triggerRegex(kind: Kind, pattern: string): RegExp {
  if (kind === "paths") return globRegex(pattern);
  if (kind === "words")
    return new RegExp(`(^|${NON_WORD})${RegExp.escape(pattern)}(${NON_WORD}|$)`, /\p{Lu}/u.test(pattern) ? "u" : "iu");
  return new RegExp(RegExp.escape(pattern));
}

const KEYS: readonly string[] = ["triggers", "require", "inject"];

/**
 * Returns the triggers of the markdown file `file`, or none without a
 * frontmatter that has one of the keys `triggers`, `require` or `inject`.
 * Other keys are ignored. Throws, naming `file`, when the frontmatter is not
 * YAML, when these keys are not of the form, or on a body longer than
 * `fileLimit` characters in a file with `inject: true`.
 */
function fileTriggers(file: string, fileLimit: number): Trigger[] {
  const fail = (msg: string): never => {
    throw new Error(`${file}: ${msg}`);
  };
  let split: ReturnType<typeof splitFrontmatter>;
  try {
    split = splitFrontmatter(readFileSync(file, "utf8"));
  } catch (err) {
    return fail((err as Error).message);
  }
  const { frontmatter: text, body } = split;
  if (text === undefined) return [];
  let data: unknown;
  try {
    // The last of duplicate keys wins, as in yq, the Claude Code reader's parser.
    data = parse(text, { uniqueKeys: false });
  } catch (err) {
    fail((err as Error).message.split("\n")[0]);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return [];
  const fm = data as Record<string, unknown>;
  if (!KEYS.some((k) => k in fm)) return [];
  if (fm.require !== undefined && fm.require !== "edit") fail("require is not edit");
  if (fm.inject !== undefined && typeof fm.inject !== "boolean") fail("inject is not true or false");
  const inject = fm.inject === true;
  if (inject && body.length > fileLimit) fail(`body is ${body.length} chars, more than injection.fileLimit (${fileLimit})`);
  const triggers = fm.triggers;
  if (typeof triggers !== "object" || triggers === null || Array.isArray(triggers) || !Object.keys(triggers).length)
    fail("triggers is not a mapping of trigger lists");
  const out: Trigger[] = [];
  for (const [kind, value] of Object.entries(triggers as Record<string, unknown>)) {
    if (!KINDS.includes(kind)) fail(`unknown trigger kind ${kind}`);
    if (!Array.isArray(value) || !value.length || !value.every((v) => typeof v === "string"))
      fail(`triggers.${kind} is not a non-empty list of strings`);
    const entries = (value as string[]).map((pattern) => ({ pattern, exclude: pattern.startsWith("!") }));
    if (kind !== "paths" && entries.some((e) => e.exclude)) fail(`triggers.${kind} has a ! entry`);
    if (entries.every((e) => e.exclude)) fail("triggers.paths has only ! entries");
    for (const { pattern, exclude } of entries) {
      const regex = triggerRegex(kind as Kind, exclude ? pattern.slice(1) : pattern);
      out.push({ file, kind: kind as Kind, pattern, exclude, require: fm.require === "edit", inject, regex });
    }
  }
  return out;
}

/**
 * Lists the directories and `.md` files under `dir`, skipping hidden names,
 * files named `SKILL.md` (pi's skill loader reads their frontmatter) and
 * editing sidecars (`EDITING.md`, `*.editing.md`).
 */
function walk(dir: string): { dirs: string[]; files: string[] } {
  const isDocName = (name: string) =>
    name.endsWith(".md") && name !== "SKILL.md" && name !== "EDITING.md" && !name.endsWith(".editing.md");
  const dirs = [dir];
  const files: string[] = [];
  for (let i = 0; i < dirs.length; i++) {
    for (const entry of readdirSync(dirs[i], { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dirs[i], entry.name);
      if (entry.isDirectory()) dirs.push(path);
      else if (entry.isFile() && isDocName(entry.name)) files.push(path);
    }
  }
  return { dirs, files: files.sort() };
}

const cache = new Map<string, { stamp: string; table: Trigger[] }>();

/**
 * Returns the triggers of the markdown files under `root`, or none when `root`
 * does not exist. Cached per `root` and `fileLimit` until a file or a
 * directory under `root` changes.
 */
function rootTable(root: string, fileLimit: number): Trigger[] {
  if (!existsSync(root)) return [];
  const { dirs, files } = walk(root);
  const stamp = [...dirs, ...files].map((p) => `${p}\0${statSync(p).mtimeMs}`).join("\n");
  const key = `${root}\0${fileLimit}`;
  const hit = cache.get(key);
  if (hit?.stamp === stamp) return hit.table;
  const table = files.flatMap((file) => fileTriggers(file, fileLimit));
  cache.set(key, { stamp, table });
  return table;
}

/**
 * Returns the triggers of every markdown file under the directories `roots`,
 * in the order of `roots`. Files named `SKILL.md`, editing sidecars, hidden
 * names and missing roots are skipped. Throws, naming the file, on a
 * frontmatter not of the form, or a body longer than `fileLimit` characters
 * in a file with `inject: true`.
 */
export function loadTable(roots: string[], fileLimit: number): Trigger[] {
  return roots.flatMap((root) => rootTable(root, fileLimit));
}

/**
 * Returns the first trigger of each file among those of `kind` that pass
 * `test` and are not exclusions. A file with an exclusion that passes `test`
 * has none.
 */
function firstPerFile(table: Trigger[], kind: Kind, test: (t: Trigger) => boolean): Trigger[] {
  const seen = new Set(table.filter((t) => t.kind === kind && t.exclude && test(t)).map((t) => t.file));
  return table.filter((t) => {
    if (t.kind !== kind || t.exclude || seen.has(t.file) || !test(t)) return false;
    seen.add(t.file);
    return true;
  });
}

/** Returns the `words` triggers in `text`, one per file. */
export function matchWords(table: Trigger[], text: string): Trigger[] {
  return firstPerFile(table, "words", (t) => t.regex.test(text));
}

/**
 * Returns the `paths` triggers that match `path` (relative to `cwd`, or `cwd`
 * when empty), one per file: a pattern with `/` against the canonical path,
 * one without against its basename. A file with an exclusion that matches
 * `path` has none.
 */
export function matchPath(table: Trigger[], path: string, cwd: string): Trigger[] {
  const target = canonical(resolve(cwd, path));
  return firstPerFile(table, "paths", (t) => t.regex.test(t.pattern.includes("/") ? target : basename(target)));
}

/**
 * Returns the `paths` triggers whose pattern starts with `~` or `/` and
 * matches the directory `dir` or a path inside it, one per file. A file with
 * an exclusion whose pattern after the `!` starts with `~` or `/` and matches
 * has none.
 */
export function matchCwd(table: Trigger[], dir: string): Trigger[] {
  const target = canonical(dir);
  return firstPerFile(table, "paths", (t) => /^!?[~/]/.test(t.pattern) && t.regex.test(target));
}

/** Returns `command` without heredoc bodies and single-quoted strings. */
function stripLiterals(command: string): string {
  const heredoc = /(^|[^<])<<-?["']?([A-Za-z_][A-Za-z0-9_]*)["']?/;
  const kept: string[] = [];
  let tag: string | undefined;
  for (const line of command.split("\n")) {
    if (tag !== undefined) {
      if (line.trim() === tag) tag = undefined;
      continue;
    }
    tag = heredoc.exec(line)?.[2];
    kept.push(line);
  }
  return kept.join("\n").replace(/\$?'[^']*'/g, "");
}

/**
 * Splits a shell command on newlines and the list and pipe operators, not on
 * the `&` of a redirection. Quoting and subshells are not parsed.
 */
function splitPipeline(command: string): string[] {
  return command
    .replace(/>&/g, ">\x01")
    .replace(/&>/g, "\x01>")
    .split(/[;&|\n]/)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: \x01 is the placeholder of the redirection `&`, as no command holds it.
    .map((s) => s.replace(/\x01/g, "&"));
}

/**
 * Whether the pipeline segment runs `name` as a command: after the segment
 * start, `(`, a backtick or `-c "`, then env assignments and the wrappers env,
 * exec, nice, nohup, time, timeout and script, with an optional directory.
 */
function runsCommand(segment: string, name: RegExp): boolean {
  const assign = String.raw`[A-Za-z_][A-Za-z0-9_]*=\S*\s+`;
  const wrapper = String.raw`(env|exec|nice|nohup|time)\s+(-\S*\s+)*`;
  const wrapperArgs = String.raw`(timeout|script)(\s+\S+)*\s+`;
  const re = new RegExp(String.raw`(^|[(\x60]|-c\s+")\s*(${assign}|${wrapper}|${wrapperArgs})*(\S*/)?${name.source}(\s|[)"\x60]|$)`);
  return re.test(segment);
}

/** Returns the `commands` triggers that the shell command string `command` runs, one per file. */
export function matchCommands(table: Trigger[], command: string): Trigger[] {
  const segments = splitPipeline(stripLiterals(command));
  return firstPerFile(table, "commands", (t) => segments.some((s) => runsCommand(s, t.regex)));
}
