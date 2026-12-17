import type { Leaf } from "../shell/words.ts";
import { effectTargets, type LeafContext, leafContext, patternMay, patternMust, type WordValue } from "./match.ts";
import type { Commands, EffectItem, EffectKind, NetMode, Pattern, RunsItem, WriteMode } from "./schema.ts";

/** What a simple command does by one effect of its entry. */
export type LeafEffect = {
  kind: EffectKind;
  /** The mode of a write or net effect. */
  mode?: WriteMode | NetMode;
  /** The target as written, and the index of the word that holds it. Absent when the effect names no target, or one not known before the command runs. */
  target?: WordValue;
  /** No item of this kind and mode has a `when` pattern that, `unless` patterns aside, holds in every parse: the command may not do it. */
  possible?: true;
  /** A write of an in-place editor. */
  inPlace?: true;
  /** The item names targets, but they are not known before the command runs. */
  unknownTarget?: true;
};

/** What a simple command is by its command data. */
export type LeafClass = {
  /** A `calls` pattern of the command's entry, or of the `*` entry, holds in every parse. */
  known: boolean;
  /** One effect per target of each effect item whose `when` pattern holds in some parse; one without a target when the item names none or its targets are not known. */
  effects: LeafEffect[];
  /** The config files that may make the command load code. */
  runs: RunsItem[];
  /** A fixed deny pattern holds: `every` in every parse, `some` in some parse only. */
  deny?: "every" | "some";
};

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
 * Classifies a leaf by its command's entry and the `*` entry's calls. The
 * `*` calls do not apply to a command named by a path (`./x.sh`), which may
 * not parse options; the `*` entry with no `calls` knows no call.
 *
 * @param leaf The command name and its words.
 * @param commands The loaded command data.
 *
 * @returns The classification.
 */
export function classify(leaf: Leaf, commands: Commands): LeafClass {
  const own = commands.get(leaf.name);
  const wildcard = leaf.name.includes("/") ? undefined : commands.get("*");
  const ctx = leafContext(leaf.words, own?.arity);
  const ownKnown = own !== undefined && (own.calls === undefined || own.calls.some((p) => patternMust(p, ctx)));
  const known = ownKnown || (wildcard?.calls ?? []).some((p) => patternMust(p, ctx));
  const denyPattern = Object.hasOwn(DENIES, leaf.name) ? DENIES[leaf.name] : undefined;
  const deny = denyPattern === undefined ? undefined : patternMust(denyPattern, ctx) ? "every" : patternMay(denyPattern, ctx) ? "some" : undefined;
  return {
    known,
    effects: leafEffects(own?.effects ?? [], ctx),
    runs: own?.runs ?? [],
    ...(deny ? { deny } : {}),
  };
}

/**
 * What a command does by its effect items. Items of one kind and mode are
 * forms of one effect, and the `unless` patterns of their `when` choose
 * between the forms (`sed -i` with or without `-e`), not whether it
 * happens: an effect is certain when the `when` of some item of its kind
 * and mode, `unless` patterns aside, holds in every parse.
 *
 * @param items The effect items.
 * @param ctx The context of the command's words.
 *
 * @returns For each item whose `when` holds in some parse, one effect per
 *          target, or one without a target when the item names no target or
 *          its targets are not known.
 */
function leafEffects(items: readonly EffectItem[], ctx: LeafContext): LeafEffect[] {
  const certain = new Set(items.filter((i) => !i.when || patternMust({ ...i.when, unless: undefined }, ctx)).map((i) => `${i.kind}/${i.mode}`));
  return items.flatMap((item) => itemEffects(item, certain.has(`${item.kind}/${item.mode}`), ctx));
}

/**
 * The effects of one effect item.
 *
 * @param item The effect item.
 * @param certain The effect happens when the item's `when` holds.
 * @param ctx The context of the command's words.
 *
 * @returns None when the item's `when` holds in no parse; else one effect per
 *          target, or one without a target when the item names no target or
 *          its targets are not known.
 */
function itemEffects(item: EffectItem, certain: boolean, ctx: LeafContext): LeafEffect[] {
  if (item.when && !patternMay(item.when, ctx)) return [];
  const base: LeafEffect = {
    kind: item.kind,
    ...(item.mode ? { mode: item.mode } : {}),
    ...(certain ? {} : { possible: true as const }),
    ...(item.inPlace ? { inPlace: true as const } : {}),
  };
  if (!item.targets) return [base];
  const targets = effectTargets({ ...item, targets: item.targets }, ctx);
  return targets ? targets.map((target) => ({ ...base, target })) : [{ ...base, unknownTarget: true }];
}
