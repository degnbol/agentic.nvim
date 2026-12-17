import type { Parser } from "web-tree-sitter";
import { type AutoModeResult, autoModeVerdict, type FlagCounts, type Safeguard } from "./automode.ts";
import { type Cause, cause, type Range, type Verdict } from "./cause.ts";
import { type EffectTarget, type FactsEnv, type TargetFacts, targetFacts } from "./facts.ts";
import { changedSnapshot, guardRefusal, isProtectedPath, type Snapshot } from "./grants/check.ts";
import type { FileRecord } from "../lib/ledger.ts";
import type { Replacement } from "./grants/edits.ts";
import type { Scope } from "./grants/scope.ts";
import { compilePolicy, type Policy, type PolicyEffect, type PolicyRule, policyVerdict } from "./policy.ts";
import { classify } from "./rules/classify.ts";
import type { Commands, EffectKind, NetMode, WriteMode } from "./rules/schema.ts";
import { nodeFileAccess, READERS, runsCode } from "./shell/readers/index.ts";
import { type Analysis, analyse } from "./shell/walk.ts";
import { type SteerEnv, steerRejection } from "./steer.ts";
import { type ToolEffects, toolEffects } from "./tools.ts";

/** The user's permission options that the decision reads. */
export type DecideOptions = {
  /** The policy rules, in order. */
  policy: readonly PolicyRule[];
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

/** The parsers and command data of the shell check: `python` finds the files that inline python writes. */
export type Shell = { parser: Parser; python: Parser; commands: Commands };

/** The environment of one decision. */
export type DecideContext = {
  /** The absolute directory that the call runs in. */
  cwd: string;
  options: DecideOptions;
  /** Loads the parsers and the command data. Throws when it cannot. */
  loadShell: () => Promise<Shell>;
  /** Why pi's shell is not the one the shell check models (not zsh). Undefined when it is. */
  shellMismatch?: string;
  /** Code pi runs before every shell command, on its own line (pi's `shellCommandPrefix`). */
  shellPrefix?: string;
  /** The temp roots, in literal and resolved form. */
  tmpRoots: readonly string[];
  /** Paths that no write may change and no cached answer covers, with what is below them. */
  protectedPaths: readonly string[];
  /** The file records of the session's active branch. Undefined means none. */
  records?: readonly FileRecord[];
  /** Claude Code's auto mode verdict on the call. */
  safeguard?: Safeguard;
  /** The tool is registered by an extension under the plugin's `pi/`. */
  bundled?: boolean;
  /** The effects that the tool's own extension declared for the call. */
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
 * a call whose one effect writes it, else the exact call.
 *
 * @param toolName The tool's name.
 * @param call What the call does; undefined for an unknown call.
 * @param input The call's input.
 *
 * @returns The key.
 */
export function callKey(toolName: string, call: ToolEffects | undefined, input: Record<string, unknown>): string {
  if (call?.command !== undefined) return `execute\0${call.command}`;
  const only = call?.effects.length === 1 ? call.effects[0]! : undefined;
  if (only?.kind === "write" && only.path !== undefined) return `file\0${only.path}`;
  return `call\0${toolName}\0${stableJson(input)}`;
}

/** An effect as the decision judges it: from a tool's effects or a shell command's analysis. */
type CallEffect = {
  kind: EffectKind;
  mode?: WriteMode | NetMode;
  /** A file: absolute, or relative when the command's directory is not known. */
  path?: string;
  dir?: string;
  host?: string;
  url?: string;
  store?: true;
  replacements?: readonly Replacement[];
  /** Where in the shell command. */
  range?: Range;
  /** The command whose data give the effect. */
  command?: string;
  possible?: true;
  readCode?: true;
  userAllowed?: true;
  unknownTarget?: true;
};

/** The verdicts of effects, strictest first. */
type EffectVerdict = "deny" | "ask" | "may-ask" | "allow";

/** The judgement of one effect: its verdict, and the cause behind it (none for an effect of a remembered command that the policy does not deny). */
type Judgement = { verdict: EffectVerdict; cause?: Cause; effect: CallEffect };

const undecided = (causes: Cause[]): Verdict => ({ allow: undefined, causes });
const failed = (error: unknown) => cause("error", { detail: `the permission check failed: ${(error as Error)?.message ?? error}` });

/** The causes without repeats: the same code, subject, detail and range. */
const distinct = (causes: readonly Cause[]) => [...new Map(causes.map((c) => [JSON.stringify([c.code, c.subject, c.detail, c.range]), c])).values()];

/** An effect's kind and mode, as a policy rule names them (`write/delete`). */
const effectName = (e: { kind: string; mode?: string }) => (e.mode ? `${e.kind}/${e.mode}` : e.kind);

/** What an effect acts on, for a cause: its target, else the command. */
const subjectOf = (e: CallEffect) => e.path ?? e.dir ?? e.url ?? e.host ?? e.command;

/** A policy rule in words: its effect and what it requires of the target. */
function ruleText(rule: PolicyRule): string {
  const t = rule.target;
  if (t === undefined) return rule.effect;
  if ("hosts" in t) return `${rule.effect} of ${t.hosts.join(", ")}`;
  const facts = Object.entries(t.facts ?? {}).map(([name, value]) => (value ? name : `not ${name}`));
  return `${rule.effect}: ${[...(t.scope ?? []), ...facts, ...(t.paths ?? [])].join(", ")}`;
}

/**
 * The verdict of one effect by its first matching rule. A deny or ask of a
 * possible effect may ask, and one in read code asks: the classifier does not
 * see read code. No match may ask. An effect of a remembered command takes
 * only a deny.
 *
 * @param effect The effect.
 * @param rule The first policy rule that matches the effect.
 *
 * @returns The verdict, with its cause.
 */
function judgement(effect: CallEffect, rule: PolicyRule | undefined): Judgement {
  const at = { ...(subjectOf(effect) ? { subject: subjectOf(effect) } : {}), ...(effect.range ? { range: effect.range } : {}) };
  const name = effectName(effect);
  if (rule === undefined) {
    if (effect.userAllowed) return { verdict: "allow", effect };
    return { verdict: "may-ask", effect, cause: cause("may-ask", { ...at, detail: `no policy rule decides its ${name}` }) };
  }
  if (rule.verdict === "allow" || (effect.userAllowed && rule.verdict !== "deny")) {
    return effect.userAllowed ? { verdict: "allow", effect } : { verdict: "allow", effect, cause: cause("policy", { ...at, detail: `the policy allows ${ruleText(rule)}` }) };
  }
  const verb = rule.verdict === "deny" ? "denies" : "asks about";
  const detail = `the policy ${verb} ${ruleText(rule)}${effect.possible ? `; the call may do a ${name}` : ""}`;
  const verdict: EffectVerdict = effect.readCode ? "ask" : effect.possible ? "may-ask" : rule.verdict;
  return { verdict, effect, cause: cause(verdict, { ...at, detail }) };
}

/**
 * Judges each effect by the policy. The facts of a target are read only
 * when a candidate rule needs them; a target that is relative (the command's
 * directory is not known) has none. A write's `written_earlier` sees the
 * writes before it.
 *
 * @param effects The effects, in the order the call makes them.
 * @param policy The policy.
 * @param env The session values that the facts of a target depend on.
 *
 * @returns One judgement per effect, in order.
 */
async function judgeEffects(effects: readonly CallEffect[], policy: Policy, env: FactsEnv): Promise<Judgement[]> {
  const written = new Set<string>();
  const judged: Judgement[] = [];
  for (const effect of effects) {
    const absolute = (p: string | undefined) => (p?.startsWith("/") ? p : undefined);
    const path = absolute(effect.path);
    const dir = absolute(effect.dir);
    const target: EffectTarget | undefined = path
      ? { path, ...(effect.kind === "write" ? { mode: effect.mode as WriteMode } : {}), ...(effect.replacements ? { replacements: effect.replacements } : {}) }
      : dir
        ? { dir, ...(effect.kind === "write" ? { mode: effect.mode as WriteMode } : {}) }
        : undefined;
    const before = new Set(written);
    let memo: Promise<TargetFacts> | undefined;
    const facts = async () => {
      if (target === undefined) return undefined;
      memo ??= targetFacts(target, before, env);
      return memo;
    };
    const policyEffect: PolicyEffect = {
      kind: effect.kind,
      ...(effect.mode ? { mode: effect.mode } : {}),
      ...(effect.host ? { host: effect.host } : {}),
      ...(path ? { path } : {}),
      ...(dir ? { dir } : {}),
      ...(effect.store ? { store: true } : {}),
    };
    judged.push(judgement(effect, await policyVerdict(policyEffect, facts, policy)));
    if (path && effect.kind === "write" && effect.mode !== "delete") written.add(path);
  }
  return judged;
}

/**
 * Decides a tool call. The checks run in this order; the first check that
 * decides wins:
 * 1. A deny rejects: a fixed deny check on a part of a shell command, or a
 *    policy deny of a certain effect.
 * 2. A shell command that rewrites an existing file while the edit tool is
 *    active is rejected once per claim key (`steerRejection`).
 * 3. A cached answer for the call's key. A cached allow does not apply to a
 *    call that writes a protected path.
 * 4. A call that nothing describes, and a shell command with a part the
 *    walk refuses, are undecided.
 * 5. A write that fails a fixed guard (`guardRefusal`), or whose named
 *    target is not known before it runs, leaves the call undecided.
 * 6. The policy's verdict of the effects, the strictest of them: a call
 *    with no effect, or whose every effect the policy allows, is allowed;
 *    an ask or may-ask leaves it undecided.
 * 7. The classifier's verdict (Claude Code's auto mode), when `classifier` is on and no cause is `ask`.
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
    const call = toolEffects(toolName, input, ctx.cwd, ctx.bundled, ctx.declared);
    key = callKey(toolName, call, input);
    let effects: CallEffect[] = call?.effects ?? [];
    if (call?.command !== undefined) {
      // With no deny check, no other check may decide.
      if (ctx.shellMismatch !== undefined) return done(undecided([cause("structure", { subject: call.command, detail: ctx.shellMismatch })]));
      const shell = await ctx.loadShell();
      const prefix = ctx.shellPrefix ? `${ctx.shellPrefix}\n` : "";
      analysis = analyse(prefix + call.command, {
        parser: shell.parser,
        classify: (leaf) => classify(leaf, shell.commands),
        cwd: ctx.cwd,
        remembered: state.remembered,
        readers: READERS,
        runsCode,
        fs: nodeFileAccess,
        pythonParser: shell.python,
      });
      if (prefix) analysis = withoutPrefix(analysis, Buffer.byteLength(prefix));
      effects = analysis.effects;
    }
    const env: FactsEnv = { cwd: ctx.cwd, scopes: [...state.scopes.values()], tmpRoots: ctx.tmpRoots, records: ctx.records ?? [] };
    const judged = await judgeEffects(effects, compilePolicy(ctx.options.policy, ctx.cwd), env);
    const denied = [...(analysis?.refusals.filter((r) => r.code === "deny") ?? []), ...judged.flatMap((j) => (j.verdict === "deny" ? [j.cause!] : []))];
    if (denied.length > 0) return done({ allow: false, causes: distinct(denied) });
    const steer = analysis && ctx.steer && steerRejection(analysis, ctx.steer);
    if (steer) return { ...done({ allow: false, causes: [steer.cause] }), claims: steer.claims };
    verdict = checkVerdict(call, toolName, judged, key, analysis, state, ctx);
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

/** The checks of `decide` after the deny and steer checks, up to the classifier verdict. */
function checkVerdict(
  call: ToolEffects | undefined,
  toolName: string,
  judged: readonly Judgement[],
  key: string,
  analysis: Analysis | undefined,
  state: DecideState,
  ctx: DecideContext,
): Verdict {
  const writes = judged.map((j) => j.effect).filter((e) => e.kind === "write");
  const cached = state.cache.get(key);
  if (cached === false) return { allow: false, causes: [cause("session-reject")] };
  if (cached && !writes.some((e) => e.path?.startsWith("/") && isProtectedPath(e.path, ctx.protectedPaths))) {
    return { allow: true, causes: [cause("session-allow")] };
  }
  if (call === undefined) return undecided([cause("no-allow", { subject: toolName })]);
  // Strictest first: an ask before a may-ask.
  const pending = [...judged.filter((j) => j.verdict === "ask"), ...judged.filter((j) => j.verdict === "may-ask")].map((j) => j.cause!);
  if (analysis && analysis.refusals.length > 0) return undecided(distinct([...analysis.refusals, ...pending]));

  // pi applies an edit by its replacements: one without them changes lines that no check located.
  const edit = toolName === "edit" ? call.effects[0] : undefined;
  // A guard keeps the pending causes: a policy ask still prompts.
  if (edit && !edit.replacements) return undecided([cause("guard", { subject: edit.path, detail: "the edit has no replacements" }), ...pending]);
  const unnamed = writes.find((e) => e.unknownTarget);
  if (unnamed) return undecided([cause("guard", { ...(unnamed.command ? { subject: unnamed.command } : {}), detail: "a write whose path is not known before it runs" }), ...pending]);
  const guard = guardRefusal(
    writes.flatMap((e) => (e.path !== undefined ? [{ path: e.path, delete: e.mode === "delete" }] : [])),
    { protectedPaths: ctx.protectedPaths },
  );
  if ("refusal" in guard) return undecided(distinct([guard.refusal, ...pending]));
  if (pending.length > 0) return undecided(distinct(pending));
  return allowed(judged, analysis, state, guard.snapshots);
}

/**
 * The allow of a call whose every effect the policy allows, unless a guarded
 * file changed during the check.
 *
 * @param judged The judgements of the call's effects.
 * @param analysis The analysis of a shell call.
 * @param state The session's permission state.
 * @param snapshots The guarded files, as they were when checked.
 *
 * @returns The allow, or an undecided verdict when a guarded file changed.
 */
function allowed(judged: readonly Judgement[], analysis: Analysis | undefined, state: DecideState, snapshots: readonly Snapshot[]): Verdict {
  const moved = changedSnapshot(snapshots);
  if (moved) return undecided([moved]);
  const codes: Cause[] = [];
  if (analysis?.leaves.some((l) => state.remembered.has(l.key))) codes.push(cause("session-allow"));
  if (judged.length === 0) codes.push(cause("pure"));
  return { allow: true, causes: distinct([...codes, ...judged.flatMap((j) => (j.cause ? [j.cause] : []))]) };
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
