// The triggers that markdown files declare in YAML frontmatter, topic
// directories in a `triggers.yaml`, and guidance files by their place beside
// their targets, and matchers over them. Form of all three:
// pi/triggers/README.md.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { walkDir } from "../lib/dir-walk.ts";
import { splitFrontmatter } from "../lib/frontmatter.ts";
import { canonical, expandHome } from "../lib/paths.ts";
import { writeAtomic } from "../lib/write-atomic.ts";

/** The match lists, by what their entries match. */
const KINDS = ["prompt", "content", "path", "command"] as const;
export type Kind = (typeof KINDS)[number];
/** The kinds whose entries match text (see {@link Trigger.regex}). */
export type TextKind = "prompt" | "content";

/** The events that a match comes from. */
const EVENTS = ["cwd", "prompt", "search", "read", "edit", "create", "rewrite", "delete", "command"] as const;
export type EventName = (typeof EVENTS)[number];
/** The action lists: what the agent gets for a match of an event that the list names. */
const ACTIONS = ["hint", "inject", "required", "none"] as const;
export type Action = (typeof ACTIONS)[number];

/** The name of a guidance file that covers its directory tree. */
export const DIR_GUIDANCE = ".agents.md";

/**
 * Whether a file of the name is a guidance file beside its target:
 * `.agents.md`, or `.<s>.agents.md`.
 */
export function isGuidanceFile(name: string): boolean {
  return name.startsWith(".") && name.endsWith(DIR_GUIDANCE);
}

/** A disk cache of trigger tables. */
export interface DiskCache {
  dir: string;
  /** Called with the error of a failed write. */
  onError: (err: Error) => void;
}

/** A directory whose markdown files can declare triggers. */
export interface Root {
  dir: string;
  /** The directory that relative `path` entries of its files resolve against. Without it, such an entry matches nothing. */
  base?: string;
}

export interface Trigger {
  /** Canonical path of the file. */
  file: string;
  /** Whether the file is a topic file (`triggers.yaml`), whose topic is its directory. */
  topic: boolean;
  /** For a `SKILL.md`, the skill name: its frontmatter `name`, else the name of its directory. */
  skill?: string;
  /**
   * The match lists that the file declares, including a `path` list whose
   * relative entries were dropped for lack of a base.
   */
  lists: Kind[];
  kind: Kind;
  /**
   * The entry as written in the frontmatter. For a guidance file beside its
   * target, a pattern of its targets relative to its directory.
   */
  pattern: string;
  /**
   * For `path`, the entry without its `!`, with a relative entry joined to
   * the base of its root, `~/` expanded, and symlinks resolved in the
   * directories before the first wildcard. For the other kinds, `pattern`.
   */
  resolved: string;
  /** Whether the entry is a `path` exclusion (starts with `!`): its file matches no path that it matches. */
  exclude: boolean;
  /** The action of the file for each event. */
  actions: Record<EventName, Action>;
  /** Whether `required` holds for paths under /tmp too. */
  scratch: boolean;
  /**
   * Whether `inject` and `required` give the file's text, else a pointer to
   * it: the body is at most `injection.fileLimit` characters, and the file is
   * no `SKILL.md` (a skill is loaded, not injected).
   */
  injectable: boolean;
  /**
   * For `prompt` and `content`, matches the entry between non-word
   * characters, case-insensitive unless it has an uppercase letter. For
   * `path`, matches a whole path (`resolved`). For `command`, matches the
   * command name.
   */
  regex: RegExp;
}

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
 * Whether the `path` entry `glob` (without `!`) is relative, as in
 * gitignore: it starts with `./`, or has a `/` before its last character and
 * does not start with `/`, `~/` or `**`.
 */
function isRelative(glob: string): boolean {
  return glob.startsWith("./") || (/\/./.test(glob) && !/^(\/|~\/|\*\*)/.test(glob));
}

/** Returns the regular expression of the trigger entry `resolved` of `kind` (see {@link Trigger.regex}). */
function triggerRegex(kind: Kind, resolved: string): RegExp {
  if (kind === "path") return globRegex(resolved);
  if (kind === "prompt" || kind === "content")
    return new RegExp(`(^|${NON_WORD})${RegExp.escape(resolved)}(${NON_WORD}|$)`, /\p{Lu}/u.test(resolved) ? "u" : "iu");
  return new RegExp(RegExp.escape(resolved));
}

/** The keys of a frontmatter that make its file a trigger file: the match and action lists, `scratch`, and the keys of the old form. */
const KEYS: readonly string[] = [...KINDS, ...ACTIONS, "scratch", "triggers", "require"];
/** The keys of the old form, each with the error that names the new form. */
const OLD_KEYS: Record<string, string> = {
  triggers: "triggers is replaced by the top-level match lists path, prompt, content and command",
  require: "require: edit is replaced by required: [edit, create, rewrite]",
};
/** The name of the file that holds the triggers of a topic: the directory that holds the file. */
export const TOPIC_FILE = "triggers.yaml";

/** A trigger entry of a file, without the keys that apply to the whole file. */
type TriggerEntry = Pick<Trigger, "kind" | "pattern" | "resolved" | "exclude" | "regex">;

/** The error of a trigger file not of the form: it stays until the file changes. */
class FormError extends Error {}

/** Throws a {@link FormError} with the message `msg` that names `file`. */
function fail(file: string, msg: string): never {
  throw new FormError(`${file}: ${msg}`);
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
 * Returns the entries of the match lists in `lists`: each present kind of
 * {@link KINDS} to a non-empty list of strings. Other keys are ignored.
 *
 * @param file The canonical path of the file that holds the lists, for errors.
 * @param lists The mapping that holds the lists.
 * @param base The canonical directory that relative `path` entries resolve
 *             against. Without it, they are left out.
 *
 * @throws {Error} Naming `file`, when a list is not of the form.
 */
function parseMatchLists(file: string, lists: Record<string, unknown>, base: string | undefined): TriggerEntry[] {
  const out: TriggerEntry[] = [];
  for (const kind of KINDS) {
    const value = lists[kind];
    if (value === undefined) continue;
    if (!Array.isArray(value) || !value.length || !value.every((v) => typeof v === "string"))
      fail(file, `${kind} is not a non-empty list of strings`);
    const entries = (value as string[]).map((pattern) => ({ pattern, exclude: pattern.startsWith("!") }));
    if (kind !== "path" && entries.some((e) => e.exclude)) fail(file, `${kind} has a ! entry`);
    if (entries.every((e) => e.exclude)) fail(file, "path has only ! entries");
    for (const { pattern, exclude } of entries) {
      let resolved = pattern;
      if (kind === "path") {
        const glob = exclude ? pattern.slice(1) : pattern;
        if (isRelative(glob) && base === undefined) continue;
        resolved = canonicalGlob(isRelative(glob) ? join(base as string, glob) : glob);
      }
      out.push({ kind, pattern, resolved, exclude, regex: triggerRegex(kind, resolved) });
    }
  }
  return out;
}

/**
 * Returns the action of each event: the action list that names the event,
 * else `hint`.
 *
 * @param file The canonical path of the file, for errors.
 * @param fm The frontmatter.
 *
 * @throws {Error} Naming `file`, when an action list is not a non-empty list
 *                 of events, an event is in two lists, or `required` names
 *                 `cwd` or `prompt`.
 */
function parseActions(file: string, fm: Record<string, unknown>): Record<EventName, Action> {
  const actions = Object.fromEntries(EVENTS.map((e) => [e, "hint"])) as Record<EventName, Action>;
  const listed = new Map<EventName, Action>();
  for (const action of ACTIONS) {
    const value = fm[action];
    if (value === undefined) continue;
    if (!Array.isArray(value) || !value.length || !value.every((v) => EVENTS.includes(v)))
      fail(file, `${action} is not a non-empty list of events (${EVENTS.join(", ")})`);
    for (const event of value as EventName[]) {
      const other = listed.get(event);
      if (other !== undefined) fail(file, `${event} is in both ${other} and ${action}`);
      listed.set(event, action);
      actions[event] = action;
    }
  }
  if (actions.cwd === "required" || actions.prompt === "required") fail(file, "required names cwd or prompt, which have no call to block");
  return actions;
}

/**
 * Returns the keys of a frontmatter that apply to the whole file.
 *
 * @param file The canonical path of the file, for errors.
 * @param fm The frontmatter.
 *
 * @throws {Error} Naming `file` and the new form, on a key of the old form
 *                 (`triggers`, `require`, `inject: true`); else see
 *                 {@link parseActions}, or `scratch` is not a boolean.
 */
function fileKeys(file: string, fm: Record<string, unknown>): Pick<Trigger, "actions" | "scratch"> {
  for (const [key, msg] of Object.entries(OLD_KEYS)) if (key in fm) fail(file, msg);
  if (typeof fm.inject === "boolean") fail(file, "inject: true is replaced by a list of events, such as inject: [read]");
  if (fm.scratch !== undefined && typeof fm.scratch !== "boolean") fail(file, "scratch is not true or false");
  return { actions: parseActions(file, fm), scratch: fm.scratch === true };
}

/**
 * Returns the triggers of the topic file `file`, a `triggers.yaml`: match
 * lists (see {@link parseMatchLists}) without other keys. Its action is
 * `hint` for every event.
 *
 * @param file The canonical path of the file.
 * @param base The canonical directory that relative `path` entries resolve
 *             against. Without it, they are left out.
 *
 * @throws {Error} Naming `file`, when it is not YAML or not of the form.
 */
function topicTriggers(file: string, base: string | undefined): Trigger[] {
  const data = parseYaml(file, readFileSync(file, "utf8"));
  if (typeof data !== "object" || data === null || Array.isArray(data) || !Object.keys(data).length)
    fail(file, "is not a mapping of match lists");
  for (const key of Object.keys(data)) if (!(KINDS as readonly string[]).includes(key)) fail(file, `unknown key ${key}`);
  const actions = parseActions(file, {});
  const lists = KINDS.filter((k) => k in data);
  return parseMatchLists(file, data as Record<string, unknown>, base).map((entry) => ({
    file,
    topic: true,
    lists,
    ...entry,
    actions,
    scratch: false,
    injectable: false,
  }));
}

/**
 * Returns the frontmatter of the markdown file `file`, when it is a mapping,
 * and its body.
 *
 * @param file The canonical path of the file.
 *
 * @throws {Error} Naming `file`, when the frontmatter has no closing `---` or
 *                 is not YAML.
 */
function readFrontmatter(file: string): { fm?: Record<string, unknown>; body: string } {
  const text = readFileSync(file, "utf8");
  let split: ReturnType<typeof splitFrontmatter>;
  try {
    split = splitFrontmatter(text);
  } catch (err) {
    return fail(file, (err as Error).message);
  }
  const { frontmatter, body } = split;
  if (frontmatter === undefined) return { body };
  const data = parseYaml(file, frontmatter);
  return typeof data === "object" && data !== null && !Array.isArray(data) ? { fm: data as Record<string, unknown>, body } : { body };
}

/**
 * Returns the triggers of the markdown file `file`, or none without a
 * frontmatter that has one of {@link KEYS}. Other keys are ignored.
 *
 * @param file The canonical path of the file.
 * @param fileLimit The size limit of an injected body, in characters.
 * @param base The canonical directory that relative `path` entries resolve
 *             against. Without it, they are left out.
 *
 * @throws {Error} Naming `file`, when the frontmatter is not YAML, has no
 *                 match list, or these keys are not of the form.
 */
function fileTriggers(file: string, fileLimit: number, base: string | undefined): Trigger[] {
  const { fm, body } = readFrontmatter(file);
  if (fm === undefined || !KEYS.some((k) => k in fm)) return [];
  const keys = fileKeys(file, fm);
  if (!KINDS.some((k) => k in fm)) fail(file, `has no match list (${KINDS.join(", ")})`);
  const skill = basename(file) === "SKILL.md" ? (typeof fm.name === "string" ? fm.name : basename(dirname(file))) : undefined;
  const lists = KINDS.filter((k) => k in fm);
  return parseMatchLists(file, fm, base).map((entry) => ({
    file,
    topic: false,
    ...(skill === undefined ? {} : { skill }),
    lists,
    ...entry,
    ...keys,
    injectable: skill === undefined && body.length <= fileLimit,
  }));
}

/**
 * Returns the `path` triggers of a guidance file beside its target (see
 * {@link isGuidanceFile}), whose name gives its targets: `.agents.md` its
 * directory tree, `.<s>.agents.md` the files beside it whose name, without
 * one leading dot, is `s` or starts with `s.`. Its frontmatter, which is
 * optional, gives its actions, and has no match list. `required` holds under
 * /tmp too: the file names its targets, not a kind of file that a scratch
 * copy shares.
 *
 * @param file The canonical path of the guidance file.
 * @param fileLimit The size limit of an injected body, in characters.
 *
 * @throws {Error} Naming `file`, when the frontmatter is not YAML, has a
 *                 match list, or its keys are not of the form.
 */
export function sidecarTriggers(file: string, fileLimit: number): Trigger[] {
  const { fm = {}, body } = readFrontmatter(file);
  if (KINDS.some((k) => k in fm)) fail(file, "has a match list: the name of a guidance file beside its target gives its targets");
  const keys = fileKeys(file, fm);
  const stem = basename(file).slice(1, -DIR_GUIDANCE.length);
  const patterns = stem === "" ? ["**"] : [stem, `.${stem}`, `${stem}.*`, `.${stem}.*`];
  return patterns.map((pattern) => {
    const resolved = join(dirname(file), pattern);
    return { file, topic: false, lists: ["path"], kind: "path", pattern, resolved, exclude: false, regex: triggerRegex("path", resolved), ...keys, scratch: true, injectable: body.length <= fileLimit };
  });
}

/** Triggers, and the errors of the files or roots that were skipped. */
export interface TriggerLoad {
  table: Trigger[];
  /** One message per skipped file or root, naming it. */
  errors: string[];
}

/**
 * Returns the triggers of each of `files`, skipping a file whose read throws.
 *
 * @param files The files.
 * @param read Returns the triggers of a file.
 *
 * @returns The load, and whether it can be cached: whether every error is a
 *          {@link FormError}, which an I/O error, such as a permission that a
 *          chmod fixes without a change of mtime, is not.
 */
function readEach(files: string[], read: (file: string) => Trigger[]): TriggerLoad & { cacheable: boolean } {
  const out = { table: [] as Trigger[], errors: [] as string[], cacheable: true };
  for (const file of files) {
    try {
      out.table.push(...read(file));
    } catch (err) {
      out.errors.push((err as Error).message);
      if (!(err instanceof FormError)) out.cacheable = false;
    }
  }
  return out;
}

/**
 * Returns the triggers of the guidance files `files` (see
 * {@link sidecarTriggers}), skipping a file that cannot be read or is not
 * of the form.
 *
 * @param files Canonical paths of guidance files.
 * @param fileLimit The size limit of an injected body, in characters.
 */
export function loadSidecars(files: string[], fileLimit: number): TriggerLoad {
  const { table, errors } = readEach(files, (file) => sidecarTriggers(file, fileLimit));
  return { table, errors };
}

/** Whether a file of the name can hold triggers: a topic file or a `.md` file. */
function isTriggerFileName(name: string): boolean {
  return name === TOPIC_FILE || name.endsWith(".md");
}

/** A trigger table with the stamp of the files it was built from. */
interface Cached extends TriggerLoad {
  stamp: string;
}

const memory = new Map<string, Cached>();

/**
 * The hash of the code that runs: this module's file, or the bundle that
 * holds it, as loaded. A process that loaded other code, also one whose file
 * changed after its load, gives another hash.
 */
const CODE_STAMP = createHash("sha1").update(readFileSync(fileURLToPath(import.meta.url))).digest("hex");

/** Returns the disk cache entry in `file`, or undefined when it is missing or not a cache entry. */
function readCache(file: string): Cached | undefined {
  try {
    const { stamp, table, errors } = JSON.parse(readFileSync(file, "utf8")) as {
      stamp: string;
      table: (Trigger & { regex: { source: string; flags: string } })[];
      errors: string[];
    };
    return { stamp, table: table.map((t) => ({ ...t, regex: new RegExp(t.regex.source, t.regex.flags) })), errors };
  } catch {
    return undefined;
  }
}

/**
 * Returns the triggers of the trigger files under the root, or none when its
 * directory does not exist, skipping a file that cannot be read or is not of
 * the form. Cached in memory, and in `cache` when given, per directory, base
 * and `fileLimit`, until a file or a directory under the root changes, and
 * per the code that runs (see {@link CODE_STAMP}). A load with
 * an error other than a form error is not cached.
 *
 * @throws {Error} When the root's tree cannot be walked or stat'ed.
 *
 * @param root The root, with a canonical directory and base.
 * @param fileLimit The size limit of an injected body, in characters.
 * @param cache The disk cache: its directory, and what to call on an error of
 *              a write, after which the table is still returned.
 */
async function rootTable(root: Root, fileLimit: number, cache: DiskCache | undefined): Promise<TriggerLoad> {
  if (!existsSync(root.dir)) return { table: [], errors: [] };
  const { dirs, files } = walkDir(root.dir, isTriggerFileName);
  const stamp = createHash("sha1")
    .update([...dirs, ...files].map((p) => `${p}\0${statSync(p).mtimeMs}`).join("\n"))
    .digest("hex");
  const key = `${root.dir}\0${root.base ?? ""}\0${fileLimit}\0${CODE_STAMP}`;
  const cacheFile = cache && join(cache.dir, `${createHash("sha1").update(key).digest("hex")}.json`);
  const hit = memory.get(key) ?? (cacheFile ? readCache(cacheFile) : undefined);
  if (hit?.stamp === stamp) {
    memory.set(key, hit);
    return hit;
  }
  const { table, errors, cacheable } = readEach([...new Set(files.map(canonical))], (file) =>
    basename(file) === TOPIC_FILE ? topicTriggers(file, root.base) : fileTriggers(file, fileLimit, root.base),
  );
  if (!cacheable) return { table, errors };
  memory.set(key, { stamp, table, errors });
  if (cacheFile) {
    const stored = table.map((t) => ({ ...t, regex: { source: t.regex.source, flags: t.regex.flags } }));
    try {
      await writeAtomic(cacheFile, JSON.stringify({ stamp, table: stored, errors }));
    } catch (err) {
      cache?.onError(err as Error);
    }
  }
  return { table, errors };
}

/**
 * Returns the triggers of every markdown file and topic file (`triggers.yaml`)
 * under the directories of `roots`, in root order. Roots with the same
 * canonical directory count once, with the base of the first. Hidden names,
 * so guidance files beside their targets, and missing directories are
 * skipped. So is a file that cannot be read or is not of the form, and a
 * root whose tree cannot be walked.
 *
 * @param roots The directories, and the bases of their relative `path` entries.
 * @param fileLimit The size limit of an injected body, in characters.
 * @param cache A disk cache of the tables, kept across processes: its
 *              directory, and what to call on an error of a write, which does
 *              not stop the load.
 */
export async function loadTable(roots: Root[], fileLimit: number, cache?: DiskCache): Promise<TriggerLoad> {
  const unique = new Map<string, Root>();
  for (const { dir, base } of roots) {
    const real = canonical(dir);
    if (!unique.has(real)) unique.set(real, { dir: real, base: base === undefined ? undefined : canonical(base) });
  }
  const loaded = await Promise.all(
    [...unique.values()].map((root) =>
      rootTable(root, fileLimit, cache).catch((err: Error) => ({ table: [], errors: [`${root.dir}: ${err.message}`] })),
    ),
  );
  return { table: loaded.flatMap((l) => l.table), errors: loaded.flatMap((l) => l.errors) };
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

/**
 * Returns the `path` triggers that match `path`, one per file: a resolved
 * pattern with `/` against `path`, one without against its basename. A file
 * with an exclusion that matches `path` has none.
 *
 * @param table The triggers.
 * @param path A canonical absolute path.
 */
export function matchPath(table: Trigger[], path: string): Trigger[] {
  return firstPerFile(table, "path", (t) => t.regex.test(t.resolved.includes("/") ? path : basename(path)));
}

/**
 * Returns the `path` triggers whose resolved pattern is absolute (written
 * with `~`, `/`, or relative to a base) and matches the directory `dir` or a
 * path inside it, one per file. A file with such an exclusion that matches
 * has none, and so has a file with a `content` list: the cwd is not a write.
 *
 * @param table The triggers.
 * @param dir A canonical absolute directory.
 */
export function matchCwd(table: Trigger[], dir: string): Trigger[] {
  return firstPerFile(table, "path", (t) => !t.lists.includes("content") && t.resolved.startsWith("/") && t.regex.test(dir));
}

/**
 * Returns the triggers of a write, one per file. A file with `path` and
 * `content` lists matches when its `path` list matches the path (see
 * {@link matchPath}) and its `content` list the text; a file with one of
 * them, by that one. The `path` triggers come first.
 *
 * @param table The triggers.
 * @param path The canonical absolute path that the write targets.
 * @param text The new text of the write; empty when not known.
 */
export function matchWrite(table: Trigger[], path: string, text: string): Trigger[] {
  const byContent = matchText(table, "content", text);
  const contentFiles = new Set(byContent.map((t) => t.file));
  return [
    ...matchPath(table, path).filter((t) => !t.lists.includes("content") || contentFiles.has(t.file)),
    ...byContent.filter((t) => !t.lists.includes("path")),
  ];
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

/** Returns the `command` triggers that the shell command string `command` runs, one per file. */
export function matchCommands(table: Trigger[], command: string): Trigger[] {
  const segments = splitPipeline(stripLiterals(command));
  return firstPerFile(table, "command", (t) => segments.some((s) => runsCommand(s, t.regex)));
}
