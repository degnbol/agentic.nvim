import Value from "typebox/value";
import { type DenyGate, type Entry, type Gate, type GateKind, type Rules, RulesFile } from "./schema.ts";

const GATE_KINDS: GateKind[] = ["read_only", "safe_write", "ask", "deny"];

type RulesValue = Record<string, Entry | null>;

/**
 * Validates one layer of rules and normalises it: option identifiers lose
 * their leading dashes, so `--exec`, `-exec` and `exec` are one identifier.
 *
 * @param value One layer of rules, as parsed JSON.
 * @param source The layer's name in error messages.
 *
 * @throws When the value is not valid rules: the first ten schema defects, or every
 *         other defect, each with its place.
 */
function parseLayer(value: unknown, source: string): RulesValue {
  if (!Value.Check(RulesFile, value)) {
    const errors = Value.Errors(RulesFile, value)
      .filter((e) => !/must be null|anyOf/.test(e.message))
      .slice(0, 10)
      .map((e) => `${source}${e.instancePath}: ${e.message}`);
    throw new Error(`Invalid permission rules:\n${errors.join("\n")}`);
  }
  const errors = Object.entries(value).flatMap(([name, entry]) => (entry ? entryDefects(name, entry).map((d) => `${source}/${name}${d}`) : []));
  if (errors.length) throw new Error(`Invalid permission rules:\n${errors.join("\n")}`);
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, entry && normaliseEntry(entry)]));
}

/** The defects of an entry that the schema does not state, each as `<place>: <defect>`. */
function entryDefects(name: string, entry: Entry): string[] {
  const defects: string[] = [];
  if (name === "*" && entry.arity) defects.push(": the * entry takes no arity");
  if (name === "*" && entry.effects) defects.push(": the * entry takes no effects");
  // An empty `unless` gate holds always, so its gate never holds: a mistake.
  const emptyUnless = (gate: Gate, at: string): void =>
    (gate.unless ?? []).forEach((u, j) => {
      if (Object.keys(u).length === 0) defects.push(`${at}/unless/${j}: an empty unless gate cancels its gate`);
      emptyUnless(u, `${at}/unless/${j}`);
    });
  for (const kind of ["read_only", "safe_write", "ask"] as const) {
    for (const [i, g] of (entry[kind] ?? []).entries()) emptyUnless(g, `/${kind}/${i}`);
  }
  for (const [i, item] of (entry.effects ?? []).entries()) if (item.when) emptyUnless(item.when, `/effects/${i}/when`);
  (entry.runs ?? []).forEach((item, i) => {
    if (item.path.startsWith("/")) defects.push(`/runs/${i}: the path must be relative`);
    if (item.path.slice(0, Math.max(0, item.path.lastIndexOf("/"))).includes("*")) {
      defects.push(`/runs/${i}: only the last segment of the path may hold *`);
    }
    if ((item.keys || item.except_keys) && !item.format) defects.push(`/runs/${i}: keys and except_keys need a format`);
  });
  return defects;
}

const dashless = (ids: string[]) => ids.map((id) => id.replace(/^-+/, ""));

function normaliseGate<G extends Gate | DenyGate>(gate: G): G {
  const g = { ...gate } as Gate;
  if (g.options) g.options = dashless(g.options);
  if (g.leading_options) g.leading_options = dashless(g.leading_options);
  if (g.options_after) g.options_after = { ...g.options_after, options: dashless(g.options_after.options) };
  if (g.option_values) g.option_values = { ...g.option_values, options: dashless(g.option_values.options) };
  if (g.unless) g.unless = g.unless.map(normaliseGate);
  return g as G;
}

function normaliseEntry(entry: Entry): Entry {
  const out: Entry = { ...entry };
  for (const kind of GATE_KINDS) {
    if (entry[kind]) (out as Record<GateKind, unknown>)[kind] = (entry[kind] as Gate[]).map(normaliseGate);
  }
  if (entry.effects) {
    out.effects = entry.effects.map((item) => ({
      ...item,
      ...(item.when ? { when: normaliseGate(item.when) } : {}),
      targets: { ...item.targets, ...(item.targets.options ? { options: dashless(item.targets.options) } : {}) },
    }));
  }
  return out;
}

/**
 * Builds the rules from the bundled layer and a user layer. A user entry
 * merges over the bundled one: a gate kind, `effects`, or an `arity` scope it
 * gives replaces the bundled one, its `runs` items add to the bundled ones,
 * and `null` removes the entry.
 *
 * @param bundled The bundled rules, as parsed JSON.
 * @param user The user rules, as parsed JSON.
 * @param sources The names of the two layers in errors.
 *
 * @returns The rules, with the gate kinds each user entry gave.
 *
 * @throws When a layer is not valid rules.
 */
export function rulesFrom(bundled: unknown, user: unknown = {}, sources = { bundled: "bundled rules", user: "user rules" }): Rules {
  const rules = new Map<string, { entry: Entry; userKinds: Set<GateKind> }>();
  for (const [name, entry] of Object.entries(parseLayer(bundled, sources.bundled))) {
    if (entry) rules.set(name, { entry, userKinds: new Set() });
  }
  for (const [name, entry] of Object.entries(parseLayer(user, sources.user))) {
    if (!entry) {
      rules.delete(name);
      continue;
    }
    const base = rules.get(name)?.entry ?? {};
    const merged: Entry = { ...base };
    const userKinds = new Set<GateKind>();
    for (const kind of GATE_KINDS) {
      if (entry[kind]) {
        (merged as Record<GateKind, unknown>)[kind] = entry[kind];
        userKinds.add(kind);
      }
    }
    if (entry.arity) merged.arity = { ...base.arity, ...entry.arity };
    if (entry.effects) merged.effects = entry.effects;
    if (entry.runs) merged.runs = [...(base.runs ?? []), ...entry.runs];
    rules.set(name, { entry: merged, userKinds });
  }
  return rules;
}
