import type { Leaf } from "../shell/words.ts";
import { effectTargets, gateMay, gateMust, type LeafContext, leafContext } from "./match.ts";
import type { DenyGate, EffectItem, Gate, GateKind, Rules, RunsItem, WriteMode } from "./schema.ts";

/** The highest allow kind that approves; every safer kind approves too. Undefined: no allow gate approves. */
export type Tier = "read_only" | "safe_write" | undefined;

/** A file that a simple command's entry says it writes. */
export type LeafEffect = {
  mode: WriteMode;
  /** The target as written, and the index of the word that holds it. Absent when the target is not known before the command runs. */
  target?: { value: string; word: number };
  /** No effect of the entry holds in every parse, `unless` gates aside: the command may not write. */
  possible?: true;
};

/** Which gates of a simple command's rule entries hold, and what the leaf writes by its entry's effects. */
export type LeafClass = {
  /** A deny gate holds: `every` in every parse, `some` in some parse only. */
  deny?: "every" | "some";
  /** An ask gate holds: `every` in every parse, `some` in some parse only. */
  ask?: "every" | "some";
  /** An ask or deny gate of the user rules holds in some parse. */
  userGated: boolean;
  /** A read_only gate holds in every parse. */
  readOnly: boolean;
  /** A safe_write gate holds in every parse. */
  safeWrite: boolean;
  /** An allow gate that holds is a user rule of the command's own entry. */
  userAllow: boolean;
  /** The files written by each effect of the entry that applies: one without a target per effect whose targets are not known. */
  effects: LeafEffect[];
  /** The config files that may make the command load code. */
  runs: RunsItem[];
};

/**
 * Classifies a leaf by the gates of its command's entry and the `*` entry.
 * The `*` allow gates do not apply to a command named by a path (`./x.sh`).
 *
 * @param leaf The command name and its words.
 * @param rules The loaded rules.
 *
 * @returns The classification, independent of the tier.
 */
export function classify(leaf: Leaf, rules: Rules): LeafClass {
  const own = rules.get(leaf.name);
  const wildcard = rules.get("*");
  const entries = [own, wildcard].filter((e) => e !== undefined);
  const allowEntries = leaf.name.includes("/") ? entries.filter((e) => e === own) : entries;
  const ctx = leafContext(leaf.words, own?.entry.arity);
  const gates = (kind: GateKind) => entries.flatMap((e) => (e.entry[kind] ?? []) as (Gate | DenyGate)[]);
  // Only a user gate of the command's own entry is the user's choice over
  // this command's writes and config files, not one of the `*` entry.
  const holds = (kind: "read_only" | "safe_write") =>
    allowEntries.filter((e) => (e.entry[kind] ?? []).some((g) => gateMust(g, ctx))).map((e) => e === own && e.userKinds.has(kind));
  const readOnly = holds("read_only");
  const safeWrite = holds("safe_write");
  const holding = (kind: "ask" | "deny") =>
    gates(kind).some((g) => gateMust(g, ctx)) ? "every" : gates(kind).some((g) => gateMay(g, ctx)) ? "some" : undefined;
  const deny = holding("deny");
  const ask = holding("ask");
  const userGates = entries.flatMap((e) => (["ask", "deny"] as const).flatMap((k) => (e.userKinds.has(k) ? (e.entry[k] ?? []) : [])));
  return {
    ...(deny ? { deny } : {}),
    ...(ask ? { ask } : {}),
    userGated: userGates.some((g) => gateMay(g, ctx)),
    readOnly: readOnly.length > 0,
    safeWrite: safeWrite.length > 0,
    userAllow: [...readOnly, ...safeWrite].includes(true),
    effects: leafEffects(own?.entry.effects ?? [], ctx),
    runs: own?.entry.runs ?? [],
  };
}

/**
 * The files that a command writes by its entry's effects. The `unless` gates
 * of the effects choose between forms of one write (`sed -i` with or without
 * `-e`), not whether it happens: when no effect's `when` gate, its `unless`
 * gates aside, holds in every parse, every effect is only `possible`.
 *
 * @param items The entry's effects.
 * @param ctx The context of the command's words.
 *
 * @returns One effect per target of each item that holds in some parse, or one
 *          without a target when its targets are not known.
 */
function leafEffects(items: readonly EffectItem[], ctx: LeafContext): LeafEffect[] {
  const certain = items.some((item) => !item.when || gateMust({ ...item.when, unless: undefined }, ctx));
  const possible = certain ? {} : { possible: true as const };
  return items.flatMap((item) => {
    const targets = effectTargets(item, ctx);
    return targets ? targets.map((target) => ({ mode: item.mode, target, ...possible })) : [{ mode: item.mode, ...possible }];
  });
}

/**
 * The allow kind that `tier` admits for a classification, read_only first.
 *
 * @param c A leaf's classification.
 * @param tier The highest allow kind that approves.
 *
 * @returns The kind, or undefined when a deny or ask gate holds, or the tier
 *          admits no kind that holds.
 */
export function allowKind(c: LeafClass, tier: Tier): "read_only" | "safe_write" | undefined {
  if (c.deny || c.ask || tier === undefined) return undefined;
  if (c.readOnly) return "read_only";
  return tier === "safe_write" && c.safeWrite ? "safe_write" : undefined;
}
