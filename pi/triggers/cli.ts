// The Claude Code adapter of triggers (core.ts), as a command for a hook.
// Reads one Input as JSON on stdin, and writes one Output as a JSON line per
// file that the agent gets.
//
// Trigger files: the doc directories (docRoots), and the skills directories
// that Claude Code reads: $CLAUDE_CONFIG_DIR/skills (default ~/.claude/skills)
// and .claude/skills of the cwd and its ancestors. Relative `paths` entries
// of the user directories resolve against the root of the git work tree of
// the cwd. A loaded or expanded skill counts as a read of its SKILL.md, a
// precompact skill as stale. Env AGENT_TRIGGERS_TRUSTED_DIRS (`:`-separated)
// sets the trusted directories of inclusions. The tables are cached in $XDG_CACHE_HOME/agent-triggers/; an
// error of a cache write goes to stderr, and the exit status stays 0.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ExpandOptions } from "../lib/expand.ts";
import { canonical, expandHome, gitRoot, xdgCacheHome } from "../lib/paths.ts";
import { ancestorRoots, defaultExpandOptions, docRoots, hintText, matchEvent, pointerLine, selectTriggers, type TriggerEvent } from "./core.ts";
import { loadTable, type Trigger } from "./match.ts";

/** The input of {@link run}. */
export interface Input {
  /** The event, its paths absolute or relative to its cwd. */
  event: TriggerEvent;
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
  /** Whether the file has `inject` and is no skill: a required text holds the file's text. */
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
 * Returns the text that the agent gets for `t`. For a skill: a reminder to
 * load it, or for `stale` to load it again. For a doc file: its pointer line,
 * followed by its guidance text when it has `inject` and is required or has
 * no `require`. Else for a required file, its pointer line and a request to
 * read it before the edit. For another file, its hint.
 *
 * @param t The trigger.
 * @param kind How the agent gets the file of `t`.
 * @param opts The expansion options of the guidance text.
 */
async function text(t: Trigger, kind: Output["kind"], opts: ExpandOptions): Promise<string> {
  const match = `matched ${t.kind.slice(0, -1)} "${t.pattern}"`;
  if (t.skill !== undefined) {
    if (kind === "stale")
      return `/${t.skill} was loaded before the last compaction — only the head of SKILL.md (up to 5k tokens) is preserved. Re-invoke the Skill tool if you need the full content.`;
    if (kind === "required") return `Load /${t.skill} skill first (${match}).`;
    return t.kind === "paths" ? `Skill /${t.skill} (${match}): load it before editing files like this.` : `Skill /${t.skill} (${match}).`;
  }
  if (t.inject && (kind === "required" || !t.require)) {
    // Imported here: its dependencies load only for an injected text.
    const { guidanceText } = await import("../lib/guidance-text.ts");
    return `${pointerLine(t)}\n${await guidanceText(t.file, opts)}`;
  }
  return kind === "required" ? `${pointerLine(t)} Read it before this edit.` : hintText(t);
}

/**
 * Returns the files that the agent gets for the event of `input`, hints
 * first, then required and stale files.
 *
 * @param input The event and the state of the agent.
 *
 * @throws {Error} On a trigger file with a frontmatter not of the form.
 */
export async function run(input: Input): Promise<Output[]> {
  const cwd = canonical(input.event.cwd);
  const event = { ...input.event, cwd } as TriggerEvent;
  if (event.type === "tool" && event.path !== undefined) event.path = canonical(resolve(cwd, event.path));
  const home = canonical(homedir());
  const claudeSkills = join(process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"), "skills");
  const opts = options();
  const roots = [...docRoots(cwd), { dir: claudeSkills, base: gitRoot(cwd) }, ...ancestorRoots(cwd, join(".claude", "skills"))];
  const cache = { dir: join(xdgCacheHome(), "agent-triggers"), onError: (err: Error) => process.stderr.write(`The trigger cache is not written: ${err.message}\n`) };
  const table = await loadTable(roots, opts.fileLimit, cache);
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
    ["hint", selected.hints],
    ["required", selected.required],
    ["stale", selected.stale],
  ] as const;
  const out: Output[] = [];
  for (const [kind, triggers] of kinds) {
    for (const t of triggers)
      out.push({ file: t.file, kind, text: await text(t, kind, opts), inject: t.inject && t.skill === undefined, ...(t.skill === undefined ? {} : { skill: t.skill }) });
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
