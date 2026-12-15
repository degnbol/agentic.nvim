import type { Parser } from "web-tree-sitter";
import { type AutoModeResult, autoModeVerdict, type FlagCounts, type Safeguard } from "./automode.ts";
import { type Cause, type CauseCode, cause, type Range, type Verdict } from "./cause.ts";
import { type Change, grantRefusal, isProtectedPath } from "./grants/check.ts";
import type { FileRecord } from "../lib/ledger.ts";
import type { Replacement } from "./grants/edits.ts";
import type { Scope } from "./grants/scope.ts";
import { allowKind, classify, type Tier } from "./rules/classify.ts";
import type { Rules } from "./rules/schema.ts";
import { nodeFileAccess, READERS, runsCode } from "./shell/readers/index.ts";
import { type Analysis, analyse } from "./shell/walk.ts";
import { type SteerEnv, steerRejection } from "./steer.ts";
import { type ToolTarget, toolTarget } from "./tools.ts";

/** The user's permission options that the decision reads. */
export type DecideOptions = {
  /** The highest allow kind of shell rule that approves a command. */
  tier: Tier;
  /** Tool kinds that are approved whatever their paths. */
  approvedKinds: readonly string[];
  /** A command may delete scratch files that it wrote earlier. */
  tmpCleanup: boolean;
  /** Apply a classifier's verdict to calls that no rule decides. */
  classifier: boolean;
};

/** The session state that the decision reads. */
export type DecideState = {
  /** `allow_always` (true) and `reject_always` (false) answers, by `callKey`. */
  cache: ReadonlyMap<string, boolean>;
  /** Simple commands that the user allowed, by `leafKey`. */
  remembered: ReadonlySet<string>;
  /** The grant scopes, by key. */
  scopes: ReadonlyMap<string, Scope>;
  flags: FlagCounts;
};

/** The parsers and rules of the shell check: `python` finds the files that inline python writes. */
export type Shell = { parser: Parser; python: Parser; rules: Rules };

/** The environment of one decision. */
export type DecideContext = {
  /** The absolute directory that the call runs in. */
  cwd: string;
  options: DecideOptions;
  /** Loads the parser and the rules. Throws when it cannot. */
  loadShell: () => Promise<Shell>;
  /** Why pi's shell is not the one the shell check models (not zsh). Undefined when it is. */
  shellMismatch?: string;
  /** Code pi runs before every shell command, on its own line (pi's `shellCommandPrefix`). */
  shellPrefix?: string;
  /** The temp roots, in literal and resolved form. */
  tmpRoots: readonly string[];
  /** Paths that no grant and no cached answer cover, with what is below them. */
  protectedPaths: readonly string[];
  /** The file records of the session's active branch. Undefined means none. */
  records?: readonly FileRecord[];
  /** Claude Code's auto mode verdict on the call. */
  safeguard?: Safeguard;
  /** The tool is registered by an extension under the plugin's `pi/`: `toolTarget` then gives a plan tool its kind. */
  bundled?: boolean;
  /** The targets that extensions declared for the call: `toolTarget` then may give a tool it does not know kind `fetch`. */
  declared?: readonly unknown[];
  /** The environment of the steer check. Without it, no shell call is steered. */
  steer?: SteerEnv;
};

/** A verdict with what the session keeps from it. */
export type Decision = {
  verdict: Verdict;
  /** The key of the call's cached answers. */
  key: string;
  /** The shell command's analysis. */
  analysis?: Analysis;
  /** The classifier's flags after the call. */
  flags: FlagCounts;
  /** The keys that a steer rejection claims. */
  claims?: string[];
};

/** The allow causes of a shell approval, in this order. */
const ALLOW_CODES: CauseCode[] = ["read-only", "safe-write", "session-allow"];

/** JSON with object keys sorted, so equal values give equal text. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The key of a call's cached answers: the command of a shell call, the file of
 * an edit or write, else the exact call.
 *
 * @param toolName The tool's name.
 * @param target The call's target.
 * @param input The call's input.
 *
 * @returns The key.
 */
export function callKey(toolName: string, target: ToolTarget, input: Record<string, unknown>): string {
  if (target.kind === "execute") return `execute\0${target.command}`;
  if (target.kind === "edit" || target.kind === "write") return `file\0${target.paths[0]}`;
  return `call\0${toolName}\0${stableJson(input)}`;
}

/** The replacements of an edit's input, or undefined when they are not a non-empty list of replacements. */
function replacements(input: Record<string, unknown>): Replacement[] | undefined {
  const edits = input.edits;
  const valid =
    Array.isArray(edits) &&
    edits.length > 0 &&
    edits.every((e) => typeof e === "object" && e !== null && typeof e.oldText === "string" && typeof e.newText === "string");
  return valid ? (edits as Replacement[]) : undefined;
}

const undecided = (causes: Cause[]): Verdict => ({ allow: undefined, causes });
const failed = (error: unknown) => cause("error", { detail: `the permission check failed: ${(error as Error)?.message ?? error}` });

/**
 * Decides a tool call. The checks run in this order; the first check that
 * decides wins:
 * 1. A deny rule on a part of a shell command rejects.
 * 2. A shell command that rewrites an existing file while the edit tool is
 *    active is rejected once per claim key (`steerRejection`).
 * 3. A cached answer for the call's key. A cached allow does not apply to a
 *    call that changes a protected path.
 * 4. An approved tool kind allows.
 * 5. A shell command is allowed when the shell rules approve every part and
 *    the grants clear every file it changes. An edit or write is allowed
 *    when the grants clear it.
 * 6. The classifier's verdict (Claude Code's auto mode), when `classifier` is on and no cause is `ask`.
 * Otherwise the call is undecided: the user is asked. Under a shell that the
 * check does not model, a shell call is undecided. A check that fails
 * leaves the call undecided, with an `error` cause and no classifier verdict.
 *
 * @param toolName The tool's name.
 * @param input The call's input, as the tool would run it.
 * @param state The session's state.
 * @param ctx The environment of the call.
 *
 * @returns The decision.
 */
export async function decide(toolName: string, input: Record<string, unknown>, state: DecideState, ctx: DecideContext): Promise<Decision> {
  let key = `call\0${toolName}\0${stableJson(input)}`;
  let analysis: Analysis | undefined;
  const done = (verdict: Verdict): Decision => ({ verdict, key, analysis, flags: state.flags });
  let verdict: Verdict;
  try {
    const target = toolTarget(toolName, input, ctx.cwd, ctx.bundled, ctx.declared);
    key = callKey(toolName, target, input);
    if (target.kind === "execute") {
      // With no deny check, no other check may decide.
      if (ctx.shellMismatch !== undefined) return done(undecided([cause("structure", { subject: target.command, detail: ctx.shellMismatch })]));
      const shell = await ctx.loadShell();
      const prefix = ctx.shellPrefix ? `${ctx.shellPrefix}\n` : "";
      analysis = analyse(prefix + target.command!, {
        parser: shell.parser,
        classify: (leaf) => classify(leaf, shell.rules),
        tier: ctx.options.tier,
        cwd: ctx.cwd,
        remembered: state.remembered,
        readers: READERS,
        runsCode,
        fs: nodeFileAccess,
        pythonParser: shell.python,
      });
      if (prefix) analysis = withoutPrefix(analysis, Buffer.byteLength(prefix));
      const denied = analysis.refusals.filter((r) => r.code === "deny");
      if (denied.length > 0) return done({ allow: false, causes: denied });
      const steer = ctx.steer && steerRejection(analysis, ctx.steer);
      if (steer) return { ...done({ allow: false, causes: [steer.cause] }), claims: steer.claims };
    }
    verdict = await checkVerdict(target, input, key, analysis, state, ctx);
  } catch (error) {
    return done(undecided([failed(error)]));
  }
  if (verdict.allow !== undefined || !ctx.options.classifier || verdict.causes.some((c) => c.code === "ask")) return done(verdict);
  const auto: AutoModeResult = autoModeVerdict(ctx.safeguard, state.flags);
  const causes = auto.allow === undefined ? [...verdict.causes, ...(auto.cause ? [auto.cause] : [])] : [auto.cause!];
  return { verdict: { allow: auto.allow, causes }, key, analysis, flags: auto.counts };
}

/**
 * The analysis of a command that runs after a prefix, as an analysis of the
 * command: ranges move to the command's text, and a range that starts in the
 * prefix starts at 0. The prefix's leaves, refusals and effects are left
 * out, as the prefix is trusted.
 *
 * @param analysis The analysis of the prefix and the command as one source.
 * @param offset The UTF-8 bytes of the prefix, with its line end.
 *
 * @returns The analysis of the command.
 */
function withoutPrefix(analysis: Analysis, offset: number): Analysis {
  const shift = (r: Range): Range => [Math.max(0, r[0] - offset), Math.max(0, r[1] - offset)];
  return {
    leaves: analysis.leaves.filter((l) => l.range[0] >= offset).map((l) => ({ ...l, range: shift(l.range) })),
    effects: analysis.effects.filter((e) => e.range[0] >= offset).map((e) => ({ ...e, range: shift(e.range) })),
    refusals: analysis.refusals.filter((c) => !c.range || c.range[1] > offset).map((c) => (c.range ? { ...c, range: shift(c.range) } : c)),
  };
}

/** The checks of `decide` after the deny check, up to the classifier verdict. */
async function checkVerdict(
  target: ToolTarget,
  input: Record<string, unknown>,
  key: string,
  analysis: Analysis | undefined,
  state: DecideState,
  ctx: DecideContext,
): Promise<Verdict> {
  const cached = state.cache.get(key);
  if (cached === false) return { allow: false, causes: [cause("session-reject")] };
  const changed = [...target.paths, ...(analysis?.effects.flatMap((e) => e.path ?? []) ?? [])];
  if (cached && !changed.some((p) => isProtectedPath(p, ctx.protectedPaths))) return { allow: true, causes: [cause("session-allow")] };
  if (ctx.options.approvedKinds.includes(target.kind)) return { allow: true, causes: [cause("kind", { subject: target.kind })] };

  const env = {
    scopes: state.scopes.values(),
    tmpRoots: ctx.tmpRoots,
    protectedPaths: ctx.protectedPaths,
    records: ctx.records ?? [],
    tmpCleanup: ctx.options.tmpCleanup,
  };
  if (analysis) {
    if (analysis.refusals.length > 0) return undecided(analysis.refusals);
    const checked = analysis.effects.filter((e) => !e.userAllowed);
    const changes: Change[] = [];
    for (const e of checked) {
      // The walk refuses a command whose write it cannot name, so this only guards.
      if (e.path === undefined) return undecided([cause("opaque-write")]);
      changes.push({ kind: e.mode === "delete" ? "delete" : "write", path: e.path });
    }
    const refusal = await grantRefusal(changes, env);
    if (refusal) return undecided([refusal]);
    const codes = new Set<CauseCode>();
    for (const leaf of analysis.leaves) {
      if (state.remembered.has(leaf.key)) codes.add("session-allow");
      const kind = allowKind(leaf.class, ctx.options.tier);
      if (kind) codes.add(kind === "read_only" ? "read-only" : "safe-write");
    }
    const causes = ALLOW_CODES.filter((c) => codes.has(c)).map((c) => cause(c));
    const granted = [...new Set(changes.map((c) => c.path))];
    return { allow: true, causes: [...causes, ...granted.map((path) => cause("grant", { subject: path }))] };
  }
  if (target.kind === "edit" || target.kind === "write") {
    const path = target.paths[0]!;
    const edits = target.kind === "edit" ? replacements(input) : undefined;
    if (target.kind === "edit" && !edits) return undecided([cause("grant", { subject: path, detail: "the edit has no replacements" })]);
    const change: Change = { kind: target.kind, path, edits };
    const refusal = await grantRefusal([change], env);
    return refusal ? undecided([refusal]) : { allow: true, causes: [cause("grant", { subject: path })] };
  }
  return undecided([cause("kind", { subject: target.kind })]);
}

/**
 * A verdict where no one can be asked: an undecided call is rejected, with
 * its causes.
 *
 * @param verdict The verdict.
 *
 * @returns The verdict, with `allow` false when it was undecided.
 */
export function withoutPrompt(verdict: Verdict): Verdict {
  return verdict.allow === undefined ? { ...verdict, allow: false } : verdict;
}
