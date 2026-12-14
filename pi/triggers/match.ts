// The triggers that markdown files declare in YAML frontmatter and topic
// directories in a `triggers.yaml`, and matchers over them. Form of both:
// agents/docs/EDITING.md in the dotfiles repo.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { walkDir } from "../lib/dir-walk.ts";
import { splitFrontmatter } from "../lib/frontmatter.ts";
import { canonical, expandHome } from "../lib/paths.ts";
import { writeAtomic } from "../lib/write-atomic.ts";

export type Kind = "prompt" | "content" | "paths" | "commands";
/** The kinds whose entries match text (see {@link Trigger.regex}). */
export type TextKind = "prompt" | "content";

/** A disk cache of trigger tables. */
export interface DiskCache {
  dir: string;
  /** Called with the error of a failed write. */
  onError: (err: Error) => void;
}

/** A directory whose markdown files can declare triggers. */
export interface Root {
  dir: string;
  /** The directory that relative `paths` entries of its files resolve against. Without it, such an entry matches nothing. */
  base?: string;
}

export interface Trigger {
  /** Canonical path of the file. */
  file: string;
  /** Whether the file is a topic file (`triggers.yaml`), whose topic is its directory. */
  topic: boolean;
  /** For a `SKILL.md`, the skill name: its frontmatter `name`, else the name of its directory. */
  skill?: string;
  kind: Kind;
  /** The entry as written in the frontmatter. */
  pattern: string;
  /**
   * For `paths`, the entry without its `!`, with a relative entry joined to
   * the base of its root, `~/` expanded, and symlinks resolved in the
   * directories before the first wildcard. For the other kinds, `pattern`.
   */
  resolved: string;
  /** Whether the entry is a `paths` exclusion (starts with `!`): its file matches no path that it matches. */
  exclude: boolean;
  /** Whether an edit of a matching path, or whose new text matches, needs the file read first. */
  require: boolean;
  /** Whether `require` holds for paths under /tmp too. */
  scratch: boolean;
  /** Whether the file text, not a pointer to the file, goes to the agent. */
  inject: boolean;
  /**
   * For `prompt` and `content`, matches the entry between non-word
   * characters, case-insensitive unless it has an uppercase letter. For
   * `paths`, matches a whole path (`resolved`). For `commands`, matches the
   * command name.
   */
  regex: RegExp;
}

const KINDS: readonly string[] = ["prompt", "content", "paths", "commands"];
/** The name of each kind in a pointer line. */
const LABELS: Record<Kind, string> = { prompt: "prompt", content: "content", paths: "path", commands: "command" };
const NON_WORD = "[^A-Za-z0-9_]";

/**
 * Converts a path pattern to an anchored regular expression: `/**` matches
 * nothing or `/` and any characters, another `**` any characters, `*` and `?`
 * any but `/`.
 */
function globRegex(glob: string): RegExp {
  const segment = (part: string) =>
    part.split(/([*?])/).map((p) => (p === "*" ? "[^/]*" : p === "?" ? "[^/]" : RegExp.escape(p))).join("");
  const source = glob
    .split("/**")
    .map((part) => part.split("**").map(segment).join(".*"))
    .join("(/.*)?");
  return new RegExp(`^${source}$`);
}

/**
 * Returns the path pattern `glob` with `~/` expanded and, for an absolute
 * pattern, the part before the last `/` ahead of the first wildcard (or of
 * the last name, without a wildcard) canonical, so that a pattern through a
 * symlinked directory matches canonical paths.
 */
function canonicalGlob(glob: string): string {
  const path = expandHome(glob);
  if (!path.startsWith("/")) return path;
  const wildcard = path.search(/[*?]/);
  const cut = path.lastIndexOf("/", wildcard < 0 ? path.length - 1 : wildcard);
  return cut > 0 ? canonical(path.slice(0, cut)) + path.slice(cut) : path;
}

/**
 * Whether the `paths` entry `glob` (without `!`) is relative, as in
 * gitignore: it starts with `./`, or has a `/` before its last character and
 * does not start with `/`, `~/` or `**`.
 */
function isRelative(glob: string): boolean {
  return glob.startsWith("./") || (/\/./.test(glob) && !/^(\/|~\/|\*\*)/.test(glob));
}

/** Returns the regular expression of the trigger entry `resolved` of `kind` (see {@link Trigger.regex}). */
function triggerRegex(kind: Kind, resolved: string): RegExp {
  if (kind === "paths") return globRegex(resolved);
  if (kind === "prompt" || kind === "content")
    return new RegExp(`(^|${NON_WORD})${RegExp.escape(resolved)}(${NON_WORD}|$)`, /\p{Lu}/u.test(resolved) ? "u" : "iu");
  return new RegExp(RegExp.escape(resolved));
}

const KEYS: readonly string[] = ["triggers", "require", "inject", "scratch"];
/** The name of the file that holds the triggers of a topic: the directory that holds the file. */
export const TOPIC_FILE = "triggers.yaml";

/** A trigger entry of a file, without the keys that apply to the whole file. */
type TriggerEntry = Pick<Trigger, "kind" | "pattern" | "resolved" | "exclude" | "regex">;

/** Throws an error with the message `msg` that names `file`. */
function fail(file: string, msg: string): never {
  throw new Error(`${file}: ${msg}`);
}

/**
 * Returns the YAML value of `text`; of duplicate keys the last wins, as in yq.
 *
 * @param file The file that `text` is from.
 * @param text YAML.
 *
 * @throws {Error} Naming `file`, with the first line of the parse error, when `text` is not YAML.
 */
function parseYaml(file: string, text: string): unknown {
  try {
    return parse(text, { uniqueKeys: false });
  } catch (err) {
    return fail(file, (err as Error).message.split("\n")[0]);
  }
}

/**
 * Returns the entries of the trigger mapping `triggers`: kind to a non-empty
 * list of strings.
 *
 * @param file The canonical path of the file that holds the mapping, for errors.
 * @param triggers The mapping.
 * @param base The canonical directory that relative `paths` entries resolve
 *             against. Without it, they are left out.
 *
 * @throws {Error} Naming `file`, when `triggers` is not of the form.
 */
function parseTriggers(file: string, triggers: unknown, base: string | undefined): TriggerEntry[] {
  if (typeof triggers !== "object" || triggers === null || Array.isArray(triggers) || !Object.keys(triggers).length)
    fail(file, "triggers is not a mapping of trigger lists");
  const out: TriggerEntry[] = [];
  for (const [kind, value] of Object.entries(triggers as Record<string, unknown>)) {
    if (!KINDS.includes(kind)) fail(file, `unknown trigger kind ${kind}`);
    if (!Array.isArray(value) || !value.length || !value.every((v) => typeof v === "string"))
      fail(file, `triggers.${kind} is not a non-empty list of strings`);
    const entries = (value as string[]).map((pattern) => ({ pattern, exclude: pattern.startsWith("!") }));
    if (kind !== "paths" && entries.some((e) => e.exclude)) fail(file, `triggers.${kind} has a ! entry`);
    if (entries.every((e) => e.exclude)) fail(file, "triggers.paths has only ! entries");
    for (const { pattern, exclude } of entries) {
      let resolved = pattern;
      if (kind === "paths") {
        const glob = exclude ? pattern.slice(1) : pattern;
        if (isRelative(glob) && base === undefined) continue;
        resolved = canonicalGlob(isRelative(glob) ? join(base as string, glob) : glob);
      }
      out.push({ kind: kind as Kind, pattern, resolved, exclude, regex: triggerRegex(kind as Kind, resolved) });
    }
  }
  return out;
}

/**
 * Returns the triggers of the topic file `file`, a `triggers.yaml`: a trigger
 * mapping (see {@link parseTriggers}) without other keys.
 *
 * @param file The canonical path of the file.
 * @param base The canonical directory that relative `paths` entries resolve
 *             against. Without it, they are left out.
 *
 * @throws {Error} Naming `file`, when it is not YAML or not of the form.
 */
function topicTriggers(file: string, base: string | undefined): Trigger[] {
  return parseTriggers(file, parseYaml(file, readFileSync(file, "utf8")), base).map((entry) => ({
    file,
    topic: true,
    ...entry,
    require: false,
    scratch: false,
    inject: false,
  }));
}

/**
 * Returns the triggers of the markdown file `file`, or none without a
 * frontmatter that has one of the keys `triggers`, `require`, `inject` or
 * `scratch`. Other keys are ignored.
 *
 * @param file The canonical path of the file.
 * @param fileLimit The size limit of the body of an `inject` file, in characters.
 * @param base The canonical directory that relative `paths` entries resolve
 *             against. Without it, they are left out.
 *
 * @throws {Error} Naming `file`, when the frontmatter is not YAML, when these
 *                 keys are not of the form, or on a body longer than
 *                 `fileLimit` in a file with `inject: true`.
 */
function fileTriggers(file: string, fileLimit: number, base: string | undefined): Trigger[] {
  let split: ReturnType<typeof splitFrontmatter>;
  try {
    split = splitFrontmatter(readFileSync(file, "utf8"));
  } catch (err) {
    return fail(file, (err as Error).message);
  }
  const { frontmatter: text, body } = split;
  if (text === undefined) return [];
  const data = parseYaml(file, text);
  if (typeof data !== "object" || data === null || Array.isArray(data)) return [];
  const fm = data as Record<string, unknown>;
  if (!KEYS.some((k) => k in fm)) return [];
  if (fm.require !== undefined && fm.require !== "edit") fail(file, "require is not edit");
  if (fm.inject !== undefined && typeof fm.inject !== "boolean") fail(file, "inject is not true or false");
  if (fm.scratch !== undefined && typeof fm.scratch !== "boolean") fail(file, "scratch is not true or false");
  const inject = fm.inject === true;
  if (inject && body.length > fileLimit) fail(file, `body is ${body.length} chars, more than injection.fileLimit (${fileLimit})`);
  const skill = basename(file) === "SKILL.md" ? (typeof fm.name === "string" ? fm.name : basename(dirname(file))) : undefined;
  return parseTriggers(file, fm.triggers, base).map((entry) => ({
    file,
    topic: false,
    ...(skill === undefined ? {} : { skill }),
    ...entry,
    require: fm.require === "edit",
    scratch: fm.scratch === true,
    inject,
  }));
}

/** Whether a file of the name is an editing sidecar (`EDITING.md`, `*.editing.md`): notes for the editors of its directory, never a trigger file. */
export function isEditingSidecar(name: string): boolean {
  return name === "EDITING.md" || name.endsWith(".editing.md");
}

/** Whether a file of the name can hold triggers: a topic file, or a `.md` file other than an editing sidecar. */
function isTriggerFileName(name: string): boolean {
  return name === TOPIC_FILE || (name.endsWith(".md") && !isEditingSidecar(name));
}

/** A trigger table with the stamp of the files it was built from. */
interface Cached {
  stamp: string;
  table: Trigger[];
}

const memory = new Map<string, Cached>();

/** Returns the disk cache entry in `file`, or undefined when it is missing or not a cache entry. */
function readCache(file: string): Cached | undefined {
  try {
    const { stamp, table } = JSON.parse(readFileSync(file, "utf8")) as { stamp: string; table: (Trigger & { regex: { source: string; flags: string } })[] };
    return { stamp, table: table.map((t) => ({ ...t, regex: new RegExp(t.regex.source, t.regex.flags) })) };
  } catch {
    return undefined;
  }
}

/**
 * Returns the triggers of the trigger files under the root, or none when its
 * directory does not exist. Cached in memory, and in `cache` when given,
 * per directory, base and `fileLimit`, until a file or a directory under the
 * root, or the code of this module (its file, or the bundle that holds it),
 * changes.
 *
 * @param root The root, with a canonical directory and base.
 * @param fileLimit The size limit of the body of an `inject` file, in characters.
 * @param cache The disk cache: its directory, and what to call on an error of
 *              a write, after which the table is still returned.
 */
async function rootTable(root: Root, fileLimit: number, cache: DiskCache | undefined): Promise<Trigger[]> {
  if (!existsSync(root.dir)) return [];
  const { dirs, files } = walkDir(root.dir, isTriggerFileName);
  const stamp = createHash("sha1")
    .update([...dirs, ...files].map((p) => `${p}\0${statSync(p).mtimeMs}`).join("\n"))
    .digest("hex");
  const key = `${root.dir}\0${root.base ?? ""}\0${fileLimit}\0${statSync(fileURLToPath(import.meta.url)).mtimeMs}`;
  const cacheFile = cache && join(cache.dir, `${createHash("sha1").update(key).digest("hex")}.json`);
  const hit = memory.get(key) ?? (cacheFile ? readCache(cacheFile) : undefined);
  if (hit?.stamp === stamp) {
    memory.set(key, hit);
    return hit.table;
  }
  const table = [...new Set(files.map(canonical))].flatMap((file) =>
    basename(file) === TOPIC_FILE ? topicTriggers(file, root.base) : fileTriggers(file, fileLimit, root.base),
  );
  memory.set(key, { stamp, table });
  if (cacheFile) {
    const stored = table.map((t) => ({ ...t, regex: { source: t.regex.source, flags: t.regex.flags } }));
    try {
      await writeAtomic(cacheFile, JSON.stringify({ stamp, table: stored }));
    } catch (err) {
      cache?.onError(err as Error);
    }
  }
  return table;
}

/**
 * Returns the triggers of every markdown file and topic file (`triggers.yaml`)
 * under the directories of `roots`, in root order. Roots with the same
 * canonical directory count once, with the base of the first. Editing
 * sidecars, hidden names and missing directories are skipped.
 *
 * @param roots The directories, and the bases of their relative `paths` entries.
 * @param fileLimit The size limit of the body of an `inject` file, in characters.
 * @param cache A disk cache of the tables, kept across processes: its
 *              directory, and what to call on an error of a write, which does
 *              not stop the load.
 *
 * @throws {Error} Naming the file, on a frontmatter or topic file not of the
 *                 form, or a body longer than `fileLimit` in a file with
 *                 `inject: true`.
 */
export async function loadTable(roots: Root[], fileLimit: number, cache?: DiskCache): Promise<Trigger[]> {
  const unique = new Map<string, Root>();
  for (const { dir, base } of roots) {
    const real = canonical(dir);
    if (!unique.has(real)) unique.set(real, { dir: real, base: base === undefined ? undefined : canonical(base) });
  }
  const tables = await Promise.all([...unique.values()].map((root) => rootTable(root, fileLimit, cache)));
  return tables.flat();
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

/**
 * Returns the triggers of `kind` in `text`, one per file.
 *
 * @param table The triggers.
 * @param kind `prompt` for the text that the user typed, `content` for the
 *             text that an edit or write adds.
 * @param text The text.
 */
export function matchText(table: Trigger[], kind: TextKind, text: string): Trigger[] {
  return firstPerFile(table, kind, (t) => t.regex.test(text));
}

/** Returns `matched <kind> "<entry>"` for `t`: its kind in the singular and its entry as written. */
export function matchedText(t: Trigger): string {
  return `matched ${LABELS[t.kind]} "${t.pattern}"`;
}

/**
 * Returns the `paths` triggers that match `path`, one per file: a resolved
 * pattern with `/` against `path`, one without against its basename. A file
 * with an exclusion that matches `path` has none.
 *
 * @param table The triggers.
 * @param path A canonical absolute path.
 */
export function matchPath(table: Trigger[], path: string): Trigger[] {
  return firstPerFile(table, "paths", (t) => t.regex.test(t.resolved.includes("/") ? path : basename(path)));
}

/**
 * Returns the `paths` triggers whose resolved pattern is absolute (written
 * with `~`, `/`, or relative to a base) and matches the directory `dir` or a
 * path inside it, one per file. A file with such an exclusion that matches
 * has none.
 *
 * @param table The triggers.
 * @param dir A canonical absolute directory.
 */
export function matchCwd(table: Trigger[], dir: string): Trigger[] {
  return firstPerFile(table, "paths", (t) => t.resolved.startsWith("/") && t.regex.test(dir));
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
