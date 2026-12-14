// pi extension loaded by agentic.nvim (`pi --extension`): the permission
// decision of every tool call (`decide.ts`), with the prompt where it leaves a
// call undecided, the `/grant` command, and the records a UI shows
// (`records.ts`).
//
// pi runs `tool_call` handlers in load order (`ExtensionRunner.emitToolCall`)
// and loads `--extension` paths before the extensions of the settings
// (`DefaultResourceLoader`, `mergePaths(cli, enabled)`), so this handler runs
// before the `tool_call` handlers of other extensions. Those that must act
// before the decision listen to `GATE_CHANNEL` (`gate.ts`). After the gates,
// the extension that registers a tool pi does not know can declare the
// call's target on `TARGET_CHANNEL` (`lib/target.ts`, `declaredTargets`).
// The other `tool_call` handlers run after the decision, and
// can change the input after it was approved: the `tool_execution_end` check
// reports that.
//
// A patched pi-claude-bridge emits Claude Code's auto mode verdict for each
// tool call on `claude-bridge:safeguard` before pi's `tool_call`.
import { readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { claim, claimedOutside } from "../lib/claims.ts";
import { deepFreeze } from "../lib/object.ts";
import { TARGET_CHANNEL, type TargetQuery } from "../lib/target.ts";
import type { Safeguard } from "./automode.ts";
import { type Cause, cause, type Verdict } from "./cause.ts";
import { type Config, configPath, loadConfig } from "./config.ts";
import { type Decision, decide, withoutPrompt } from "./decide.ts";
import { isUnder, sameFile } from "../lib/paths.ts";
import { blockedReason, gateBlock } from "./gate.ts";
import { addGrant, addGrantsQuietly, grantToggles } from "./grants/command.ts";
import { type EditRecord, editableText, editRecords, type Replacement } from "./grants/edits.ts";
import { resolvePath, tmpRoots } from "./grants/scope.ts";
import { DECISION_ENTRY, decisionRecord, REQUEST_ENTRY, type RequestRecord, rejectReason } from "./records.ts";
import bundledRules from "./rules.json" with { type: "json" };
import { nodeFileAccess } from "./shell/readers/index.ts";
import { loadPython, loadZsh } from "./shell/parse.ts";
import { SessionState } from "./state.ts";
import type { SteerEnv } from "./steer.ts";
import { approvedInput, type ToolKind, toolKind, toolTarget } from "./tools.ts";

/** The prompt's options, by answer. */
export const LABELS = {
  allow_once: "Allow once",
  allow_always: "Allow always",
  reject_once: "Reject once",
  reject_always: "Reject always",
} as const;

/** The custom entry type of the keys that steer rejections claim. */
export const STEER_CLAIM = "agentic-permission-steer";

/** The directory of `web-tree-sitter.wasm`, `zsh.wasm` and `grammars/`: `pi/dist/`, from the source and from the bundle in it. */
const WASM_DIR = fileURLToPath(new URL("../dist/", import.meta.url));

/** The plugin's `pi/` directory, symlinks resolved: from the source and from the bundle in `pi/dist/`. */
const PI_DIR = realpathSync(fileURLToPath(new URL("../", import.meta.url)));

/**
 * Whether a tool's source is a file of the plugin's `pi/` directory.
 *
 * @param sourcePath The tool's `sourceInfo.path`: the extension path as pi was
 *                   given it, or a synthetic path such as `<sdk:name>`.
 *
 * @returns True when the path exists and, symlinks resolved, is under `pi/`.
 */
export function isBundled(sourcePath: string): boolean {
  if (!isAbsolute(sourcePath)) return false;
  try {
    return isUnder(realpathSync(sourcePath), PI_DIR);
  } catch {
    return false;
  }
}

/**
 * Why pi's shell is not the one the shell check models.
 *
 * @param shellPath pi's `shellPath` setting.
 *
 * @returns The reason, or undefined when pi runs commands with zsh.
 */
export function shellMismatch(shellPath: string | undefined): string | undefined {
  if (shellPath === undefined || basename(shellPath) !== "zsh") return `pi runs commands with ${shellPath ?? "its default shell"}, and the check models zsh`;
  return undefined;
}

/**
 * The prompt's title: the tool and what it acts on.
 *
 * @param toolName The tool.
 * @param input The call's input.
 *
 * @returns The title.
 */
function promptTitle(toolName: string, input: Record<string, unknown>): string {
  const target = typeof input.command === "string" ? input.command : typeof input.path === "string" ? input.path : JSON.stringify(input);
  return `Allow ${toolName}: ${target}`;
}

/**
 * Asks the extensions that listen to `TARGET_CHANNEL` for a tool call's
 * target (`TargetQuery`).
 *
 * @param pi The extension API.
 * @param event The tool call.
 * @param ctx The handler context.
 * @param toolSource The `sourceInfo.path` of the tool that pi runs under the
 *                   call's name; undefined when pi has none.
 *
 * @returns A copy of each target that the tool's own extension pushed while
 *          the emit ran, taken when it returns; a target that cannot be
 *          copied gives null. None when the call's input changed meanwhile.
 */
export function declaredTargets(pi: ExtensionAPI, event: ToolCallEvent, ctx: ExtensionContext, toolSource: string | undefined): unknown[] {
  const input = deepFreeze(structuredClone(event.input as Record<string, unknown>));
  const query: TargetQuery = { toolName: event.toolName, input, cwd: ctx.cwd, targets: [] };
  pi.events.emit(TARGET_CHANNEL, query);
  const own = query.targets.filter((d) => toolSource !== undefined && typeof d?.source === "string" && sameFile(d.source, toolSource));
  const targets = own.map((d) => {
    try {
      return structuredClone(d.target);
    } catch {
      return null;
    }
  });
  return isDeepStrictEqual(input, event.input) ? targets : [];
}

/**
 * The records of the lines an edit will write.
 *
 * @param input The edit call's input.
 * @param cwd The absolute directory that a relative path resolves against.
 *
 * @returns The records, or none when the file cannot be read or a replacement is
 *          not found exactly once.
 */
function pendingEditRecords(input: Record<string, unknown>, cwd: string): EditRecord[] {
  const target = toolTarget("edit", input, cwd);
  const path = target.kind === "edit" ? resolvePath(target.paths[0]!) : undefined;
  if (path === undefined || !Array.isArray(input.edits)) return [];
  try {
    return editRecords(path, editableText(readFileSync(path, "utf8")), input.edits as Replacement[]);
  } catch {
    // A file that cannot be read gives no owned lines: a later grant check of them refuses.
    return [];
  }
}

/**
 * The steer check's environment of a tool call.
 *
 * @param pi The extension API.
 * @param ctx The handler context.
 * @param toolCallId The id of the tool call.
 * @param tmpRoots The temp roots, in literal and resolved form.
 *
 * @returns The environment. Its claimed keys leave out the claims of the
 *          call's own assistant message.
 */
function steerEnv(pi: ExtensionAPI, ctx: ExtensionContext, toolCallId: string, tmpRoots: readonly string[]): SteerEnv {
  const all = pi.getAllTools();
  const kinds = new Map<string, ToolKind>();
  for (const name of pi.getActiveTools()) {
    const tool = all.find((t) => t.name === name);
    const kind = toolKind(name, tool !== undefined && isBundled(tool.sourceInfo.path));
    if (kind !== undefined) kinds.set(name, kind);
  }
  return { kinds, tmpRoots, fs: nodeFileAccess, claimed: claimedOutside(ctx, STEER_CLAIM, toolCallId) };
}

/**
 * Registers the decision of every tool call and the `/grant` command.
 *
 * @param pi The extension API.
 */
export default function (pi: ExtensionAPI) {
  const agentDir = getAgentDir();
  const settingsPath = configPath(agentDir);
  const roots = tmpRoots();
  let state = new SessionState();
  const safeguards = new Map<string, Safeguard>();
  /** Per allowed tool call: a copy of the approved part of its input (`approvedInput`), and the input object that pi runs. */
  const approved = new Map<string, { toolName: string; copy: unknown; live: Record<string, unknown> }>();

  const config = (): Config => loadConfig(bundledRules, settingsPath);

  pi.on("session_start", (_event, ctx) => {
    state = new SessionState();
    safeguards.clear();
    approved.clear();
    try {
      addGrantsQuietly(state.scopes, config().options.defaultGrant, ctx.cwd);
    } catch (error) {
      ctx.ui.notify(`agentic permissions: no default grants: ${(error as Error).message}`, "error");
    }
  });

  pi.events.on("claude-bridge:safeguard", (data) => {
    const { toolCallId, outcome, citedRule } = data as Safeguard & { toolCallId: string };
    safeguards.set(toolCallId, { outcome, ...(citedRule ? { citedRule } : {}) });
  });
  pi.on("turn_end", () => safeguards.clear());

  pi.on("tool_call", async (event, ctx) => {
    const id = event.toolCallId;
    const safeguard = safeguards.get(id);
    safeguards.delete(id);
    const input = event.input as Record<string, unknown>;
    const record = (allow: boolean, causes: Cause[], decision?: Decision) =>
      pi.appendEntry(DECISION_ENTRY, decisionRecord(id, allow, causes, input, decision?.analysis));

    const block = await gateBlock(pi.events, event, ctx);
    if (block) {
      record(false, [cause("gate", { ...(block.reason ? { detail: block.reason } : {}) })]);
      return { ...block, reason: blockedReason(event.toolName, block.reason) };
    }

    let decision: Decision | undefined;
    let verdict: Verdict;
    try {
      const { rules, options } = config();
      const settings = pi.getSettings();
      const tool = pi.getAllTools().find((t) => t.name === event.toolName);
      decision = await decide(event.toolName, input, state, {
        cwd: ctx.cwd,
        options,
        loadShell: async () => ({ parser: await loadZsh(WASM_DIR), python: await loadPython(WASM_DIR), rules }),
        shellMismatch: shellMismatch(settings.shellPath),
        shellPrefix: settings.shellCommandPrefix,
        tmpRoots: roots,
        protectedPaths: [agentDir, settingsPath],
        safeguard,
        bundled: tool !== undefined && isBundled(tool.sourceInfo.path),
        declared: declaredTargets(pi, event, ctx, tool?.sourceInfo.path),
        ...(event.toolName === "bash" ? { steer: steerEnv(pi, ctx, id, roots) } : {}),
      });
      for (const key of decision.claims ?? []) claim(pi, STEER_CLAIM, key, id);
      state.flags = decision.flags;
      verdict = decision.verdict;
    } catch (error) {
      verdict = { allow: undefined, causes: [cause("error", { detail: `the permission config does not load: ${(error as Error).message}` })] };
    }
    if (!ctx.hasUI) verdict = withoutPrompt(verdict);

    let { allow, causes } = verdict;
    if (allow === undefined) {
      const request: RequestRecord = {
        toolCallId: id,
        toolName: event.toolName,
        input,
        cwd: ctx.cwd,
        causes,
        ...(safeguard?.citedRule ? { citedRule: safeguard.citedRule } : {}),
      };
      pi.appendEntry(REQUEST_ENTRY, request);
      const answer = await ctx.ui.select(promptTitle(event.toolName, input), Object.values(LABELS), {
        signal: ctx.signal,
        blockedKind: "permission",
      });
      allow = answer === LABELS.allow_once || answer === LABELS.allow_always;
      causes = [cause(answer === undefined ? "prompt-cancel" : allow ? "prompt-allow" : "prompt-reject")];
      if (decision && (answer === LABELS.allow_always || answer === LABELS.reject_always)) state.remember(decision, allow);
    }

    record(allow, causes, decision);
    if (!allow) return { block: true, reason: blockedReason(event.toolName, rejectReason(causes)) };
    if (event.toolName === "edit") state.recordPendingEdit(id, pendingEditRecords(input, ctx.cwd));
    approved.set(id, { toolName: event.toolName, copy: structuredClone(approvedInput(event.toolName, input)), live: input });
    return undefined;
  });

  pi.on("tool_execution_end", (event, ctx) => {
    const id = event.toolCallId;
    const ran = event.durationMs !== undefined;
    state.endEdit(id, ran && !event.isError);
    const entry = approved.get(id);
    approved.delete(id);
    if (!ran || (entry && isDeepStrictEqual(entry.copy, approvedInput(entry.toolName, entry.live)))) return;
    const what = entry ? "ran with input that differs from the approved input" : "ran with no permission decision";
    ctx.ui.notify(`Tool call ${id} (${event.toolName}) ${what}`, "error");
  });

  pi.registerCommand("grant", {
    description: "Grant edits, writes and deletes in a path or glob: /grant <path|glob|root>, /grant off, or /grant to pick",
    handler: async (args, ctx) => {
      const arg = args.trim();
      const notify = (notices: { text: string; level: "info" | "warning" | "error" }[]) => {
        for (const n of notices) ctx.ui.notify(n.text, n.level);
      };
      if (arg === "off") {
        state.scopes.clear();
        ctx.ui.notify("grants cleared", "info");
        return;
      }
      if (arg !== "") {
        notify(addGrant(state.scopes, arg, ctx.cwd, roots));
        return;
      }
      const toggles = grantToggles(state.scopes, ctx.cwd);
      if (!ctx.hasUI) {
        ctx.ui.notify(toggles.map((t) => t.label).join("\n"), "info");
        return;
      }
      const path = "Path or glob…";
      const off = "Off";
      const choice = await ctx.ui.select("Grant", [...toggles.map((t) => t.label), path, off]);
      const toggle = toggles.find((t) => t.label === choice);
      if (choice === off) {
        state.scopes.clear();
        ctx.ui.notify("grants cleared", "info");
      } else if (choice === path) {
        const typed = (await ctx.ui.input("Path or glob"))?.trim();
        if (typed) notify(addGrant(state.scopes, typed, ctx.cwd, roots));
      } else if (toggle?.active) {
        state.scopes.delete(toggle.key);
        ctx.ui.notify(`grant removed: ${toggle.input}`, "info");
      } else if (toggle) {
        notify(addGrant(state.scopes, toggle.input, ctx.cwd, roots));
      }
    },
  });
}
