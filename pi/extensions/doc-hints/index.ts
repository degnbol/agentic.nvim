// Points the agent once per session to each doc file whose triggers match the
// cwd, the typed prompt, a tool's path or the commands of a bash call, and
// blocks an edit or write of a path that a `require: edit` doc file matches
// until the agent has read that file. A doc file is a markdown file with
// triggers, other than a SKILL.md, under a directory of the setting
// `docHints.roots` or of a skill that pi loaded. A doc file with
// `inject: true` sends its text and inclusions instead of the pointer: in the
// block of the first edit with `require: edit`, else in its hints.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { claim, claimOf, sameMessage } from "../../lib/claims.ts";
import { expand, type ExpandOptions } from "../../lib/expand.ts";
import { splitFrontmatter } from "../../lib/frontmatter.ts";
import { registerGate } from "../../permissions/gate.ts";
import { canonical, expandHome, isUnderTmp } from "../../lib/paths.ts";
import { expandOptions, settingPaths } from "../../lib/settings.ts";
import { loadTable, matchCommands, matchCwd, matchPath, matchWords, type Trigger } from "./match.ts";

const CUSTOM_TYPE = "doc-hint";
const CLAIM_TYPE = "doc-hint-claim";
const PATH_TOOLS = new Set(["read", "edit", "write", "grep", "find", "ls"]);

/** Returns the hint text that points to the doc file of `t`. */
function hintLine(t: Trigger): string {
  return `Doc: ${t.file} (matched ${t.kind.slice(0, -1)} "${t.pattern}").`;
}

/** Returns the claim key of an injected doc file. */
function claimKey(file: string): string {
  return `inject:${file}`;
}

/**
 * Returns the guidance text of a doc file: its body, then the expansion of
 * its inclusions. Body and included text together are at most
 * `opts.totalLimit` characters.
 *
 * Args:
 *     file: The doc file.
 *     opts: The trusted directories and the size limits.
 */
export async function docGuidance(file: string, opts: ExpandOptions): Promise<string> {
  const { body } = splitFrontmatter(readFileSync(file, "utf8"));
  const expansion = await expand(file, { first: 1, last: Infinity }, { ...opts, totalLimit: opts.totalLimit - body.length });
  return [body.trimEnd(), expansion].filter(Boolean).join("\n\n");
}

/**
 * Returns the doc files that the active context of the session has hinted
 * (doc-hint messages) and the files it has read (successful read calls), as
 * canonical paths.
 */
function sessionState(ctx: ExtensionContext): { hinted: Set<string>; read: Set<string> } {
  const hinted = new Set<string>();
  const read = new Set<string>();
  const readPaths = new Map<string, string>();
  for (const entry of ctx.sessionManager.buildContextEntries()) {
    if (entry.type === "custom_message" && entry.customType === CUSTOM_TYPE) {
      for (const file of (entry.details as { files?: string[] } | undefined)?.files ?? []) hinted.add(file);
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      for (const block of entry.message.content) {
        if (block.type === "toolCall" && block.name === "read" && typeof block.arguments.path === "string")
          readPaths.set(block.id, block.arguments.path);
      }
    } else if (entry.type === "message" && entry.message.role === "toolResult" && !entry.message.isError) {
      const path = readPaths.get(entry.message.toolCallId);
      if (path !== undefined) read.add(canonical(resolve(ctx.cwd, expandHome(path))));
    }
  }
  return { hinted, read };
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
    return `${hintLine(t)}\n${await docGuidance(t.file, currentOptions())}`;
  }

  /** The triggers whose doc file the session has neither hinted, claimed nor read. */
  function unseen(ctx: ExtensionContext, triggers: Trigger[]): Trigger[] {
    const { hinted, read } = sessionState(ctx);
    return triggers.filter(
      (t) => !hinted.has(t.file) && !read.has(t.file) && !sent.has(t.file) && claimOf(ctx, CLAIM_TYPE, claimKey(t.file)) === undefined,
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
    if (hits.length) pi.sendMessage(await hintMessage(hits));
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
      const path = typeof input.path === "string" ? expandHome(input.path) : "";
      target = canonical(resolve(ctx.cwd, path));
      matched = matchPath(triggers, path, ctx.cwd).filter((t) => t.file !== target);
    } else {
      return;
    }
    const editsTarget = target !== undefined && (event.toolName === "edit" || event.toolName === "write") && !isUnderTmp(target);
    const { read } = sessionState(ctx);
    const blockers: Trigger[] = [];
    const injected: Trigger[] = [];
    const pointers: string[] = [];
    for (const t of editsTarget ? matched.filter((t) => t.require && !read.has(t.file)) : []) {
      const claimer = t.inject ? claimOf(ctx, CLAIM_TYPE, claimKey(t.file)) : undefined;
      if (!t.inject) pointers.push(`${hintLine(t)} Read it before this edit.`);
      else if (claimer === undefined) injected.push(t);
      else if (sameMessage(ctx, claimer, event.toolCallId))
        pointers.push(`Blocked until the guidance in the block of a sibling call is read: \`${t.file}\`.`);
      // A claim of an earlier assistant message counts as read.
      else continue;
      blockers.push(t);
    }
    // The claims follow the guidance texts, so a text that fails to build leaves no claim.
    const texts = await Promise.all(injected.map(guidance));
    for (const t of injected) claim(pi, CLAIM_TYPE, claimKey(t.file), event.toolCallId);
    const hits = unseen(ctx, matched.filter((t) => !blockers.includes(t)));
    if (hits.length) pi.sendMessage(await hintMessage(hits), { deliverAs: "steer" });
    if (blockers.length) return { block: true, reason: [...texts, pointers.join("\n")].filter(Boolean).join("\n\n") };
  });
}
