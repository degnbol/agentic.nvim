// The pi adapter of triggers (pi/triggers/core.ts): acts on each file whose
// triggers match the cwd, the typed prompt, a tool's path, the new text of an
// edit or write, or the commands of a bash call and the files that its call
// analysis reads and writes, by the file's action for the event: a pointer once per session (hint), the file's text once per session,
// which counts as a read (inject), or a block of the call until the agent has read the file
// (required), with the file's text in the block of the first call. Trigger
// files are the markdown files and topic files under the doc directories
// (docRoots), the directories of the skills that pi loaded, and the guidance
// files beside each path of a call (guidanceFilesOf). A topic's hint lists its
// directory. Frontmatter form:
// ~/dotfiles/agents/skills/learn/references/editing-sidecars.md.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { dirname, isAbsolute } from "node:path";
import type { Analysis } from "../../call-analysis/index.ts";
import { toolEffects } from "../../call-analysis/tools.ts";
import { settingsAnalyser } from "../../lib/analyser.ts";
import { readPaths } from "../../lib/claims.ts";
import type { ExpandOptions } from "../../lib/expand.ts";
import { guidanceClaimed, requireGuidance } from "../../lib/guidance.ts";
import { guidanceText } from "../../lib/guidance-text.ts";
import { canonical } from "../../lib/paths.ts";
import { expandOptions } from "../../lib/settings.ts";
import { registerGate } from "../../permissions/gate.ts";
import {
  defaultExpandOptions,
  docRoots,
  fileEvent,
  guidanceFilesOf,
  hintText,
  matchEvent,
  mergeSelected,
  type Selected,
  skillBase,
  selectTriggers,
  type TriggerEvent,
} from "../../triggers/core.ts";
import { loadTable, matchedText, sidecarTriggers, type Trigger } from "../../triggers/match.ts";

const CUSTOM_TYPE = "trigger";
const CLAIM_TYPE = "trigger-claim";

/** Returns the text that names the file of `t`: for a skill, its command and path; else its hint. */
function triggerText(t: Trigger): string {
  if (t.skill === undefined) return hintText(t);
  return `Skill /skill:${t.skill}: ${t.file} (${matchedText(t)}).`;
}

/**
 * Returns the new text of a write or edit call: the content of a write, the
 * replacement strings of an edit joined by newlines; empty for an input
 * without them.
 *
 * @param input The tool input of a write or edit.
 */
function newText(input: { content?: unknown; edits?: unknown }): string {
  if (typeof input.content === "string") return input.content;
  if (!Array.isArray(input.edits)) return "";
  return input.edits.flatMap((e) => (typeof e?.newText === "string" ? [e.newText] : [])).join("\n");
}

/**
 * Returns the file events of a shell command: one per effect of its call
 * analysis with an absolute target (see {@link fileEvent}), without new
 * text. An effect is possible when its command data do not make it certain,
 * when it is in code that another command reads, or when its command may run
 * in more than one directory.
 *
 * @param analyse Analyses the command (`Analyser.analyse`).
 * @param command The command.
 * @param cwd The canonical cwd of the call.
 *
 * @returns The events; none when the analysis throws.
 */
function commandFileEvents(analyse: (src: string, cwd: string) => Analysis, command: string, cwd: string): TriggerEvent[] {
  let analysis: Analysis;
  try {
    analysis = analyse(command, cwd);
  } catch {
    return [];
  }
  return analysis.effects.flatMap((e) => {
    const target = e.path ?? e.dir;
    if (target === undefined || !isAbsolute(target)) return [];
    const cwds = e.leaf === undefined ? undefined : analysis.leaves[e.leaf]?.cwds;
    const possible = e.possible === true || e.readCode === true || (cwds?.length ?? 0) > 1;
    return fileEvent(cwd, e, "", possible) ?? [];
  });
}
/**
 * Returns the files that the trigger messages in the active context of the
 * session name (`hinted`), and of those the files whose text they hold
 * (`injected`).
 */
function messageFiles(ctx: ExtensionContext): { hinted: Set<string>; injected: Set<string> } {
  const out = { hinted: new Set<string>(), injected: new Set<string>() };
  for (const entry of ctx.sessionManager.buildContextEntries()) {
    if (entry.type !== "custom_message" || entry.customType !== CUSTOM_TYPE) continue;
    const details = entry.details as { files?: string[]; injected?: string[] } | undefined;
    for (const file of details?.files ?? []) out.hinted.add(file);
    for (const file of details?.injected ?? []) out.injected.add(file);
  }
  return out;
}

export default function (pi: ExtensionAPI) {
  const loadAnalyser = settingsAnalyser(pi);
  /** Files hinted in this runtime, which the session entries may not hold yet. */
  const sent = new Set<string>();
  /** Of `sent`, the files whose text was sent. */
  const sentInjected = new Set<string>();
  /** Hints of a prompt typed while idle, to send at the start of the next agent run. */
  let held: Selected | undefined;
  /** The errors that the user was told of. */
  const reported = new Set<string>();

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
   * Returns the trigger events of a tool call: for bash, its `command` event,
   * then the file events of its call analysis (none when the analyser does
   * not load); for pi's tools that take a path, the file event of the path
   * with the new text of an edit or write; none for another tool.
   *
   * @param toolName The tool's name.
   * @param input The tool's input.
   * @param cwd The canonical cwd of the call.
   */
  async function toolEvents(toolName: string, input: Record<string, unknown>, cwd: string): Promise<TriggerEvent[]> {
    if (toolName === "bash") {
      if (typeof input.command !== "string") return [];
      const command: TriggerEvent = { type: "command", cwd, command: input.command };
      const analyser = await loadAnalyser().catch(() => undefined);
      return [command, ...(analyser ? commandFileEvents((src, at) => analyser.analyse(src, at), input.command, cwd) : [])];
    }
    return (toolEffects(toolName, input, cwd)?.effects ?? []).flatMap((e) => fileEvent(cwd, e, newText(input)) ?? []);
  }

  /**
   * The trigger table of the doc directories of the cwd, of the skills that
   * pi loaded, and of the guidance files beside each of `paths`, or undefined
   * (reported to the user once) on a bad frontmatter.
   */
  async function table(ctx: ExtensionContext, paths: string[]): Promise<Trigger[] | undefined> {
    try {
      const cwd = canonical(ctx.cwd);
      const { fileLimit } = currentOptions();
      const skillDirs = pi.getCommands().flatMap((c) => {
        if (c.source !== "skill") return [];
        const dir = canonical(dirname(c.sourceInfo.path));
        return [{ dir, base: skillBase(cwd, dir) }];
      });
      const sidecars = [...new Set(paths.flatMap(guidanceFilesOf))].flatMap((file) => sidecarTriggers(file, fileLimit));
      return [...(await loadTable([...docRoots(cwd), ...skillDirs], fileLimit)), ...sidecars];
    } catch (err) {
      const { message } = err as Error;
      if (!reported.has(message)) ctx.ui.notify(`Triggers are off: ${message}`, "error");
      reported.add(message);
      return undefined;
    }
  }

  /**
   * Returns what the agent gets for the events of one call, merged (see
   * {@link selectTriggers} and {@link mergeSelected}), or undefined when the
   * trigger table does not load. The agent has seen the files that the
   * session hinted or claimed, and read the files whose text the active
   * context holds, from a read or a trigger message.
   */
  async function select(ctx: ExtensionContext, events: TriggerEvent[]): Promise<ReturnType<typeof mergeSelected> | undefined> {
    const paths = events.flatMap((e) => (e.type === "file" ? [e.path] : []));
    const triggers = await table(ctx, paths);
    if (!triggers) return undefined;
    const { hinted, injected } = messageFiles(ctx);
    const read = new Set([...readPaths(ctx), ...injected, ...sentInjected]);
    const parts = events.map((event) => {
      const matched = matchEvent(triggers, event);
      const claimed = [...matched.cwd, ...matched.target].filter((t) => guidanceClaimed(ctx, CLAIM_TYPE, t.file)).map((t) => t.file);
      const seen = new Set([...hinted, ...sent, ...claimed]);
      return { selected: selectTriggers(matched, event, { seen, read, stale: new Set() }), ...(event.type === "file" ? { target: event.path } : {}) };
    });
    return mergeSelected(parts);
  }

  /**
   * Returns a trigger message for the hints and injected files of `selected`,
   * or undefined when it has none, and adds their files to `sent`. A hint
   * gets its header line, an injected file its header line and guidance text.
   */
  async function hintMessage({ hints, injected }: Pick<Selected, "hints" | "injected">) {
    const triggers = [...hints, ...injected];
    if (!triggers.length) return undefined;
    for (const t of triggers) sent.add(t.file);
    for (const t of injected) sentInjected.add(t.file);
    const texts = await Promise.all([
      ...hints.map(async (t) => triggerText(t)),
      ...injected.map(async (t) => `${triggerText(t)}\n${await guidanceText(t.file, currentOptions())}`),
    ]);
    return {
      customType: CUSTOM_TYPE,
      content: texts.join("\n"),
      display: true,
      details: { files: triggers.map((t) => t.file), injected: injected.map((t) => t.file) },
    };
  }

  // A branch change or compaction rebuilds the context the session entries describe.
  const clearSent = async () => {
    sent.clear();
    sentInjected.clear();
  };
  pi.on("session_tree", clearSent);
  pi.on("session_compact", clearSent);

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") return;
    const selected = await select(ctx, [{ type: "prompt", cwd: canonical(ctx.cwd), text: event.text }]);
    if (!selected) return;
    if (!event.streamingBehavior) held = selected;
    else {
      const message = await hintMessage(selected);
      if (message) pi.sendMessage(message, { deliverAs: event.streamingBehavior });
    }
  });

  pi.on("before_agent_start", async () => {
    if (!held) return;
    const message = await hintMessage(held);
    held = undefined;
    if (message) return { message };
  });

  registerGate(pi, async (event, ctx) => {
    const events = await toolEvents(event.toolName, event.input as Record<string, unknown>, canonical(ctx.cwd));
    if (!events.length) return;
    const selected = await select(ctx, events);
    if (!selected) return;
    // A shell call's targets are not in its input as a path, so its block names them.
    const header = (t: Trigger) => {
      const targets = event.toolName === "bash" ? selected.targets.get(t.file) : undefined;
      return targets ? `${triggerText(t)} Applies to ${targets.join(", ")}.` : triggerText(t);
    };
    const { reason } = await requireGuidance(
      pi,
      ctx,
      event.toolCallId,
      selected.required.map((t) => ({ file: t.file, header: header(t), inject: t.injectable })),
      { ...currentOptions(), claimType: CLAIM_TYPE },
    );
    const message = await hintMessage(selected);
    if (message) pi.sendMessage(message, { deliverAs: "steer" });
    if (reason !== undefined) return { block: true, reason };
  });
}
