/**
 * The policy: an ordered list of rules that map an effect on a target to a
 * verdict. The first rule that matches an effect decides it; an effect that
 * no rule matches is left to the classifier (`decide.ts`).
 *
 * A rule's `effect` is a kind (`write`, every mode) or a kind and a mode
 * (`write/delete`). Its `target`, when given, must hold for the effect's
 * target: either file facts (`facts`, `scope`, `paths`, all of which must
 * hold), or `hosts` for a net effect. An effect whose target is not known
 * matches only a rule without a target.
 */
import { posix } from "node:path";
import Type, { type Static } from "typebox";
import { FACT_COST, type FactName, type FactSource, TARGET_SCOPES, type TargetScope } from "./facts.ts";
import { compileScope, resolvePath, resolveScopeInput, type Scope, scopeBelow, scopeContains, scopeMatches } from "./grants/scope.ts";
import { EFFECT_KINDS, type EffectKind, NET_MODES, type NetMode, WRITE_MODES, type WriteMode } from "../call-analysis/index.ts";

const EFFECTS = [...EFFECT_KINDS, ...WRITE_MODES.map((m) => `write/${m}`), ...NET_MODES.map((m) => `net/${m}`)];

const FactsTarget = Type.Object(
  {
    facts: Type.Optional(
      Type.Object(
        {
          exists: Type.Optional(Type.Boolean()),
          directory: Type.Optional(Type.Boolean()),
          tracked: Type.Optional(Type.Boolean({ description: "Tracked by git." })),
          dirty: Type.Optional(Type.Boolean({ description: "Tracked, with unstaged changes." })),
          recoverable: Type.Optional(Type.Boolean({ description: "Git can undo the write." })),
          ignored: Type.Optional(Type.Boolean({ description: "Ignored by git." })),
          written_earlier: Type.Optional(Type.Boolean({ description: "An earlier write of the same call wrote it." })),
        },
        { additionalProperties: false, description: "Each listed fact has the value. A fact that git cannot tell matches neither value." },
      ),
    ),
    scope: Type.Optional(
      Type.Array(Type.Enum([...TARGET_SCOPES]), {
        minItems: 1,
        description:
          "Every listed scope holds the target. `granted`: a /grant scope; `tmp`: below a temp root; `project`: the git root of the session's directory; `home`: the home directory; `store`: a store file of a bundled tool (the plan stores).",
      }),
    ),
    paths: Type.Optional(
      Type.Array(Type.String(), {
        minItems: 1,
        description:
          "Paths or globs, read as `/grant` reads them (`root`, `~`, `$VAR`; a relative one resolves against the session's directory). `/**/*token*` matches anywhere. One holds the target as written or resolved. In an ask or deny, a glob's `*` and `**` match names that start with `.`; in an allow, as in a grant, a name that starts with `.` below the path's literal part must be named by the pattern.",
      }),
    ),
  },
  { additionalProperties: false, minProperties: 1 },
);

const HostsTarget = Type.Object(
  { hosts: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, description: "Host names; a name also matches its subdomains." }) },
  { additionalProperties: false },
);

export const PolicyRule = Type.Object(
  {
    effect: Type.Enum(EFFECTS, { description: "A kind, which covers all its modes, or `kind/mode`." }),
    target: Type.Optional(Type.Union([FactsTarget, HostsTarget])),
    verdict: Type.Enum(["allow", "ask", "deny"]),
  },
  { additionalProperties: false },
);

export const PolicyRules = Type.Array(PolicyRule, { description: "The first rule that matches an effect decides it." });

/** One rule of the policy, as the config gives it. */
export type PolicyRule = Static<typeof PolicyRule>;

/** A rule with its path inputs compiled against the session's directory. */
type CompiledRule = { rule: PolicyRule; paths?: Scope[] };

/** The policy of a session: the rules with their path inputs compiled. */
export type Policy = readonly CompiledRule[];

/** The default rules, which come after the user's rules. */
export const DEFAULT_POLICY: readonly PolicyRule[] = [
  { effect: "read", verdict: "allow" },
  { effect: "net/get", verdict: "allow" },
  { effect: "write/format", verdict: "allow" },
  { effect: "net/send", verdict: "ask" },
  { effect: "run", verdict: "ask" },
  { effect: "sys", verdict: "ask" },
  { effect: "write", target: { scope: ["store"] }, verdict: "allow" },
  { effect: "write/delete", target: { scope: ["granted", "tmp"], facts: { tracked: false, directory: false, written_earlier: true } }, verdict: "allow" },
  { effect: "write", target: { scope: ["granted"], facts: { recoverable: true } }, verdict: "allow" },
];

/**
 * Compiles a policy's path inputs for a session's directory. A path input
 * that does not resolve (`root` outside a repository, a variable that is not
 * set) matches nothing.
 *
 * @param rules The rules, in order.
 * @param cwd The absolute directory that relative inputs and `root` resolve against.
 *
 * @returns The policy.
 */
export function compilePolicy(rules: readonly PolicyRule[], cwd: string): Policy {
  return rules.map((rule) => {
    const inputs = rule.target && "paths" in rule.target ? rule.target.paths : undefined;
    if (!inputs) return { rule };
    const paths = inputs.flatMap((input) => {
      const resolved = resolveScopeInput(input, cwd);
      return "pattern" in resolved ? [compileScope(resolved.pattern, input)] : [];
    });
    return { rule, paths };
  });
}

/** An effect as the policy judges it. At most one of `path` and `dir` is set. */
export type PolicyEffect = {
  kind: EffectKind;
  mode?: WriteMode | NetMode;
  /** The host of a net effect. */
  host?: string;
  /** An absolute file path. */
  path?: string;
  /** An absolute directory path. */
  dir?: string;
  /** The target is a store file of a bundled tool: the `store` scope holds. */
  store?: boolean;
};

/**
 * Whether a rule's `effect` covers an effect: a kind covers all its modes.
 *
 * @param spec The rule's `effect`: `kind` or `kind/mode`.
 * @param effect The effect.
 */
function effectMatches(spec: string, effect: PolicyEffect): boolean {
  const [kind, mode] = spec.split("/");
  return kind === effect.kind && (mode === undefined || mode === effect.mode);
}

/** Whether a host is a listed name or a subdomain of one. */
const hostMatches = (hosts: readonly string[], host: string) => hosts.some((h) => host === h || host.endsWith(`.${h}`));

/**
 * Whether a compiled path scope holds a target as written or resolved. For
 * an allow, as for a grant, a segment below the scope's root that starts
 * with `.` must be named by the pattern (`scopeContains`): a rule that
 * allows `root` does not allow `.git/hooks`. An ask or deny reaches every
 * path below a literal directory, and its globs match `.` names
 * (`scopeMatches`). An ask or deny also holds a directory target that
 * contains a path of the rule (`scopeBelow`): a read of the directory can
 * read that path.
 *
 * @param paths The rule's compiled path scopes.
 * @param target An absolute path.
 * @param allows The rule's verdict is allow.
 * @param dir The target is a directory whose whole tree the effect reaches.
 *
 * @returns True when a scope holds the normalised or the resolved form.
 */
function pathMatches(paths: readonly Scope[], target: string, allows: boolean, dir: boolean): boolean {
  const forms = [posix.normalize(target), resolvePath(target)].filter((p) => p !== undefined);
  if (allows) return paths.some((scope) => forms.some((form) => scopeContains(scope, form)));
  return paths.some((scope) => forms.some((form) => scopeMatches(scope, form) || (dir && scopeBelow(scope, form))));
}

/**
 * The first rule of a policy that matches an effect.
 *
 * @param effect The effect.
 * @param facts The facts of the effect's target, or undefined when it has
 *              none. A fact is asked for only when the rules before it did
 *              not decide, the cheap ones first (`FACT_COST`).
 * @param policy The policy.
 *
 * @returns The rule, or undefined when none matches.
 */
export async function policyVerdict(effect: PolicyEffect, facts: FactSource | undefined, policy: Policy): Promise<PolicyRule | undefined> {
  const target = effect.path ?? effect.dir;
  for (const { rule, paths } of policy) {
    if (!effectMatches(rule.effect, effect)) continue;
    const t = rule.target;
    if (t === undefined) return rule;
    if ("hosts" in t) {
      if (effect.host !== undefined && hostMatches(t.hosts, effect.host)) return rule;
      continue;
    }
    const needs = t.facts !== undefined || (t.scope ?? []).some((s) => s !== "store");
    // With no target, only the effect's own `store` flag can hold.
    if (target === undefined && (paths || needs)) continue;
    if (paths && target !== undefined && !pathMatches(paths, target, rule.verdict === "allow", effect.path === undefined)) continue;
    if (needs && facts === undefined) continue;
    // The path facts cost nothing; the scopes read the disk, as do the other facts.
    if (!(await factsHold(t.facts, facts, (cost) => cost === 0))) continue;
    const scopes = new Set<TargetScope>(t.scope?.some((s) => s !== "store") ? facts?.scopes() : []);
    if (effect.store) scopes.add("store");
    if (!(t.scope ?? []).every((s) => scopes.has(s))) continue;
    if (await factsHold(t.facts, facts, (cost) => cost > 0)) return rule;
  }
  return undefined;
}

/**
 * Whether a deny rule of the policy names the effect's kind and mode: only
 * then can `policyVerdict` deny it.
 *
 * @param effect The effect.
 * @param policy The policy.
 *
 * @returns True when a deny rule names the effect.
 */
export function mayDeny(effect: PolicyEffect, policy: Policy): boolean {
  return policy.some(({ rule }) => rule.verdict === "deny" && effectMatches(rule.effect, effect));
}

/**
 * Whether a target has every fact a rule names whose cost `costs` takes,
 * read cheapest first, up to the first that differs.
 *
 * @param wanted The rule's facts.
 * @param facts The target's facts.
 * @param costs Which costs (`FACT_COST`) to check.
 *
 * @returns True when every such fact has the wanted value.
 */
async function factsHold(wanted: Partial<Record<FactName, boolean>> | undefined, facts: FactSource | undefined, costs: (cost: number) => boolean): Promise<boolean> {
  const entries = (Object.entries(wanted ?? {}) as [FactName, boolean][]).filter(([name]) => costs(FACT_COST[name]));
  for (const [name, value] of entries.sort(([a], [b]) => FACT_COST[a] - FACT_COST[b])) {
    if ((await facts?.fact(name)) !== value) return false;
  }
  return true;
}
