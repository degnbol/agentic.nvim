// The provider-agnostic part of triggers: where trigger files are found, which
// triggers an event matches, and which of them the agent gets. An adapter of
// a provider turns its events into TriggerEvent, keeps the session state, and
// delivers the result. Frontmatter form:
// ~/dotfiles/agents/skills/learn/references/editing-sidecars.md.
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { ExpandOptions } from "../lib/expand.ts";
import { canonical, gitRoot, isUnder, isUnderTmp } from "../lib/paths.ts";
import { DEFAULT_LIMITS } from "../lib/settings.ts";
import { topicHint } from "./listing.ts";
import {
  DIR_GUIDANCE,
  type EventName,
  isGuidanceFile,
  matchCommands,
  matchCwd,
  matchedText,
  matchPath,
  matchText,
  type Root,
  type Trigger,
} from "./match.ts";

/**
 * An event that triggers can match. `cwd` and `path` are canonical absolute
 * paths. `prompt`: the text that the user typed. `command`: a shell call.
 * `read`: a read of the file or directory `path`; `search`: a search (grep,
 * find, ls) of the file or directory `path`. `edit` and `write`: a change of
 * the file `path`, with `text` the new text that it writes there.
 */
export type TriggerEvent =
  | { type: "prompt"; cwd: string; text: string }
  | { type: "command"; cwd: string; command: string }
  | { type: "read" | "search"; cwd: string; path: string }
  | { type: "edit" | "write"; cwd: string; path: string; text: string };

/** The triggers of an event: of its cwd, and of its target (prompt text, path, new text or command). */
export interface Matched {
  /**
   * The event name of the target matches: a write is a `create` of a path
   * that does not exist, else a `rewrite`; a search of a path that is not a
   * directory is a `read`, as it shows the file's text.
   */
  event: EventName;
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

/** Whether `path` is a directory, after symlinks. */
function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/** Whether `path` is a regular file, after symlinks. */
function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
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
 * @returns `event`: see {@link Matched.event}. `cwd`: the `path` triggers of
 *          the cwd (see {@link matchCwd}). `target`: the `prompt` triggers of
 *          a prompt, the `command` triggers of a command, or the `path`
 *          triggers of a path, without those of the file at the path itself
 *          for a read or search. For an edit or write, also the `content`
 *          triggers of `text`, after the `path` triggers and one per file.
 */
export function matchEvent(table: Trigger[], event: TriggerEvent): Matched {
  const cwd = matchCwd(table, event.cwd);
  switch (event.type) {
    case "prompt":
      return { event: "prompt", cwd, target: matchText(table, "prompt", event.text) };
    case "command":
      return { event: "command", cwd, target: matchCommands(table, event.command) };
    case "read":
    case "search":
      return {
        event: event.type === "search" && isDirectory(event.path) ? "search" : "read",
        cwd,
        target: matchPath(table, event.path).filter((t) => t.file !== event.path),
      };
  }
  const byPath = matchPath(table, event.path);
  const pathFiles = new Set(byPath.map((t) => t.file));
  return {
    event: event.type === "edit" ? "edit" : existsSync(event.path) ? "rewrite" : "create",
    cwd,
    target: [...byPath, ...matchText(table, "content", event.text).filter((t) => !pathFiles.has(t.file))],
  };
}

/**
 * Sorts the matched triggers of an event into what the agent gets, at most
 * one trigger per file. The action of a trigger is that of its file for the
 * event of `matched`, for a target trigger, else for `cwd`. A trigger whose
 * action is `none` is left out, and the next trigger of its file decides.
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
  const path = "path" in event ? event.path : undefined;
  const out: Selected = { hints: [], injected: [], required: [], stale: [] };
  const done = new Set<string>();
  const targets = new Set(matched.target);
  for (const t of [...matched.target, ...matched.cwd]) {
    const action = t.actions[targets.has(t) ? matched.event : "cwd"];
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

/** Returns the line that points to the file of `t`, with the entry as written. */
export function pointerLine(t: Trigger): string {
  return `Doc: ${t.file} (${matchedText(t)}).`;
}

/** Returns the hint of the doc trigger `t`: for a topic, the listing of its directory, else its pointer line. */
export function hintText(t: Trigger): string {
  return t.topic ? topicHint(t) : pointerLine(t);
}
