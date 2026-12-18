import {
  type Analyser,
  type Analysis,
  type EffectKind,
  type NetMode,
  type Pattern,
  type Replacement,
  type ToolEffects,
  toolEffects,
  type WalkLeaf,
  type WriteMode,
} from "../call-analysis/index.ts";
import type { FileRecord } from "../lib/ledger.ts";
import { type AutoModeResult, autoModeVerdict, type FlagCounts, type Safeguard } from "./automode.ts";
import { type Cause, cause, causeOf, type Range, type Verdict } from "./cause.ts";
import { type EffectTarget, type FactSource, type FactsEnv, targetFacts } from "./facts.ts";
import { changedSnapshot, guardRefusal, type Snapshot } from "./grants/check.ts";
import type { Scope } from "./grants/scope.ts";
import { compilePolicy, mayDeny, type Policy, type PolicyEffect, type PolicyRule, policyVerdict } from "./policy.ts";
import { type SteerEnv, steerRejection } from "./steer.ts";
import { canonicalJson } from "../lib/canonical-json.ts";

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

/** The environment of one decision. */
export type DecideContext = {
  /** The absolute directory that the call runs in. */
  cwd: string;
  options: DecideOptions;
  /** The analysis of shell commands. Throws when it does not load. */
  loadAnalyser: () => Promise<Analyser>;
  /** The temp roots, in literal and resolved form. */
  tmpRoots: readonly string[];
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
  /** The shell command's analysis, with the session's remembered commands applied (`withRemembered`). */
  analysis?: Analysis;
  /** The fixed deny forms in the shell command (`fixedDenies`). */
  denies?: Deny[];
  /** The parts of the shell command that the policy cannot judge (`refusals`). */
  refused?: Cause[];
  /** The classifier's flags after the call. */
  flags: FlagCounts;
  /** The keys that a steer rejection claims. */
  claims?: string[];
};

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
  return `call\0${toolName}\0${canonicalJson(input)}`;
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

/** An effect as the policy sees it, with the facts of its target. */
type Judgeable = { effect: CallEffect; policyEffect: PolicyEffect; facts: FactSource | undefined };

/**
 * The effects as the policy sees them. A target that is relative (the
 * command's directory is not known) has no facts. A write's
 * `written_earlier` sees the writes before it. No fact is read here.
 *
 * @param effects The effects, in the order the call makes them.
 * @param env The session values that the facts of a target depend on.
 *
 * @returns One per effect, in order.
 */
function judgeable(effects: readonly CallEffect[], env: FactsEnv): Judgeable[] {
  const written = new Set<string>();
  const out: Judgeable[] = [];
  for (const effect of effects) {
    const absolute = (p: string | undefined) => (p?.startsWith("/") ? p : undefined);
    const path = absolute(effect.path);
    const dir = absolute(effect.dir);
    const target: EffectTarget | undefined = path
      ? { path, ...(effect.kind === "write" ? { mode: effect.mode as WriteMode } : {}), ...(effect.replacements ? { replacements: effect.replacements } : {}) }
      : dir
        ? { dir, ...(effect.kind === "write" ? { mode: effect.mode as WriteMode } : {}) }
        : undefined;
    const facts = target === undefined ? undefined : targetFacts(target, new Set(written), env);
    const policyEffect: PolicyEffect = {
      kind: effect.kind,
      ...(effect.mode ? { mode: effect.mode } : {}),
      ...(effect.host ? { host: effect.host } : {}),
      ...(path ? { path } : {}),
      ...(dir ? { dir } : {}),
      ...(effect.store ? { store: true } : {}),
    };
    out.push({ effect, policyEffect, facts });
    if (path && effect.kind === "write" && effect.mode !== "delete") written.add(path);
  }
  return out;
}

/**
 * Judges effects by the policy, each once: an effect judged earlier keeps
 * its judgement.
 *
 * @param effects The effects.
 * @param policy The policy.
 * @param memo The judgements made so far, by effect.
 * @param which The effects to judge.
 *
 * @returns The judgements of the effects that `which` takes, in order.
 */
async function judge(effects: readonly Judgeable[], policy: Policy, memo: Map<Judgeable, Judgement>, which: (j: Judgeable) => boolean = () => true): Promise<Judgement[]> {
  const out: Judgement[] = [];
  for (const j of effects.filter(which)) {
    let judged = memo.get(j);
    if (!judged) {
      judged = judgement(j.effect, await policyVerdict(j.policyEffect, j.facts, policy));
      memo.set(j, judged);
    }
    out.push(judged);
  }
  return out;
}

/**
 * Decides a tool call. The checks run in this order; the first check that
 * decides wins:
 * 1. A deny rejects: a fixed deny check on a part of a shell command, or a
 *    policy deny of a certain effect. Only the effects that a deny rule
 *    names are judged before the cache: a cached call reads no other fact.
 * 2. A shell command that rewrites an existing file while the edit tool is
 *    active is rejected once per claim key (`steerRejection`).
 * 3. A cached answer for the call's key.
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
  let key = `call\0${toolName}\0${canonicalJson(input)}`;
  let analysis: Analysis | undefined;
  let denies: Deny[] | undefined;
  let refused: Cause[] | undefined;
  const kept = () => ({ analysis, ...(denies ? { denies } : {}), ...(refused ? { refused } : {}) });
  const done = (verdict: Verdict): Decision => ({ verdict, key, ...kept(), flags: state.flags });
  let verdict: Verdict;
  try {
    const call = toolEffects(toolName, input, ctx.cwd, ctx.bundled, ctx.declared);
    key = callKey(toolName, call, input);
    let effects: CallEffect[] = call?.effects ?? [];
    if (call?.command !== undefined) {
      const analyser = await ctx.loadAnalyser();
      const raw = analyser.analyse(call.command, ctx.cwd);
      // With no deny check, no other check may decide: not the session cache, not the classifier.
      if (analyser.shellMismatch !== undefined) return done(undecided(raw.unknowns.map(causeOf)));
      if (analyser.userErrors.length > 0) throw new Error(`the user command data do not load:\n${analyser.userErrors.join("\n")}`);
      analysis = withRemembered(raw, state.remembered);
      denies = fixedDenies(analysis.leaves, analyser);
      refused = refusals(analysis, denies);
      effects = analysis.effects;
    }
    const env: FactsEnv = { cwd: ctx.cwd, scopes: [...state.scopes.values()], tmpRoots: ctx.tmpRoots, records: ctx.records ?? [] };
    const policy = compilePolicy(ctx.options.policy, ctx.cwd);
    const items = judgeable(effects, env);
    const memo = new Map<Judgeable, Judgement>();
    const denyable = await judge(items, policy, memo, (j) => mayDeny(j.policyEffect, policy));
    const denied = [...(denies ?? []).flatMap((d) => (d.cause.code === "deny" ? [d.cause] : [])), ...denyable.flatMap((j) => (j.verdict === "deny" ? [j.cause!] : []))];
    if (denied.length > 0) return done({ allow: false, causes: distinct(denied) });
    const steer = analysis && ctx.steer && steerRejection(analysis, ctx.steer);
    if (steer) return { ...done({ allow: false, causes: [steer.cause] }), claims: steer.claims };
    const cached = state.cache.get(key);
    if (cached !== undefined) return done({ allow: cached, causes: [cause(cached ? "session-allow" : "session-reject")] });
    verdict = checkVerdict(call, toolName, await judge(items, policy, memo), analysis, refused ?? [], state);
  } catch (error) {
    return done(undecided([failed(error)]));
  }
  if (verdict.allow !== undefined || !ctx.options.classifier || verdict.causes.some((c) => c.code === "ask")) return done(verdict);
  const auto: AutoModeResult = autoModeVerdict(ctx.safeguard, state.flags);
  const causes = auto.allow === undefined ? [...verdict.causes, ...(auto.cause ? [auto.cause] : [])] : [auto.cause!];
  return { verdict: { allow: auto.allow, causes }, key, ...kept(), flags: auto.counts };
}

/**
 * An analysis with the session's remembered simple commands applied: the
 * unknowns of a remembered command drop, and its effects are `userAllowed`.
 * The analysis is otherwise as for an unknown command: after it, the walk
 * read no code from disk.
 *
 * @param analysis The analysis of a shell command.
 * @param remembered The simple commands that the user allowed for the session, by `leafKey`.
 *
 * @returns The analysis.
 */
export function withRemembered(analysis: Analysis, remembered: ReadonlySet<string>): Analysis {
  const allowed = new Set(analysis.leaves.flatMap((l, i) => (remembered.has(l.key) ? [i] : [])));
  const of = (x: { leaf?: number }) => x.leaf !== undefined && allowed.has(x.leaf);
  return {
    leaves: analysis.leaves,
    effects: analysis.effects.map((e) => (of(e) ? { ...e, userAllowed: true as const } : e)),
    unknowns: analysis.unknowns.filter((u) => !of(u)),
  };
}

/** A fixed deny form in a simple command: the command's index in the leaves, and the cause. */
export type Deny = { leaf: number; cause: Cause };

/**
 * Forms that are rejected whatever the policy says: the command hides what
 * it does from a reader of the call. `rm -f` deletes what it may not be
 * asked about, `find -delete` deletes files that no word of the call names.
 */
const DENIES: Readonly<Record<string, Pattern>> = {
  rm: { options: ["f", "force"] },
  find: { options: ["delete"] },
};

/**
 * The fixed deny forms in a shell command's simple commands. A form that
 * holds in every parse of the words denies; in some parse only, it may
 * ask. In code that a command reads from a file, which the classifier does
 * not see, either asks.
 *
 * @param leaves The simple commands.
 * @param analyser Reads a pattern against a command.
 *
 * @returns One per command with a deny form: its index in `leaves` and the cause.
 */
function fixedDenies(leaves: readonly WalkLeaf[], analyser: Analyser): Deny[] {
  return leaves.flatMap((leaf, i): Deny[] => {
    const pattern = Object.hasOwn(DENIES, leaf.name) ? DENIES[leaf.name]! : undefined;
    const holds = pattern && analyser.patternHolds(leaf, pattern);
    if (!holds) return [];
    const at = { subject: [leaf.name, ...leaf.words.map((w) => w.text)].join(" "), range: leaf.range };
    if (holds === "every" && !leaf.readCode) return [{ leaf: i, cause: cause("deny", { ...at, detail: `${leaf.name} hides what it does from the check` }) }];
    if (holds === "every") return [{ leaf: i, cause: cause("ask", { ...at, detail: "a deny check matches code it runs" }) }];
    const detail = `${leaf.name} may hide what it does from the check, in some parse of its words`;
    return [{ leaf: i, cause: cause(leaf.readCode ? "ask" : "may-ask", { ...at, detail }) }];
  });
}

/**
 * The parts of a shell command that the policy cannot judge: its unknowns
 * but for background statements, whose effects the policy judges, and the
 * fixed deny forms.
 *
 * @param analysis The analysis, with the session applied.
 * @param denies The fixed deny forms.
 *
 * @returns One cause per part.
 */
function refusals(analysis: Analysis, denies: readonly Deny[]): Cause[] {
  return [...analysis.unknowns.filter((u) => u.code !== "background").map(causeOf), ...denies.map((d) => d.cause)];
}

/** The checks of `decide` after the deny, steer and cache checks, up to the classifier verdict. */
function checkVerdict(
  call: ToolEffects | undefined,
  toolName: string,
  judged: readonly Judgement[],
  analysis: Analysis | undefined,
  refused: readonly Cause[],
  state: DecideState,
): Verdict {
  const writes = judged.map((j) => j.effect).filter((e) => e.kind === "write");
  if (call === undefined) return undecided([cause("unknown-command", { subject: toolName })]);
  // Strictest first: an ask before a may-ask.
  const pending = [...judged.filter((j) => j.verdict === "ask"), ...judged.filter((j) => j.verdict === "may-ask")].map((j) => j.cause!);
  if (refused.length > 0) return undecided(distinct([...refused, ...pending]));

  // pi applies an edit by its replacements: one without them changes lines that no check located.
  const edit = toolName === "edit" ? call.effects[0] : undefined;
  // A guard keeps the pending causes: a policy ask still prompts.
  if (edit && !edit.replacements) return undecided([cause("guard", { subject: edit.path, detail: "the edit has no replacements" }), ...pending]);
  const unnamed = writes.find((e) => e.unknownTarget);
  if (unnamed) return undecided([cause("guard", { ...(unnamed.command ? { subject: unnamed.command } : {}), detail: "a write whose path is not known before it runs" }), ...pending]);
  const guard = guardRefusal(writes.flatMap((e) => (e.path !== undefined ? [{ path: e.path, delete: e.mode === "delete" }] : [])));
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
