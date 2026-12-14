// The provider-agnostic part of triggers: where trigger files are found, which
// triggers an event matches, and which of them the agent gets. An adapter of
// a provider turns its events into TriggerEvent, keeps the session state, and
// delivers the result. Frontmatter form: agents/docs/EDITING.md in the
// dotfiles repo.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExpandOptions } from "../lib/expand.ts";
import { canonical, gitRoot, isUnder, isUnderTmp } from "../lib/paths.ts";
import { DEFAULT_LIMITS } from "../lib/settings.ts";
import { topicHint } from "./listing.ts";
import { matchCommands, matchCwd, matchedText, matchPath, matchText, type Root, type Trigger } from "./match.ts";

/**
 * An event that triggers can match. `cwd` and `path` are canonical absolute
 * paths. A `tool` event has a `path` (a file tool's target), or a `command`
 * (a shell call), or neither. `edit` tells whether it changes `path`, and
 * `text` is the new text that it writes there.
 */
export type TriggerEvent =
  | { type: "start"; cwd: string }
  | { type: "prompt"; cwd: string; text: string }
  | { type: "tool"; cwd: string; path?: string; command?: string; edit: false }
  | { type: "tool"; cwd: string; path: string; text: string; edit: true };

/** The triggers of an event: of its cwd, and of its target (prompt text, path, new text or command). */
export interface Matched {
  cwd: Trigger[];
  target: Trigger[];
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
 * @returns `cwd`: the `paths` triggers of the cwd (see {@link matchCwd}). `target`:
 *          the `prompt` triggers of a prompt, the `commands` triggers of a
 *          command, or the `paths` triggers of a path, without those of the
 *          file at the path itself unless the event edits it. For an edit,
 *          also the `content` triggers of `text`, after the
 *          `paths` triggers and one per file.
 */
export function matchEvent(table: Trigger[], event: TriggerEvent): Matched {
  const cwd = matchCwd(table, event.cwd);
  if (event.type === "prompt") return { cwd, target: matchText(table, "prompt", event.text) };
  if (event.type !== "tool") return { cwd, target: [] };
  if (!event.edit) {
    if (event.command !== undefined) return { cwd, target: matchCommands(table, event.command) };
    const { path } = event;
    return { cwd, target: path === undefined ? [] : matchPath(table, path).filter((t) => t.file !== path) };
  }
  const byPath = matchPath(table, event.path);
  const pathFiles = new Set(byPath.map((t) => t.file));
  return { cwd, target: [...byPath, ...matchText(table, "content", event.text).filter((t) => !pathFiles.has(t.file))] };
}

/**
 * Sorts the matched triggers of an event into what the agent gets, at most
 * one trigger per file.
 *
 * @param matched The cwd and target triggers of `event`.
 * @param event The event.
 * @param state The canonical files that the agent was pointed to (`seen`),
 *              has the text of (`read`), or had the text of before a
 *              compaction (`stale`).
 *
 * @returns `required`: target triggers of an edit, with `require`, whose file
 *          is neither read nor stale, unless the path is under /tmp and the
 *          file has no `scratch`. `stale`: other matched triggers whose file
 *          is stale and not read. `hints`: the rest whose file is not seen,
 *          read or stale. A cwd trigger is never required.
 */
export function selectTriggers(
  matched: Matched,
  event: TriggerEvent,
  state: { seen: Set<string>; read: Set<string>; stale: Set<string> },
): { hints: Trigger[]; required: Trigger[]; stale: Trigger[] } {
  const path = event.type === "tool" && event.edit ? event.path : undefined;
  const out = { hints: [] as Trigger[], required: [] as Trigger[], stale: [] as Trigger[] };
  const done = new Set<string>();
  const targets = new Set(matched.target);
  for (const t of [...matched.target, ...matched.cwd]) {
    if (done.has(t.file) || state.read.has(t.file)) continue;
    done.add(t.file);
    if (state.stale.has(t.file)) out.stale.push(t);
    else if (path !== undefined && targets.has(t) && t.require && (t.scratch || !isUnderTmp(path))) out.required.push(t);
    else if (!state.seen.has(t.file)) out.hints.push(t);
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
