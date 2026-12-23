// The provider-agnostic part of triggers: where trigger files are found, which
// triggers an event matches, and which of them the agent gets. An adapter of
// a provider turns its events into TriggerEvent (a file access through
// fileEvent), keeps the session state, and delivers the result.
// Frontmatter form: pi/triggers/README.md.
import { existsSync, lstatSync, type Stats, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { EffectKind, NetMode, WriteMode } from "../call-analysis/commands/schema.ts";
import type { ExpandOptions } from "../lib/expand.ts";
import { canonical, gitRoot, isUnder, isUnderTmp } from "../lib/paths.ts";
import { DEFAULT_LIMITS } from "../lib/settings.ts";
import { topicHint } from "./listing.ts";
import {
  DIR_GUIDANCE,
  type EventType,
  isGuidanceFile,
  matchCommands,
  matchCwd,
  matchPath,
  matchText,
  matchWrite,
  type Root,
  type Trigger,
} from "./match.ts";

/** What a call does to one target. At most one of `path` and `dir` names the target. */
export type FileEffect = { kind: EffectKind; mode?: WriteMode | NetMode; path?: string; dir?: string };

/** The event types of a file access. */
export type FileEventType = Exclude<EventType, "cwd" | "prompt" | "command">;

/**
 * A file access `type` of `path`. `cwd` and `path` are canonical absolute
 * paths. `text`: the new text that the access writes, empty when not known.
 * `possible`: the call may not make the access.
 */
export type FileEvent = { type: FileEventType; cwd: string; path: string; text: string; possible?: true };

/**
 * An event that triggers can match. `cwd` and `path` are canonical absolute
 * paths. `prompt`: the text that the user typed. `command`: a shell call.
 */
export type TriggerEvent = { type: "prompt"; cwd: string; text: string } | { type: "command"; cwd: string; command: string } | FileEvent;

/** Whether `event` is a file access. */
export function isFileEvent(event: TriggerEvent): event is FileEvent {
  return event.type !== "prompt" && event.type !== "command";
}

/** The triggers of an event: of its cwd, and of its target (prompt text, path, new text or command). */
export interface Matched {
  cwd: Trigger[];
  target: Trigger[];
}

/** What the agent gets for an event, each a list of triggers, at most one per file. */
export interface Selected {
  /** A pointer to the file, or for a topic a listing of its directory. */
  hints: Trigger[];
  /** The file's text. */
  injected: Trigger[];
  /** A block of the call until the agent has read the file. */
  required: Trigger[];
  /** A reminder of a skill that the agent loaded before a compaction. */
  stale: Trigger[];
}

/**
 * Returns the directories `sub` of `cwd` and its ancestors, up to the root
 * of its git work tree (outside one, up to /), that exist.
 *
 * @param cwd A canonical absolute directory.
 * @param sub A relative path, such as `.agents/docs`.
 *
 * @returns Canonical directories, nearest first, each with the ancestor that
 *          holds it as base.
 */
export function ancestorRoots(cwd: string, sub: string): Required<Root>[] {
  const stop = gitRoot(cwd);
  const roots: Required<Root>[] = [];
  for (let at = cwd; ; at = dirname(at)) {
    if (existsSync(join(at, sub))) roots.push({ dir: canonical(join(at, sub)), base: at });
    if (at === stop || dirname(at) === at) return roots;
  }
}

/** Whether `path` is a directory, after symlinks; false when it cannot be stat'ed. */
function isDirectory(path: string): boolean {
  return statOf(path, true)?.isDirectory() ?? false;
}

/**
 * Returns the event type of a file access. The target is `path`, else `dir`,
 * and its kind comes from the file system: after symlinks, but for a delete
 * of the symlink itself. A target that cannot be read counts as missing.
 *
 * @param effect What the call does to the target.
 *
 * @returns `search` for a read of a directory, else `read`. For a write of a
 *          target that is not a directory: `create` for a truncate, append or
 *          modify of a path that does not exist, else `rewrite` for a
 *          truncate and `edit` for an append or modify; `delete` for a
 *          delete. Undefined for a target that is not known, another kind,
 *          a format, and a write of a directory or of a `dir` target.
 */
export function fileEventType(effect: FileEffect): FileEventType | undefined {
  const path = effect.path ?? effect.dir;
  if (path === undefined) return undefined;
  const deletes = effect.kind === "write" && effect.mode === "delete";
  const stat = statOf(path, !deletes);
  if (effect.kind === "read") return stat?.isDirectory() ? "search" : "read";
  if (effect.kind !== "write" || effect.dir !== undefined || stat?.isDirectory()) return undefined;
  switch (effect.mode) {
    case "truncate":
      return stat ? "rewrite" : "create";
    case "append":
    case "modify":
      return stat ? "edit" : "create";
    case "delete":
      return "delete";
  }
  return undefined;
}

/**
 * Returns the trigger event of a file access, or undefined when it has none
 * (see {@link fileEventType}).
 *
 * @param cwd The canonical cwd of the call.
 * @param effect What the call does, its target absolute.
 * @param text The new text that it writes; empty when not known.
 * @param possible The call may not make the access.
 *
 * @returns An event of the canonical target; for a delete, the target's own
 *          name in its canonical directory, as a delete removes a symlink,
 *          not what it points to.
 */
export function fileEvent(cwd: string, effect: FileEffect, text = "", possible = false): FileEvent | undefined {
  const target = effect.path ?? effect.dir;
  const type = fileEventType(effect);
  if (target === undefined || type === undefined) return undefined;
  const path = type === "delete" ? join(canonical(dirname(target)), basename(target)) : canonical(target);
  return { type, cwd, path, text, ...(possible ? { possible: true as const } : {}) };
}

/**
 * Returns the status of `path`, or undefined when it does not exist or
 * cannot be read (no permission on a directory above it).
 *
 * @param path An absolute path.
 * @param follow Follow a symlink at `path` itself.
 */
function statOf(path: string, follow: boolean): Stats | undefined {
  try {
    return (follow ? statSync : lstatSync)(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

/** Whether `path` is a regular file, after symlinks; false when it cannot be stat'ed. */
function isFile(path: string): boolean {
  return statOf(path, true)?.isFile() ?? false;
}

/**
 * Returns the guidance files beside their targets that cover `path` (see
 * {@link sidecarTriggers}) and exist. For a file: `.<s>.agents.md` beside it,
 * for each `s` that its name, without one leading dot, is or starts with
 * followed by a dot, the longest `s` first. Then `.agents.md` of each
 * directory from the path's own (the path itself for a directory) up to the
 * nearest one with a `.git` entry, the home directory or `/`.
 *
 * @param path A canonical absolute path, which need not exist.
 *
 * @returns Canonical paths, in that order. None when `path` is itself a
 *          guidance file.
 */
export function guidanceFilesOf(path: string): string[] {
  const name = basename(path);
  if (isGuidanceFile(name)) return [];
  const files: string[] = [];
  let dir = path;
  if (!isDirectory(path)) {
    dir = dirname(path);
    const parts = name.replace(/^\./, "").split(".");
    for (let n = parts.length; n > 0; n--) files.push(join(dir, `.${parts.slice(0, n).join(".")}${DIR_GUIDANCE}`));
  }
  for (;;) {
    files.push(join(dir, DIR_GUIDANCE));
    if (existsSync(join(dir, ".git")) || dir === canonical(homedir()) || dirname(dir) === dir) break;
    dir = dirname(dir);
  }
  return files.filter(isFile);
}

/**
 * Returns the directories of docs: `~/.agents/docs` with the root of the git
 * work tree of `cwd` as base (none outside one), then `.agents/docs` of `cwd`
 * and its ancestors (see {@link ancestorRoots}).
 *
 * @param cwd A canonical absolute directory.
 *
 * @returns Existing canonical directories, each once, with the base of its
 *          first occurrence.
 */
export function docRoots(cwd: string): Root[] {
  const user = join(homedir(), ".agents", "docs");
  const roots: Root[] = [
    ...(existsSync(user) ? [{ dir: canonical(user), base: gitRoot(cwd) }] : []),
    ...ancestorRoots(cwd, join(".agents", "docs")),
  ];
  return roots.filter((root, i) => roots.findIndex((r) => r.dir === root.dir) === i);
}

/**
 * Returns the base of the skill directory `dir`: the ancestor of `cwd` (up
 * to the root of its git work tree) whose `.agents/skills` or `.pi/skills`
 * holds it, else the root of the work tree of `cwd` (none outside one).
 *
 * @param cwd A canonical absolute directory.
 * @param dir A canonical absolute directory.
 */
export function skillBase(cwd: string, dir: string): string | undefined {
  const stop = gitRoot(cwd);
  for (let at = cwd; ; at = dirname(at)) {
    if (isUnder(dir, join(at, ".agents", "skills")) || isUnder(dir, join(at, ".pi", "skills"))) return at;
    if (at === stop || dirname(at) === at) return stop;
  }
}

/** Returns the default expansion options: `~/.agents/docs` trusted, and the default size limits. */
export function defaultExpandOptions(): ExpandOptions {
  return { trustedDirs: [canonical(join(homedir(), ".agents", "docs"))], ...DEFAULT_LIMITS };
}

/**
 * Returns the triggers that `event` matches, one per file in each list.
 *
 * @param table The triggers.
 * @param event The event.
 *
 * @returns `cwd`: the `path` triggers of the cwd (see {@link matchCwd}).
 *          `target`: the `prompt` triggers of a prompt, the `command`
 *          triggers of a command, the triggers of a write (see
 *          {@link matchWrite}) for an edit, create, rewrite or delete, else
 *          the `path` triggers of files without a `content` list, except
 *          the file at the path itself.
 */
export function matchEvent(table: Trigger[], event: TriggerEvent): Matched {
  const cwd = matchCwd(table, event.cwd);
  switch (event.type) {
    case "prompt":
      return { cwd, target: matchText(table, "prompt", event.text) };
    case "command":
      return { cwd, target: matchCommands(table, event.command) };
  }
  if (event.type !== "read" && event.type !== "search") return { cwd, target: matchWrite(table, event.path, event.text) };
  return { cwd, target: matchPath(table, event.path).filter((t) => !t.lists.includes("content") && t.file !== event.path) };
}

/**
 * Sorts the matched triggers of an event into what the agent gets, at most
 * one trigger per file. The action of a target trigger is that of its file
 * for the event type, of a cwd trigger that for `cwd`. For a possible file
 * access, the action is at most `hint`. A trigger whose action is `none` is left out,
 * and the next trigger of its file decides.
 *
 * @param matched The triggers of `event` (see {@link matchEvent}).
 * @param event The event.
 * @param state The canonical files that the agent was pointed to (`seen`),
 *              has the text of (`read`), or had the text of before a
 *              compaction (`stale`).
 *
 * @returns Of the triggers whose file is not read: `stale`, those whose file
 *          is stale. `required`: the rest with the action `required`, unless
 *          the event's path is under /tmp and the file has no `scratch`.
 *          Then of the rest whose file is not seen: `injected`, those with
 *          the action `inject` that are injectable; `hints`, the others.
 */
export function selectTriggers(matched: Matched, event: TriggerEvent, state: { seen: Set<string>; read: Set<string>; stale: Set<string> }): Selected {
  const path = isFileEvent(event) ? event.path : undefined;
  const possible = isFileEvent(event) && event.possible;
  const out: Selected = { hints: [], injected: [], required: [], stale: [] };
  const done = new Set<string>();
  const targets = new Set(matched.target);
  for (const t of [...matched.target, ...matched.cwd]) {
    const listed = t.actions[targets.has(t) ? event.type : "cwd"];
    const action = possible && listed !== "none" ? "hint" : listed;
    if (action === "none" || done.has(t.file) || state.read.has(t.file)) continue;
    done.add(t.file);
    if (state.stale.has(t.file)) out.stale.push(t);
    else if (action === "required" && (t.scratch || path === undefined || !isUnderTmp(path))) out.required.push(t);
    else if (state.seen.has(t.file)) continue;
    else if (action === "inject" && t.injectable) out.injected.push(t);
    else out.hints.push(t);
  }
  return out;
}

/**
 * Merges selections of triggers into one.
 *
 * @param parts The selections (see {@link selectTriggers}), each with the
 *              target path of its event, if it has one.
 *
 * @returns Each file once, in the first list of `required`, `stale`,
 *          `injected` and `hints` that holds it in a part, in part order.
 *          `targets`: for each file, the paths of the parts that hold it
 *          in that same list, in part order, each once; no entry for a file
 *          of parts without a path.
 */
export function mergeSelected(parts: { selected: Selected; target?: string }[]): Selected & { targets: Map<string, string[]> } {
  const lists = ["required", "stale", "injected", "hints"] as const;
  const out: Selected & { targets: Map<string, string[]> } = { hints: [], injected: [], required: [], stale: [], targets: new Map() };
  const done = new Set<string>();
  for (const list of lists)
    for (const { selected } of parts)
      for (const t of selected[list]) {
        if (done.has(t.file)) continue;
        done.add(t.file);
        out[list].push(t);
      }
  for (const { selected, target } of parts) {
    if (target === undefined) continue;
    for (const list of lists)
      for (const t of selected[list]) {
        const paths = out.targets.get(t.file) ?? [];
        if (out[list].some((m) => m.file === t.file) && !paths.includes(target)) out.targets.set(t.file, [...paths, target]);
      }
  }
  return out;
}

/** Returns the line that points to the file of `t`. */
export function pointerLine(t: Trigger): string {
  return `Doc: ${t.file}.`;
}

/** Returns the hint of the doc trigger `t`: for a topic, the listing of its directory, else its pointer line. */
export function hintText(t: Trigger): string {
  return t.topic ? topicHint(t) : pointerLine(t);
}
