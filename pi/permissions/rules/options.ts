import { someGlob } from "./glob.ts";

/** The hinted kind of an option: it takes the next word as its value, takes none, or takes the next word only when it matches a glob of `takerIf`. */
export type Kind = "taker" | "boolean" | { takerIf: readonly string[] };

/** Hinted kind per arity token (`-x`, `--name`, `-name`), in one scope. */
export type Kinds = ReadonlyMap<string, Kind>;

/** Whether an option word takes the next word as its value. */
export type TakesNext = "always" | "never" | "maybe";

/** The option in a word that takes a value, and its value under each parser convention: `-X=GET` gives `GET` (pflag) and `=GET` (getopt). */
export type OptionValue = { id: string; values: string[] };

/** The part of a word before its first whitespace. */
const head = (word: string) => /^\S*/.exec(word)![0];

/** Whether a word is a long option with one dash (`-delete`) per the hints: the whole word is a hinted token. */
const isOneDashLong = (word: string, kinds: Kinds) => !word.startsWith("--") && word.length > 2 && kinds.has(word);

/** Whether an option of a hinted kind takes `next`, the word after it (undefined when not known). */
function takesWord(kind: Kind | undefined, next: string | undefined): TakesNext {
  if (kind === undefined) return "maybe";
  if (typeof kind === "object") return next === undefined ? "maybe" : someGlob(kind.takerIf, next) ? "always" : "never";
  return kind === "taker" ? "always" : "never";
}

/**
 * Whether an option word takes the next word as its value.
 *
 * @param word A dash word other than `-` and `--`.
 * @param next The text of the word after it, undefined when there is none or
 *             it is not known before the command runs.
 * @param kinds The hinted kind per token.
 *
 * @returns `never` for `--x=v`. A bare `--x`, or a hinted `-name`, follows its
 *          kind, else `maybe`. A cluster `-abc` follows its first letter that is
 *          not a hinted boolean: a taker gives `always` as the last letter, else
 *          `never` (the rest is its value). An unhinted letter gives `maybe`.
 *          A cluster of hinted booleans only gives `never`. A conditional taker
 *          is a taker whose `always` holds only when `next` matches its globs:
 *          `never` when it does not, `maybe` when `next` is not known.
 */
export function takesNext(word: string, next: string | undefined, kinds: Kinds): TakesNext {
  if (word.startsWith("--") || isOneDashLong(word, kinds)) {
    if (word.startsWith("--") && word.indexOf("=", 2) >= 0) return "never";
    return takesWord(kinds.get(word), next);
  }
  const letters = word.slice(1);
  for (let i = 0; i < letters.length; i++) {
    const kind = kinds.get(`-${letters[i]}`);
    if (kind === "boolean") continue;
    if (kind === undefined) return "maybe";
    return i === letters.length - 1 ? takesWord(kind, next) : "never";
  }
  return "never";
}

/**
 * The identifiers an option word carries in every reading of a cluster. Only the
 * text before its first whitespace counts.
 *
 * @param word A dash word.
 * @param kinds The hinted kind per token.
 *
 * @returns `name` for `--name[=v]` and a hinted `-name`. For `-abc`, the letters
 *          up to and including the first that is not a hinted boolean: a later
 *          letter may be its value.
 */
export function sureIdentifiers(word: string, kinds: Kinds): string[] {
  const first = head(word);
  if (first.startsWith("--")) {
    const name = /^[^=]+/.exec(first.slice(2))?.[0];
    return name ? [name] : [];
  }
  if (isOneDashLong(first, kinds)) return [first.slice(1)];
  const ids: string[] = [];
  for (const letter of first.slice(1)) {
    ids.push(letter);
    if (kinds.get(`-${letter}`) !== "boolean") break;
  }
  return ids;
}

/**
 * The option in a word that takes a value, and that value. `--name=v` gives
 * `v`. A hinted taker `--name` or `-name` gives the next word. In a cluster,
 * hinted booleans are skipped and the first other letter must be a hinted
 * taker: it gets the next word as the last letter, else the rest of the
 * word. A rest that starts with `=` also gives the rest without it (`-X=GET`
 * is `GET` in pflag, `=GET` in getopt). A conditional taker gets the next
 * word only when the word matches its globs.
 *
 * @param word A dash word other than `-` and `--`.
 * @param next The word after it.
 * @param kinds The hinted kind per token.
 *
 * @returns The option and its values, or undefined when no option in the word
 *          takes a value, an unhinted letter comes first, or a taker is the last
 *          word.
 */
export function optionValue(word: string, next: string | undefined, kinds: Kinds): OptionValue | undefined {
  if (word.startsWith("--") || isOneDashLong(word, kinds)) {
    const assigned = /^--([^=]+)=(.*)$/s.exec(word);
    if (assigned) return { id: assigned[1]!, values: [assigned[2]!] };
    return next !== undefined && takesWord(kinds.get(word), next) === "always" ? { id: word.replace(/^--?/, ""), values: [next] } : undefined;
  }
  const letters = word.slice(1);
  for (let i = 0; i < letters.length; i++) {
    const letter = letters[i]!;
    const kind = kinds.get(`-${letter}`);
    if (kind === "boolean") continue;
    if (kind === undefined) return undefined;
    const rest = letters.slice(i + 1);
    if (rest === "") return next !== undefined && takesWord(kind, next) === "always" ? { id: letter, values: [next] } : undefined;
    return { id: letter, values: rest.startsWith("=") ? [rest, rest.slice(1)] : [rest] };
  }
  return undefined;
}

/**
 * The identifiers one dash word with no whitespace may carry: its letters and
 * the whole name for `-abc`, also the name before `=` for `-name=v` (Go's
 * flag syntax), the name for `--name[=v]`. In `-abc`, a letter in `takers`
 * ends the letters: the rest is its value.
 *
 * @param segment One whitespace-free part of a word.
 * @param takers Letters that take a value.
 *
 * @returns The candidates, and whether the word holds a value.
 */
function segmentCandidates(segment: string, takers: ReadonlySet<string>): [string[], boolean] {
  let name = segment;
  if (segment.startsWith("--")) {
    const eq = segment.indexOf("=", 2);
    if (eq >= 2) name = segment.slice(0, eq);
  }
  const valued = name !== segment;
  if (name === "-" || name === "--") return [[], valued];
  if (name.startsWith("--")) return [[name.slice(2)], valued];
  const body = name.slice(1);
  const out = new Set<string>();
  for (const letter of body) {
    out.add(letter);
    if (takers.has(letter)) return [[...out], true];
  }
  out.add(body);
  const eq = body.indexOf("=");
  if (eq > 0) out.add(body.slice(0, eq));
  return [[...out], false];
}

/**
 * The identifiers a word may carry as an option, over-approximated: an extra
 * candidate can only widen an ask or deny match, and a real one is missed only
 * when `takers` is wrong. Each whitespace-separated segment that starts with
 * `-` is its own dash word, as perl reads `-p -i` in one word as two switches.
 * Other segments, and every segment after a `--name=value` one, are dropped:
 * getopt stops at the whitespace, or has taken the rest as a value.
 *
 * @param word A word.
 * @param takers Letters that take a value in every scope: in a cluster, the
 *               rest of the segment is that letter's value.
 *
 * @returns The candidates, none for a word that is not a dash word.
 */
export function optionCandidates(word: string, takers: ReadonlySet<string>): string[] {
  if (!word.startsWith("-")) return [];
  const out = new Set<string>();
  for (const segment of word.split(/\s+/)) {
    if (!segment.startsWith("-")) continue;
    const [candidates, valued] = segmentCandidates(segment, takers);
    for (const c of candidates) out.add(c);
    if (valued) break;
  }
  return [...out];
}

/**
 * Whether a candidate matches a rule identifier: a letter exactly, a longer
 * candidate when it is a prefix of the rule's name (GNU long options take
 * abbreviations, `--out` for `--output`).
 *
 * @param candidates The identifiers a word may carry.
 * @param rule Identifiers of a gate.
 *
 * @returns True when some candidate matches some rule identifier.
 */
export function matchOptions(candidates: readonly string[], rule: readonly string[]): boolean {
  return candidates.some((c) => rule.some((r) => (c.length === 1 ? c === r : r.startsWith(c))));
}
