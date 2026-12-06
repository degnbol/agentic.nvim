// Points the agent once per session to each doc file whose triggers match the
// cwd, the typed prompt, a tool's path or the commands of a bash call, and
// blocks an edit or write of a path that a `require: edit` doc file matches
// until the agent has read that file. A doc file is a markdown file with
// triggers, other than a SKILL.md or an editing sidecar, under a directory of
// the setting `docHints.roots` or of a skill that pi loaded. A doc file with
// `inject: true` sends its text and inclusions instead of the pointer: in the
// block of the first edit with `require: edit`, else in its hints.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { dirname } from "node:path";
import { readPaths } from "../../lib/claims.ts";
import type { ExpandOptions } from "../../lib/expand.ts";
import { guidanceClaimed, guidanceText, requireGuidance } from "../../lib/guidance.ts";
import { registerGate } from "../../permissions/gate.ts";
import { canonical, isUnderTmp, toolPath } from "../../lib/paths.ts";
import { expandOptions, settingPaths } from "../../lib/settings.ts";
import { loadTable, matchCommands, matchCwd, matchPath, matchWords, type Trigger } from "./match.ts";

const CUSTOM_TYPE = "doc-hint";
const CLAIM_TYPE = "doc-hint-claim";
const PATH_TOOLS = new Set(["read", "edit", "write", "grep", "find", "ls"]);

/** Returns the hint text that points to the doc file of `t`. */
function hintLine(t: Trigger): string {
  return `Doc: ${t.file} (matched ${t.kind.slice(0, -1)} "${t.pattern}").`;
}

/** Returns the doc files that doc-hint messages in the active context of the session hinted. */
function hintedFiles(ctx: ExtensionContext): Set<string> {
  const hinted = new Set<string>();
  for (const entry of ctx.sessionManager.buildContextEntries()) {
    if (entry.type === "custom_message" && entry.customType === CUSTOM_TYPE)
      for (const file of (entry.details as { files?: string[] } | undefined)?.files ?? []) hinted.add(file);
  }
  return hinted;
}

export default function (pi: ExtensionAPI) {
  /** Doc files hinted in this runtime, which the session entries may not hold yet. */
  const sent = new Set<string>();
  /** Word triggers of a prompt typed while idle, to send at the start of the next agent run. */
  let heldWords: Trigger[] = [];
  let reported = false;

  /** The expansion options of the settings, without their problem. */
  function currentOptions(): ExpandOptions {
    // The inject extension reports the problem.
    const { problem: _, ...options } = expandOptions(pi.getSettings());
    return options;
  }

  /**
   * The trigger table of the directories of the setting `docHints.roots` and
   * of the skills that pi loaded, or undefined (reported to the user once) on
   * a bad setting or frontmatter.
   */
  function table(ctx: ExtensionContext): Trigger[] | undefined {
    try {
      const roots = settingPaths((pi.getSettings() as { docHints?: { roots?: unknown } }).docHints?.roots);
      if (roots === undefined) throw new Error("Settings: docHints.roots must be a list of absolute or ~/ paths.");
      const skillDirs = pi.getCommands().flatMap((c) => (c.source === "skill" ? [canonical(dirname(c.sourceInfo.path))] : []));
      return loadTable([...roots, ...skillDirs], currentOptions().fileLimit);
    } catch (err) {
      if (!reported) ctx.ui.notify(`Doc hints are off: ${(err as Error).message}`, "error");
      reported = true;
      return undefined;
    }
  }

  /** Returns the hint line of `t`, followed by the guidance text of its doc file. */
  async function guidance(t: Trigger): Promise<string> {
    return `${hintLine(t)}\n${await guidanceText(t.file, currentOptions())}`;
  }

  /** The triggers whose doc file the session has neither hinted, claimed nor read. */
  function unseen(ctx: ExtensionContext, triggers: Trigger[]): Trigger[] {
    const hinted = hintedFiles(ctx);
    const read = readPaths(ctx);
    return triggers.filter(
      (t) => !hinted.has(t.file) && !read.has(t.file) && !sent.has(t.file) && !guidanceClaimed(ctx, CLAIM_TYPE, t.file),
    );
  }

  /**
   * Returns a doc-hint message for `triggers` and adds their doc files to
   * `sent`. A trigger with `inject` and without `require` gets its guidance
   * text, any other its hint line.
   */
  async function hintMessage(triggers: Trigger[]) {
    for (const t of triggers) sent.add(t.file);
    const texts = await Promise.all(triggers.map((t) => (t.inject && !t.require ? guidance(t) : hintLine(t))));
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
    const triggers = table(ctx);
    if (!triggers) return;
    const hits = unseen(ctx, matchCwd(triggers, ctx.cwd));
    // nextTurn holds the hint until the next prompt, so opening a session
    // writes nothing to its file; an idle sendMessage appends at once.
    if (hits.length) pi.sendMessage(await hintMessage(hits), { deliverAs: "nextTurn" });
  });

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") return;
    const triggers = table(ctx);
    if (!triggers) return;
    const hits = unseen(ctx, matchWords(triggers, event.text));
    if (!hits.length) return;
    if (event.streamingBehavior) pi.sendMessage(await hintMessage(hits), { deliverAs: event.streamingBehavior });
    else heldWords = hits;
  });

  pi.on("before_agent_start", async () => {
    if (!heldWords.length) return;
    const message = await hintMessage(heldWords);
    heldWords = [];
    return { message };
  });

  registerGate(pi, async (event, ctx) => {
    const triggers = table(ctx);
    if (!triggers) return;
    const input = event.input as { path?: unknown; command?: unknown };
    let matched: Trigger[];
    let target: string | undefined;
    if (event.toolName === "bash" && typeof input.command === "string") {
      matched = matchCommands(triggers, input.command);
    } else if (PATH_TOOLS.has(event.toolName)) {
      target = canonical(toolPath(typeof input.path === "string" ? input.path : "", ctx.cwd));
      matched = matchPath(triggers, target, ctx.cwd).filter((t) => t.file !== target);
    } else {
      return;
    }
    const editsTarget = target !== undefined && (event.toolName === "edit" || event.toolName === "write") && !isUnderTmp(target);
    const required = editsTarget ? matched.filter((t) => t.require) : [];
    const { reason, blocked } = await requireGuidance(
      pi,
      ctx,
      event.toolCallId,
      required.map((t) => ({ file: t.file, header: hintLine(t), inject: t.inject })),
      { ...currentOptions(), claimType: CLAIM_TYPE },
    );
    const hits = unseen(ctx, matched.filter((t) => !blocked.includes(t.file)));
    if (hits.length) pi.sendMessage(await hintMessage(hits), { deliverAs: "steer" });
    if (reason !== undefined) return { block: true, reason };
  });
}
