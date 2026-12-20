// The Claude Code adapter of triggers (core.ts), as a command for a hook.
// Reads one Input as JSON on stdin, and writes one Output as a JSON line per
// file that the agent gets.
//
// Trigger files: the doc directories (docRoots), the skills directories that
// Claude Code reads: $CLAUDE_CONFIG_DIR/skills (default ~/.claude/skills) and
// .claude/skills of the cwd and its ancestors, and the guidance files beside
// the event's path (guidanceFilesOf). Relative `path` entries
// of the user directories resolve against the root of the git work tree of
// the cwd. A loaded or expanded skill counts as a read of its SKILL.md, a
// precompact skill as stale. Env AGENT_TRIGGERS_TRUSTED_DIRS (`:`-separated)
// sets the trusted directories of inclusions. The tables are cached in $XDG_CACHE_HOME/agent-triggers/. A
// trigger file not of the form is skipped. Its error, and an error of a cache
// write, go to stderr, one line each, and the exit status stays 0.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ExpandOptions } from "../lib/expand.ts";
import { canonical, expandHome, gitRoot, xdgCacheHome } from "../lib/paths.ts";
import {
  ancestorRoots,
  defaultExpandOptions,
  docRoots,
  type FileEffect,
  fileEvent,
  guidanceFilesOf,
  hintText,
  matchEvent,
  pointerLine,
  selectTriggers,
  type TriggerEvent,
} from "./core.ts";
import { loadSidecars, loadTable, matchedText, type Trigger } from "./match.ts";

/**
 * An event of the hook. `read`: a read of the file `path`; `search`: a search
 * (grep, glob) of the file or directory `path`; `edit` and `write`: a change
 * of the file `path`, with `text` the new text; `delete`: a delete of the
 * file `path`.
 */
export type WireEvent =
  | Extract<TriggerEvent, { type: "prompt" | "command" }>
  | { type: "read" | "search" | "delete"; cwd: string; path: string }
  | { type: "edit" | "write"; cwd: string; path: string; text: string };

/** The input of {@link run}. */
export interface Input {
  /** The event, its paths absolute or relative to its cwd. */
  event: WireEvent;
  /** The files that the agent was pointed to. */
  seen: string[];
  /** The files that the agent read. */
  read: string[];
  /** The skills of the agent, each with the state `loaded`, `expanded` or `precompact`. */
  skills: { name: string; state: string }[];
}

/** A file that the agent gets. */
export interface Output {
  file: string;
  kind: "hint" | "required" | "stale";
  /** What the agent gets. */
  text: string;
  /** Whether `text` holds the file's text. */
  inject: boolean;
  /** For a `SKILL.md`, the skill name. */
  skill?: string;
}

/** Returns the expansion options: the default ones, with the trusted directories of `AGENT_TRIGGERS_TRUSTED_DIRS` when set. */
function options(): ExpandOptions {
  const dirs = process.env.AGENT_TRIGGERS_TRUSTED_DIRS;
  const defaults = defaultExpandOptions();
  return dirs === undefined ? defaults : { ...defaults, trustedDirs: dirs.split(":").filter(Boolean).map((d) => canonical(expandHome(d))) };
}

/**
 * Returns the text that the agent gets for `t`. For a skill: its name, a
 * request to load it when required, or for `stale` to load it again. For a
 * doc file with `inject`: its pointer line, followed by its guidance text.
 * Else for a required file, its pointer line and a request to read it before
 * the call. For another file, its hint.
 *
 * @param t The trigger.
 * @param kind How the agent gets the file of `t`.
 * @param inject Whether the agent gets the file's text.
 * @param opts The expansion options of the guidance text.
 */
async function text(t: Trigger, kind: Output["kind"], inject: boolean, opts: ExpandOptions): Promise<string> {
  const match = matchedText(t);
  if (t.skill !== undefined) {
    if (kind === "stale")
      return `/${t.skill} was loaded before the last compaction — only the head of SKILL.md (up to 5k tokens) is preserved. Re-invoke the Skill tool if you need the full content.`;
    if (kind === "required") return `Load /${t.skill} skill first (${match}).`;
    return `Skill /${t.skill} (${match}).`;
  }
  if (inject) {
    // Imported here: its dependencies load only for an injected text.
    const { guidanceText } = await import("../lib/guidance-text.ts");
    return `${pointerLine(t)}\n${await guidanceText(t.file, opts)}`;
  }
  return kind === "required" ? `${pointerLine(t)} Read it before this call.` : hintText(t);
}

const EVENT_FIELDS: Record<string, string[]> = {
  prompt: ["text"],
  command: ["command"],
  read: ["path"],
  search: ["path"],
  edit: ["path", "text"],
  write: ["path", "text"],
  delete: ["path"],
};

/** What each file event of the hook does to its path. */
const WIRE_EFFECTS: Record<Exclude<WireEvent["type"], "prompt" | "command">, (path: string) => FileEffect> = {
  read: (path) => ({ kind: "read", path }),
  search: (dir) => ({ kind: "read", dir }),
  edit: (path) => ({ kind: "write", mode: "modify", path }),
  write: (path) => ({ kind: "write", mode: "truncate", path }),
  delete: (path) => ({ kind: "write", mode: "delete", path }),
};

/**
 * Returns the trigger event of a hook event, or undefined for a file access
 * that has none (see {@link fileEvent}).
 *
 * @param event The event, its cwd canonical and its path relative to it or absolute.
 */
function triggerEvent(event: WireEvent): TriggerEvent | undefined {
  if (event.type === "prompt" || event.type === "command") return event;
  return fileEvent(event.cwd, WIRE_EFFECTS[event.type](resolve(event.cwd, event.path)), "text" in event ? event.text : "");
}

/**
 * Returns `event` when it has a known type, a string `cwd` and the string
 * fields of its type.
 *
 * @param event The event of an input.
 *
 * @throws {Error} Naming the type or the field that is wrong.
 */
function checkEvent(event: unknown): WireEvent {
  const e = (event ?? {}) as Record<string, unknown>;
  const fields = typeof e.type === "string" ? EVENT_FIELDS[e.type] : undefined;
  if (fields === undefined) throw new Error(`event type ${JSON.stringify(e.type)} is not one of ${Object.keys(EVENT_FIELDS).join(", ")}`);
  for (const field of ["cwd", ...fields]) if (typeof e[field] !== "string") throw new Error(`the ${e.type} event has no string ${field}`);
  return e as unknown as WireEvent;
}

/**
 * Returns the files that the agent gets for the event of `input`: hints,
 * injected files (as hints with the file's text), then required and stale
 * files. An injectable required file gets its text.
 *
 * @param input The event and the state of the agent.
 *
 * @throws {Error} On an event not of the form of {@link WireEvent}.
 */
export async function run(input: Input): Promise<Output[]> {
  const checked = checkEvent(input.event);
  const cwd = canonical(checked.cwd);
  const event = triggerEvent({ ...checked, cwd });
  if (!event) return [];
  const home = canonical(homedir());
  const claudeSkills = join(process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"), "skills");
  const opts = options();
  const roots = [...docRoots(cwd), { dir: claudeSkills, base: gitRoot(cwd) }, ...ancestorRoots(cwd, join(".claude", "skills"))];
  const cache = { dir: join(xdgCacheHome(), "agent-triggers"), onError: (err: Error) => process.stderr.write(`The trigger cache is not written: ${err.message}\n`) };
  const sidecars = loadSidecars(event.type === "file" ? guidanceFilesOf(event.path) : [], opts.fileLimit);
  const docs = await loadTable(roots, opts.fileLimit, cache);
  for (const error of [...docs.errors, ...sidecars.errors]) process.stderr.write(`Skipped ${error}\n`);
  const table = [...docs.table, ...sidecars.table];
  const skillFiles = (states: string[]) => {
    const names = new Set(input.skills.filter((s) => states.includes(s.state)).map((s) => s.name));
    return table.filter((t) => t.skill !== undefined && names.has(t.skill)).map((t) => t.file);
  };
  const state = {
    seen: new Set(input.seen.map((p) => canonical(p))),
    read: new Set([...input.read.map((p) => canonical(p)), ...skillFiles(["loaded", "expanded"])]),
    stale: new Set(skillFiles(["precompact"])),
  };
  const selected = selectTriggers(matchEvent(table, event), event, state);
  const kinds = [
    ["hint", selected.hints, () => false],
    ["hint", selected.injected, () => true],
    ["required", selected.required, (t: Trigger) => t.injectable],
    ["stale", selected.stale, () => false],
  ] as const;
  const out: Output[] = [];
  for (const [kind, triggers, injects] of kinds) {
    for (const t of triggers) {
      const inject = injects(t);
      out.push({ file: t.file, kind, text: await text(t, kind, inject, opts), inject, ...(t.skill === undefined ? {} : { skill: t.skill }) });
    }
  }
  return out;
}

if (import.meta.main) {
  try {
    const outputs = await run(JSON.parse(readFileSync(0, "utf8")) as Input);
    for (const output of outputs) process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exitCode = 1;
  }
}
