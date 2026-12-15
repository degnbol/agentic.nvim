/**
 * Gate matching over the parses of a command's words (see `schema.ts` for
 * the readings). Each search walks the words forward and keeps the parse
 * states it reached, not the parses, so it needs no limit on the word count
 * and no recursion.
 */
import type { Word } from "../shell/words.ts";
import { type Kinds, matchOptions, type OptionValue, optionCandidates, optionValue, sureIdentifiers, takesNext } from "./options.ts";
import type { Arity, DenyGate, EffectItem, Gate, OptionValues } from "./schema.ts";

const isStatic = (w: Word) => w.knowledge === "static";
const isDashDash = (w: Word) => isStatic(w) && w.text === "--";
/** A static dash word other than `-` (stdin) and `--`. */
const isFlag = (w: Word) => isStatic(w) && w.text.startsWith("-") && w.text !== "-" && w.text !== "--";
/** A word that is neither an option nor `--`. */
const isPlain = (w: Word) => !isFlag(w) && !isDashDash(w);

/**
 * Whether a glob matches the whole of `text`. `*` matches any characters, `/`
 * included; every other character matches itself.
 */
export function globMatches(glob: string, text: string): boolean {
  // Leftmost matches of the middle parts are exact when `*` is the only
  // wildcard, so the match is linear in the text: no backtracking.
  const parts = glob.split("*");
  if (parts.length === 1) return glob === text;
  const first = parts[0]!;
  const last = parts.at(-1)!;
  if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) return false;
  let at = first.length;
  const end = text.length - last.length;
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at);
    if (found < 0 || found + part.length > end) return false;
    at = found + part.length;
  }
  return true;
}

const someGlob = (patterns: readonly string[], text: string) => patterns.some((p) => globMatches(p, text));
const intersects = (a: readonly string[], b: readonly string[]) => a.some((x) => b.includes(x));

/** The words read without arity hints: each option may take the next word as its value, or not. */
type Exist = {
  words: readonly Word[];
  /** Some word may expand to any words, options included. */
  hasDynamic: boolean;
  /** Letters that take a value in every scope. */
  takers: ReadonlySet<string>;
  /** Option candidates of each word that is an option in some parse, by index. */
  flagCandidates: ReadonlyMap<number, string[]>;
  /** Candidates of the options before the first positional in some parse. */
  leadingCandidates: string[];
  /** A dynamic word may be in the leading region, or be the first positional. */
  leadingDynamic: boolean;
  /** Indices of the words that are a positional in some parse. */
  positionals: ReadonlySet<number>;
};

/** One parse at a word boundary. */
type State = {
  /** The index of the next word. */
  i: number;
  /** `""` before the first positional, else the arity scope after it. */
  scope: string;
  /** Options have not ended. */
  open: boolean;
  /** A positional that matches the walk's `after` globs came before. */
  seen: boolean;
};

const stateKey = (s: State) => `${s.i}${s.open ? "+" : "-"}${s.seen ? "!" : ""}${s.scope}`;

/** A word that is an option in every parse that reaches it. */
type SureOption = {
  /** The identifiers it carries in every reading. */
  ids: string[];
  /** It comes before the first positional in every parse. */
  leading: boolean;
  /** The option value it gives, the same in every parse. */
  value?: OptionValue;
};

/** The words read in every parse that the arity hints allow. */
type Forall = {
  words: readonly Word[];
  arity: Arity | undefined;
  /** The hinted kinds per scope, filled on first use. */
  kinds: Map<string, Kinds>;
  /** The index of the first word that is not static. */
  nStatic: number;
  /** The index of the first word where options can no longer be read. */
  nOptions: number;
  /** The words that are options in every parse, by index. */
  sure: ReadonlyMap<number, SureOption>;
  /** Per set of `after` globs, the indices whose every parse saw a match. */
  afterMemo: Map<string, ReadonlySet<number>>;
};

/** The matching context of a command's words: the existential reading, and the universal reading, built on first use. */
export type LeafContext = { exist: Exist; forall: () => Forall };

/**
 * The matching context of a command's words.
 *
 * @param words The argument words.
 * @param arity The command's arity hints.
 *
 * @returns The context.
 */
export function leafContext(words: readonly Word[], arity: Arity | undefined): LeafContext {
  const exist = buildExist(words, everyScopeTakers(arity));
  let forall: Forall | undefined;
  return { exist, forall: () => (forall ??= buildForall(words, arity)) };
}

/** The hinted kind per token in a scope, merged with the `*` scope. A token hinted as both kinds is left out. */
function arityKinds(arity: Arity | undefined, scope: string): Kinds {
  const listed = new Map<string, "taker" | "boolean" | false>();
  for (const key of new Set([scope, "*"])) {
    const hints = arity?.[key];
    for (const [kind, tokens] of [
      ["taker", hints?.takers ?? []],
      ["boolean", hints?.booleans ?? []],
    ] as const) {
      for (const token of tokens) {
        const before = listed.get(token);
        listed.set(token, before === undefined || before === kind ? kind : false);
      }
    }
  }
  return new Map([...listed].filter((entry): entry is [string, "taker" | "boolean"] => entry[1] !== false));
}

/** The letters hinted as takers in every scope (`o` for `-o`). */
function everyScopeTakers(arity: Arity | undefined): Set<string> {
  const scopes = [...new Set(["", "*", ...Object.keys(arity ?? {})])].map((s) => arityKinds(arity, s));
  const takers = new Set<string>();
  for (const [token] of scopes[0]!) {
    const letter = /^-([^-])$/.exec(token)?.[1];
    if (letter && scopes.every((kinds) => kinds.get(token) === "taker")) takers.add(letter);
  }
  return takers;
}

/** Whether `words[i]` ends the options in every parse: a `--` that no option before it may take. */
const endsOptions = (words: readonly Word[], i: number) => isDashDash(words[i]!) && !(i > 0 && isFlag(words[i - 1]!));

function buildExist(words: readonly Word[], takers: ReadonlySet<string>): Exist {
  const flagCandidates = new Map<number, string[]>();
  for (let i = 0; i < words.length && !endsOptions(words, i); i++) {
    if (isFlag(words[i]!)) flagCandidates.set(i, optionCandidates(words[i]!.text, takers));
  }
  // The leading region: each leading option takes no value or the next plain
  // word (or `--`), up to a first positional or a `--` that ends options.
  const subcommands = new Set<number>();
  const leading = new Set<number>();
  const seen = new Set<number>();
  const stack = [0];
  while (stack.length) {
    const i = stack.pop()!;
    if (i >= words.length || seen.has(i)) continue;
    seen.add(i);
    const w = words[i]!;
    if (isDashDash(w)) {
      if (i + 1 < words.length) subcommands.add(i + 1);
    } else if (isFlag(w)) {
      leading.add(i);
      stack.push(i + 1);
      // A plain word or `--` may be its value.
      if (i + 1 < words.length && (isPlain(words[i + 1]!) || isDashDash(words[i + 1]!))) stack.push(i + 2);
    } else {
      subcommands.add(i);
    }
  }
  const positionals = new Set<number>();
  const firstDashDash = words.findIndex(isDashDash);
  words.forEach((w, i) => {
    if (isPlain(w) || (firstDashDash >= 0 && i > firstDashDash)) positionals.add(i);
  });
  const dynamicAt = (i: number) => words[i]!.knowledge === "dynamic";
  return {
    words,
    hasDynamic: words.some((w) => w.knowledge === "dynamic"),
    takers,
    flagCandidates,
    leadingCandidates: [...leading].flatMap((i) => optionCandidates(words[i]!.text, takers)),
    leadingDynamic: [...subcommands, ...leading].some(dynamicAt),
    positionals,
  };
}

/** Whether the existential parses give a sequence of positionals that starts with `patterns`. A word that is not static matches it and every later element. */
function someStreamMatches(patterns: readonly string[], exist: Exist): boolean {
  const { words } = exist;
  const seen = new Set<string>();
  const stack: [number, number][] = [[0, 0]];
  while (stack.length) {
    const [i, pos] = stack.pop()!;
    if (pos === patterns.length) return true;
    const key = `${i}:${pos}`;
    if (i >= words.length || seen.has(key)) continue;
    seen.add(key);
    const w = words[i]!;
    if (isDashDash(w)) {
      // Not taken as an option value: the words after it are positionals.
      let p = pos;
      for (let j = i + 1; j < words.length && p < patterns.length; j++, p++) {
        if (!isStatic(words[j]!)) return true;
        if (!globMatches(patterns[p]!, words[j]!.text)) break;
      }
      if (p === patterns.length) return true;
    } else if (isFlag(w)) {
      stack.push([i + 1, pos]);
      if (i + 1 < words.length && (isPlain(words[i + 1]!) || isDashDash(words[i + 1]!))) stack.push([i + 2, pos]);
    } else if (!isStatic(w)) {
      return true;
    } else if (globMatches(patterns[pos]!, w.text)) {
      stack.push([i + 1, pos + 1]);
    }
  }
  return false;
}

/** The index of the first word that may be a positional that matches a glob of `after`, or Infinity. */
function firstPositionalMatch(after: readonly string[], exist: Exist): number {
  let first = Number.POSITIVE_INFINITY;
  for (const j of exist.positionals) {
    const w = exist.words[j]!;
    if (j < first && (!isStatic(w) || someGlob(after, w.text))) first = j;
  }
  return first;
}

/** Whether the first word is an option bundle with a listed letter in some reading. */
function bundleMay(letters: readonly string[], words: readonly Word[]): boolean {
  const first = words[0];
  if (!first) return false;
  return !isStatic(first) || bundleHas(letters, first.text);
}

const bundleHas = (letters: readonly string[], text: string) => !text.startsWith("-") && letters.some((l) => text.includes(l));

/** Whether the plain fields of a gate match in some parse. A dynamic word matches anything it could expand to. */
function existentialMatch(gate: DenyGate, exist: Exist): boolean {
  const flags = [...exist.flagCandidates];
  if (gate.options && !(exist.hasDynamic || flags.some(([, c]) => matchOptions(c, gate.options!)))) return false;
  if (gate.leading_options && !(exist.leadingDynamic || matchOptions(exist.leadingCandidates, gate.leading_options))) return false;
  if (gate.positionals?.length && !someStreamMatches(gate.positionals, exist)) return false;
  if (gate.any_positionals) {
    const patterns = gate.any_positionals;
    const some = [...exist.positionals].some((i) => !isStatic(exist.words[i]!) || someGlob(patterns, exist.words[i]!.text));
    if (!some) return false;
  }
  if (gate.bundle && !bundleMay(gate.bundle, exist.words)) return false;
  if (gate.options_after) {
    const { positionals, options } = gate.options_after;
    const first = firstPositionalMatch(positionals, exist);
    const some = flags.some(([i, c]) => i > first && matchOptions(c, options));
    if (!(exist.hasDynamic || some)) return false;
  }
  return true;
}

function kindsIn(forall: Pick<Forall, "arity" | "kinds">, scope: string): Kinds {
  let kinds = forall.kinds.get(scope);
  if (!kinds) {
    kinds = arityKinds(forall.arity, scope);
    forall.kinds.set(scope, kinds);
  }
  return kinds;
}

/** Whether a word is a positional in a parse whose options are `open`. */
const isPositional = (w: Word, open: boolean) => !open || isPlain(w);

/**
 * The states one parse step over the word at `s.i` leads to: past a
 * positional (which may set the scope), past `--` (which ends options), or
 * past an option without and with its value, per its hinted arity. A taker
 * that is the last word leads nowhere: getopt fails, so the parse sets no
 * condition. With `after`, a positional that matches one of its globs sets
 * `seen`.
 */
function steps(forall: Pick<Forall, "words" | "arity" | "kinds">, s: State, after?: readonly string[]): State[] {
  const w = forall.words[s.i]!;
  if (isPositional(w, s.open)) {
    let scope = s.scope;
    if (scope === "") scope = isStatic(w) && w.text !== "" && forall.arity && Object.hasOwn(forall.arity, w.text) ? w.text : "*";
    const seen = s.seen || (after !== undefined && isStatic(w) && someGlob(after, w.text));
    return [{ i: s.i + 1, scope, open: s.open, seen }];
  }
  if (isDashDash(w)) return [{ ...s, i: s.i + 1, open: false }];
  const takes = takesNext(w.text, kindsIn(forall, s.scope));
  const next: State[] = [];
  if (takes !== "always") next.push({ ...s, i: s.i + 1 });
  if (takes !== "never" && s.i + 1 < forall.words.length) next.push({ ...s, i: s.i + 2 });
  return next;
}

/**
 * The parse states at each word, up to the first word where options can no
 * longer be read: a dynamic word, which may expand to options, `--` or
 * several words, or a single word read as the first positional when the
 * arity has a scope of a named positional (its text would choose the scope).
 *
 * @returns The states reached at each index, the indices that some parse takes as
 *          an option value, and the index where options can no longer be read.
 */
function walkStates(forall: Pick<Forall, "words" | "arity" | "kinds">, after?: readonly string[]) {
  const { words, arity } = forall;
  const namedScopes = Object.keys(arity ?? {}).some((k) => k !== "" && k !== "*");
  const reached: Map<string, State>[] = [new Map([[stateKey(start()), start()]])];
  const absorbed = new Set<number>();
  let nOptions = words.length;
  for (let i = 0; i < words.length; i++) {
    const states = [...(reached[i]?.values() ?? [])];
    const w = words[i]!;
    if (w.knowledge === "dynamic" || (w.knowledge === "single" && namedScopes && states.some((s) => s.open && s.scope === ""))) {
      nOptions = i;
      break;
    }
    for (const s of states) {
      for (const next of steps(forall, s, after)) {
        if (next.i === i + 2) absorbed.add(i + 1);
        reached[next.i] ??= new Map();
        reached[next.i]!.set(stateKey(next), next);
      }
    }
  }
  return { reached, absorbed, nOptions };
}

const start = (): State => ({ i: 0, scope: "", open: true, seen: false });

function buildForall(words: readonly Word[], arity: Arity | undefined): Forall {
  const base = { words, arity, kinds: new Map<string, Kinds>() };
  const { reached, absorbed, nOptions } = walkStates(base);
  const sure = new Map<number, SureOption>();
  for (let i = 0; i < nOptions; i++) {
    const states = [...(reached[i]?.values() ?? [])];
    const w = words[i]!;
    if (!states.length || absorbed.has(i) || !isFlag(w) || !states.every((s) => s.open)) continue;
    const kindsList = states.map((s) => kindsIn(base, s.scope));
    const [first, ...rest] = kindsList.map((kinds) => sureIdentifiers(w.text, kinds));
    const next = words[i + 1];
    const nextText = next && isStatic(next) ? next.text : undefined;
    const values = kindsList.map((kinds) => optionValue(w.text, nextText, kinds));
    const same = values.every((v) => v !== undefined && JSON.stringify(v) === JSON.stringify(values[0]));
    sure.set(i, {
      ids: first!.filter((id) => rest.every((ids) => ids.includes(id))),
      leading: states.every((s) => s.scope === ""),
      ...(same ? { value: values[0]! } : {}),
    });
  }
  const nStatic = words.findIndex((w) => !isStatic(w));
  return { ...base, nStatic: nStatic < 0 ? words.length : nStatic, nOptions, sure, afterMemo: new Map() };
}

/**
 * Whether every parse passes `check` before it ends or reaches a word that is
 * not static. `check` gives `done` when the parse holds, `fail` when it fails,
 * else a mark that the next states of the parse carry: the progress of the
 * check.
 */
function everyParse(forall: Forall, check: (s: State, mark: number) => "done" | "fail" | number): boolean {
  const seen = new Set<string>();
  const stack: [State, number][] = [[start(), 0]];
  while (stack.length) {
    const [s, mark] = stack.pop()!;
    const key = `${mark}:${stateKey(s)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (s.i >= forall.nStatic) return false;
    const result = check(s, mark);
    if (result === "fail") return false;
    if (result === "done") continue;
    for (const next of steps(forall, s)) stack.push([next, result]);
  }
  return true;
}

/** Whether the sequence of positionals of every parse starts with `patterns`. */
function everyStreamMatches(patterns: readonly string[], forall: Forall): boolean {
  return everyParse(forall, (s, pos) => {
    const w = forall.words[s.i]!;
    if (!isPositional(w, s.open)) return pos;
    if (!globMatches(patterns[pos]!, w.text)) return "fail";
    return pos + 1 === patterns.length ? "done" : pos + 1;
  });
}

/** Whether every parse has a positional that matches a glob of `patterns`. */
function everyParseHasPositional(patterns: readonly string[], forall: Forall): boolean {
  return everyParse(forall, (s) => {
    const w = forall.words[s.i]!;
    return isPositional(w, s.open) && someGlob(patterns, w.text) ? "done" : 0;
  });
}

/** The indices where every parse has seen a positional that matches a glob of `after`. */
function seenAfter(after: readonly string[], forall: Forall): ReadonlySet<number> {
  const key = JSON.stringify(after);
  let indices = forall.afterMemo.get(key);
  if (!indices) {
    const { reached } = walkStates(forall, after);
    indices = new Set([...forall.sure.keys()].filter((i) => [...(reached[i]?.values() ?? [])].every((s) => s.seen)));
    forall.afterMemo.set(key, indices);
  }
  return indices;
}

/** Whether the plain fields of a gate match in every parse. Identifiers match exactly. */
function universalMatch(gate: DenyGate, forall: Forall): boolean {
  const sure = [...forall.sure];
  if (gate.options && !sure.some(([, o]) => intersects(o.ids, gate.options!))) return false;
  if (gate.leading_options && !sure.some(([, o]) => o.leading && intersects(o.ids, gate.leading_options!))) return false;
  if (gate.positionals?.length && !everyStreamMatches(gate.positionals, forall)) return false;
  if (gate.any_positionals && !everyParseHasPositional(gate.any_positionals, forall)) return false;
  if (gate.bundle) {
    const first = forall.words[0];
    if (!(first && isStatic(first) && bundleHas(gate.bundle, first.text))) return false;
  }
  if (gate.options_after) {
    const { positionals, options } = gate.options_after;
    const seen = seenAfter(positionals, forall);
    if (!sure.some(([i, o]) => seen.has(i) && intersects(o.ids, options))) return false;
  }
  return true;
}

/**
 * Whether `cond` holds in every parse: some word names a listed option, and
 * every word that may name one, abbreviations included, gives in every parse
 * a value to a listed option spelled in full, each value matching a glob.
 * False when a word may expand to an option.
 */
function optionValuesMust(cond: OptionValues, ctx: LeafContext): boolean {
  if (ctx.exist.hasDynamic) return false;
  const { sure } = ctx.forall();
  let hit = false;
  for (const [i, candidates] of ctx.exist.flagCandidates) {
    if (!matchOptions(candidates, cond.options)) continue;
    const value = sure.get(i)?.value;
    if (!value || !cond.options.includes(value.id) || !value.values.every((v) => someGlob(cond.values, v))) return false;
    hit = true;
  }
  return hit;
}

/** Whether `cond` may hold: some listed option may occur. Values are not read. */
function optionValuesMay(cond: OptionValues, exist: Exist): boolean {
  return exist.hasDynamic || [...exist.flagCandidates.values()].some((c) => matchOptions(c, cond.options));
}

/**
 * Whether a gate holds in some parse: its plain fields match in some parse,
 * its `option_values` may hold, and no `unless` gate holds in every parse.
 *
 * @param gate The gate.
 * @param ctx The context of the command's words.
 *
 * @returns True when the gate may hold.
 */
export function gateMay(gate: Gate | DenyGate, ctx: LeafContext): boolean {
  const g = gate as Gate;
  return (
    existentialMatch(g, ctx.exist) &&
    (g.option_values === undefined || optionValuesMay(g.option_values, ctx.exist)) &&
    !(g.unless ?? []).some((u) => gateMust(u, ctx))
  );
}

/**
 * Whether a gate holds in every parse: its plain fields match in every parse,
 * its `option_values` holds in every parse, and every `unless` gate fails in
 * every parse.
 *
 * @param gate The gate.
 * @param ctx The context of the command's words.
 *
 * @returns True when the gate must hold.
 */
export function gateMust(gate: Gate | DenyGate, ctx: LeafContext): boolean {
  const g = gate as Gate;
  return (
    universalMatch(g, ctx.forall()) &&
    (g.option_values === undefined || optionValuesMust(g.option_values, ctx)) &&
    !(g.unless ?? []).some((u) => gateMay(u, ctx))
  );
}

/** An option value and the index of the word that holds it. */
export type WordValue = { value: string; word: number };

/**
 * Every value a listed option may get in some parse, abbreviations included.
 * `--name=v` and `-name=v` give `v`; `--name` and a one-dash long name give
 * the next word.
 * In a cluster, each listed letter up to the first taker letter gives the
 * rest of the word (also without a leading `=`), or the next word as the last
 * letter.
 *
 * @returns The values in the order of the option words, or undefined when a
 *          next word that would be a value is not static.
 */
function possibleValues(options: readonly string[], exist: Exist): WordValue[] | undefined {
  const { words } = exist;
  const values: WordValue[] = [];
  let unknown = false;
  const addNext = (i: number) => {
    const next = words[i + 1];
    if (!next) return;
    if (!isStatic(next)) unknown = true;
    values.push({ value: next.text, word: i + 1 });
  };
  for (const [i, candidates] of exist.flagCandidates) {
    if (!matchOptions(candidates, options)) continue;
    const text = words[i]!.text;
    if (text.startsWith("--")) {
      const eq = text.indexOf("=", 2);
      if (eq >= 0) values.push({ value: text.slice(eq + 1), word: i });
      else addNext(i);
      continue;
    }
    if (matchOptions(candidates.filter((c) => c.length > 1), options)) {
      const eq = text.indexOf("=", 2);
      if (eq >= 0) values.push({ value: text.slice(eq + 1), word: i });
      else addNext(i);
    }
    for (let j = 1; j < text.length; j++) {
      const letter = text[j]!;
      if (options.includes(letter)) {
        const rest = text.slice(j + 1);
        if (rest === "") addNext(i);
        else {
          values.push({ value: rest, word: i });
          if (rest.startsWith("=")) values.push({ value: rest.slice(1), word: i });
        }
      }
      if (exist.takers.has(letter)) break;
    }
  }
  return unknown ? undefined : values;
}

/**
 * The positionals that every parse reads.
 *
 * @param forall The universal reading of the words.
 *
 * @returns The indices of the positionals, in order. Undefined when a word is
 *          not static, or the parses disagree on a word: one takes it as a
 *          positional and another as an option value or option.
 */
function surePositionals(forall: Forall): number[] | undefined {
  const { words } = forall;
  if (forall.nStatic < words.length) return undefined;
  const { reached, absorbed } = walkStates(forall);
  const indices: number[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const readings = new Set([...(reached[i]?.values() ?? [])].map((s) => isPositional(w, s.open)));
    if (readings.size > 1 || (readings.has(true) && absorbed.has(i))) return undefined;
    if (readings.has(true)) indices.push(i);
  }
  return indices;
}

/**
 * The positionals that a selector picks (`PositionalSelector` in `schema.ts`).
 *
 * @param selector The selector.
 * @param skip The number of leading positionals that the selector does not count.
 * @param forall The universal reading of the words.
 *
 * @returns The indices of the picked words, or undefined when the positionals
 *          are not the same in every parse.
 */
function selectPositionals(selector: string, skip: number, forall: Forall): number[] | undefined {
  const all = surePositionals(forall);
  if (!all) return undefined;
  if (selector === "--") {
    const end = forall.words.findIndex((w, i) => isDashDash(w) && !all.includes(i));
    return end < 0 ? [] : all.filter((i) => i > end);
  }
  const list = all.slice(skip);
  const n = Number(/\d+/.exec(selector)![0]);
  if (selector.startsWith("..-")) return list.slice(0, Math.max(0, list.length - n + 1));
  if (selector.endsWith("..")) return list.slice(n - 1);
  const at = selector.startsWith("-") ? list.length - n : n - 1;
  return at >= 0 && at < list.length ? [list[at]!] : [];
}

/**
 * The files that one effect of a command names: every value a listed option
 * may get in some parse, and the positionals that the selector picks, except
 * those that match a `not_files` glob. Over-approximated: a word that names a
 * listed option in some parse gives a target whether or not the command
 * reads it so.
 *
 * @param item The effect.
 * @param ctx The context of the command's words.
 *
 * @returns The targets, option values first, each in word order. None when the
 *          `when` gate holds in no parse. Undefined when a target matches an
 *          `opaque` glob, a target word is not static, a word may expand to
 *          an option, or the parses disagree on the positionals.
 */
export function effectTargets(item: EffectItem, ctx: LeafContext): WordValue[] | undefined {
  if (item.when && !gateMay(item.when, ctx)) return [];
  if (ctx.exist.hasDynamic) return undefined;
  const { options, positionals } = item.targets;
  const values = options ? possibleValues(options, ctx.exist) : [];
  const picked = positionals === undefined ? [] : selectPositionals(positionals, item.when?.positionals?.length ?? 0, ctx.forall());
  if (!values || !picked) return undefined;
  const targets = [...values, ...picked.map((i) => ({ value: ctx.exist.words[i]!.text, word: i }))];
  if (targets.some((t) => someGlob(item.opaque ?? [], t.value))) return undefined;
  return targets.filter((t) => !someGlob(item.not_files ?? [], t.value));
}
