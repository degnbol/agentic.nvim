// The pi adapter of triggers (pi/triggers/core.ts): points the agent once per
// session to each file whose triggers match the cwd, the typed prompt, a
// tool's path, the new text of an edit or write (`edits[].newText`,
// `content`) or the commands of a bash call, and blocks an edit or write
// that a `require: edit` file matches by path or new text until the agent
// has read that file. Trigger files are the markdown files and topic files under the doc
// directories (docRoots) and the directories of the skills that pi loaded. A
// topic's hint lists its directory. A file with
// `inject: true` sends its text and inclusions instead of the pointer: in the
// block of the first edit with `require: edit`, else in its hints.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { dirname } from "node:path";
import { readPaths } from "../../lib/claims.ts";
import type { ExpandOptions } from "../../lib/expand.ts";
import { guidanceClaimed, requireGuidance } from "../../lib/guidance.ts";
import { guidanceText } from "../../lib/guidance-text.ts";
import { canonical, toolPath } from "../../lib/paths.ts";
import { expandOptions } from "../../lib/settings.ts";
import { registerGate } from "../../permissions/gate.ts";
import { defaultExpandOptions, docRoots, hintText, matchEvent, skillBase, selectTriggers, type TriggerEvent } from "../../triggers/core.ts";
import { loadTable, matchedText, type Trigger } from "../../triggers/match.ts";

const CUSTOM_TYPE = "trigger";
const CLAIM_TYPE = "trigger-claim";
const PATH_TOOLS = new Set(["read", "edit", "write", "grep", "find", "ls"]);

/** Returns the text that names the file of `t`: for a skill, its command and path; else its hint. */
function triggerText(t: Trigger): string {
  if (t.skill === undefined) return hintText(t);
  return `Skill /skill:${t.skill}: ${t.file} (${matchedText(t)}).`;
}

/**
 * Returns the new text of a write or edit call: the content of a write, the
 * replacement strings of an edit joined by newlines, or undefined for
 * another tool or input.
 *
 * @param toolName The tool.
 * @param input The tool input.
 */
function newText(toolName: string, input: { content?: unknown; edits?: unknown }): string | undefined {
  if (toolName === "write") return typeof input.content === "string" ? input.content : undefined;
  if (toolName !== "edit" || !Array.isArray(input.edits)) return undefined;
  return input.edits.flatMap((e) => (typeof e?.newText === "string" ? [e.newText] : [])).join("\n");
}

/** Returns the files that the trigger messages in the active context of the session point to. */
function hintedFiles(ctx: ExtensionContext): Set<string> {
  const hinted = new Set<string>();
  for (const entry of ctx.sessionManager.buildContextEntries()) {
    if (entry.type === "custom_message" && entry.customType === CUSTOM_TYPE)
      for (const file of (entry.details as { files?: string[] } | undefined)?.files ?? []) hinted.add(file);
  }
  return hinted;
}

export default function (pi: ExtensionAPI) {
  /** Files hinted in this runtime, which the session entries may not hold yet. */
  const sent = new Set<string>();
  /** Hints of a prompt typed while idle, to send at the start of the next agent run. */
  let held: Trigger[] = [];
  /** Whether the user was told that triggers are off. */
  let reported = false;

  /**
   * The expansion options of the settings, without their problem. Without
   * `injection.trustedDirs`, the trusted directories of the core defaults.
   */
  function currentOptions(): ExpandOptions {
    const settings = pi.getSettings();
    // The inject extension reports the problem.
    const { problem: _, ...options } = expandOptions(settings);
    const injection = (settings as { injection?: { trustedDirs?: unknown } }).injection;
    return injection?.trustedDirs === undefined ? { ...options, trustedDirs: defaultExpandOptions().trustedDirs } : options;
  }

  /**
   * The trigger table of the doc directories of the cwd and of the skills
   * that pi loaded, or undefined (reported to the user once) on a bad
   * frontmatter.
   */
  async function table(ctx: ExtensionContext): Promise<Trigger[] | undefined> {
    try {
      const cwd = canonical(ctx.cwd);
      const skillDirs = pi.getCommands().flatMap((c) => {
        if (c.source !== "skill") return [];
        const dir = canonical(dirname(c.sourceInfo.path));
        return [{ dir, base: skillBase(cwd, dir) }];
      });
      return await loadTable([...docRoots(cwd), ...skillDirs], currentOptions().fileLimit);
    } catch (err) {
      if (!reported) ctx.ui.notify(`Triggers are off: ${(err as Error).message}`, "error");
      reported = true;
      return undefined;
    }
  }

  /**
   * Returns what the agent gets for `event` (see {@link selectTriggers}), or
   * undefined when the trigger table does not load. The agent has seen the
   * files that the session hinted or claimed, and read the files whose text
   * the active context holds.
   */
  async function select(ctx: ExtensionContext, event: TriggerEvent) {
    const triggers = await table(ctx);
    if (!triggers) return undefined;
    const matched = matchEvent(triggers, event);
    const claimed = [...matched.cwd, ...matched.target].filter((t) => guidanceClaimed(ctx, CLAIM_TYPE, t.file)).map((t) => t.file);
    const seen = new Set([...hintedFiles(ctx), ...sent, ...claimed]);
    return selectTriggers(matched, event, { seen, read: readPaths(ctx), stale: new Set() });
  }

  /**
   * Returns a trigger message for `triggers` and adds their files to `sent`.
   * A trigger with `inject` and without `require` gets its header line and
   * guidance text, any other its header line.
   */
  async function hintMessage(triggers: Trigger[]) {
    for (const t of triggers) sent.add(t.file);
    const texts = await Promise.all(
      triggers.map(async (t) => (t.inject && !t.require ? `${triggerText(t)}\n${await guidanceText(t.file, currentOptions())}` : triggerText(t))),
    );
    return {
      customType: CUSTOM_TYPE,
      content: texts.join("\n"),
      display: true,
      details: { files: triggers.map((t) => t.file) },
    };
  }

  // A branch change or compaction rebuilds the context the session entries describe.
  pi.on("session_tree", async () => sent.clear());
  pi.on("session_compact", async () => sent.clear());

  pi.on("session_start", async (_event, ctx) => {
    const hints = (await select(ctx, { type: "start", cwd: canonical(ctx.cwd) }))?.hints ?? [];
    // nextTurn holds the hint until the next prompt, so opening a session
    // writes nothing to its file; an idle sendMessage appends at once.
    if (hints.length) pi.sendMessage(await hintMessage(hints), { deliverAs: "nextTurn" });
  });

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") return;
    const hints = (await select(ctx, { type: "prompt", cwd: canonical(ctx.cwd), text: event.text }))?.hints ?? [];
    if (!hints.length) return;
    if (event.streamingBehavior) pi.sendMessage(await hintMessage(hints), { deliverAs: event.streamingBehavior });
    else held = hints;
  });

  pi.on("before_agent_start", async () => {
    if (!held.length) return;
    const message = await hintMessage(held);
    held = [];
    return { message };
  });

  registerGate(pi, async (event, ctx) => {
    const input = event.input as { path?: unknown; command?: unknown; content?: unknown; edits?: unknown };
    const cwd = canonical(ctx.cwd);
    let triggerEvent: TriggerEvent;
    if (event.toolName === "bash" && typeof input.command === "string") {
      triggerEvent = { type: "tool", cwd, command: input.command, edit: false };
    } else if (PATH_TOOLS.has(event.toolName)) {
      const path = canonical(toolPath(typeof input.path === "string" ? input.path : "", ctx.cwd));
      triggerEvent = { type: "tool", cwd, path, text: newText(event.toolName, input), edit: event.toolName === "edit" || event.toolName === "write" };
    } else {
      return;
    }
    const selected = await select(ctx, triggerEvent);
    if (!selected) return;
    const { reason } = await requireGuidance(
      pi,
      ctx,
      event.toolCallId,
      selected.required.map((t) => ({ file: t.file, header: triggerText(t), inject: t.inject })),
      { ...currentOptions(), claimType: CLAIM_TYPE },
    );
    if (selected.hints.length) pi.sendMessage(await hintMessage(selected.hints), { deliverAs: "steer" });
    if (reason !== undefined) return { block: true, reason };
  });
}
