import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};

// ../pi/permissions/index.ts
import { realpathSync as realpathSync4 } from "node:fs";
import { isAbsolute as isAbsolute3 } from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  getAgentDir as getAgentDir2
} from "@earendil-works/pi-coding-agent";

// ../pi/call-analysis/index.ts
import { basename } from "node:path";

// ../pi/lib/file-version.ts
import { lstatSync, statSync } from "node:fs";
function fileVersion(path2, { follow = true } = {}) {
  const stat = (follow ? statSync : lstatSync)(path2, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.mtimeNs}:${stat.size}:${stat.ino}` : "missing";
}

// ../pi/call-analysis/commands/glob.ts
function globMatches(glob, text) {
  const parts2 = glob.split("*");
  if (parts2.length === 1) return glob === text;
  const first = parts2[0];
  const last = parts2.at(-1);
  if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) return false;
  let at = first.length;
  const end = text.length - last.length;
  for (const part of parts2.slice(1, -1)) {
    const found = text.indexOf(part, at);
    if (found < 0 || found + part.length > end) return false;
    at = found + part.length;
  }
  return true;
}
var someGlob = (patterns, text) => patterns.some((p) => globMatches(p, text));

// ../pi/call-analysis/commands/options.ts
var head = (word) => /^\S*/.exec(word)[0];
var isOneDashLong = (word, kinds) => !word.startsWith("--") && word.length > 2 && kinds.has(word);
function takesWord(kind, next) {
  if (kind === void 0) return "maybe";
  if (typeof kind === "object") return next === void 0 ? "maybe" : someGlob(kind.takerIf, next) ? "always" : "never";
  return kind === "taker" ? "always" : "never";
}
function takesNext(word, next, kinds) {
  if (word.startsWith("--") || isOneDashLong(word, kinds)) {
    if (word.startsWith("--") && word.indexOf("=", 2) >= 0) return "never";
    return takesWord(kinds.get(word), next);
  }
  const letters = word.slice(1);
  for (let i2 = 0; i2 < letters.length; i2++) {
    const kind = kinds.get(`-${letters[i2]}`);
    if (kind === "boolean") continue;
    if (kind === void 0) return "maybe";
    return i2 === letters.length - 1 ? takesWord(kind, next) : "never";
  }
  return "never";
}
function sureIdentifiers(word, kinds) {
  const first = head(word);
  if (first.startsWith("--")) {
    const name2 = /^[^=]+/.exec(first.slice(2))?.[0];
    return name2 ? [name2] : [];
  }
  if (isOneDashLong(first, kinds)) return [first.slice(1)];
  const ids = [];
  for (const letter of first.slice(1)) {
    ids.push(letter);
    if (kinds.get(`-${letter}`) !== "boolean") break;
  }
  return ids;
}
function optionValue(word, next, kinds) {
  if (word.startsWith("--") || isOneDashLong(word, kinds)) {
    const assigned2 = /^--([^=]+)=(.*)$/s.exec(word);
    if (assigned2) return { id: assigned2[1], values: [assigned2[2]] };
    return next !== void 0 && takesWord(kinds.get(word), next) === "always" ? { id: word.replace(/^--?/, ""), values: [next] } : void 0;
  }
  const letters = word.slice(1);
  for (let i2 = 0; i2 < letters.length; i2++) {
    const letter = letters[i2];
    const kind = kinds.get(`-${letter}`);
    if (kind === "boolean") continue;
    if (kind === void 0) return void 0;
    const rest = letters.slice(i2 + 1);
    if (rest === "") return next !== void 0 && takesWord(kind, next) === "always" ? { id: letter, values: [next] } : void 0;
    return { id: letter, values: rest.startsWith("=") ? [rest, rest.slice(1)] : [rest] };
  }
  return void 0;
}
function segmentCandidates(segment, takers) {
  let name2 = segment;
  if (segment.startsWith("--")) {
    const eq2 = segment.indexOf("=", 2);
    if (eq2 >= 2) name2 = segment.slice(0, eq2);
  }
  const valued = name2 !== segment;
  if (name2 === "-" || name2 === "--") return [[], valued];
  if (name2.startsWith("--")) return [[name2.slice(2)], valued];
  const body2 = name2.slice(1);
  const out2 = /* @__PURE__ */ new Set();
  for (const letter of body2) {
    out2.add(letter);
    if (takers.has(letter)) return [[...out2], true];
  }
  out2.add(body2);
  const eq = body2.indexOf("=");
  if (eq > 0) out2.add(body2.slice(0, eq));
  return [[...out2], false];
}
function optionCandidates(word, takers) {
  if (!word.startsWith("-")) return [];
  const out2 = /* @__PURE__ */ new Set();
  for (const segment of word.split(/\s+/)) {
    if (!segment.startsWith("-")) continue;
    const [candidates, valued] = segmentCandidates(segment, takers);
    for (const c of candidates) out2.add(c);
    if (valued) break;
  }
  return [...out2];
}
function matchOptions(candidates, rule) {
  return candidates.some((c) => rule.some((r) => c.length === 1 ? c === r : r.startsWith(c)));
}

// ../pi/call-analysis/commands/match.ts
var isStatic = (w) => w.knowledge === "static";
var isDashDash = (w) => isStatic(w) && w.text === "--";
var isFlag = (w) => isStatic(w) && w.text.startsWith("-") && w.text !== "-" && w.text !== "--";
var isPlain = (w) => !isFlag(w) && !isDashDash(w);
var intersects = (a, b) => a.some((x) => b.includes(x));
var stateKey = (s) => `${s.i}${s.open ? "+" : "-"}${s.seen ? "!" : ""}${s.scope}`;
function leafContext(words2, arity2) {
  const exist = buildExist(words2, everyScopeTakers(arity2));
  let forall;
  return { exist, forall: () => forall ??= buildForall(words2, arity2) };
}
function arityKinds(arity2, scope) {
  const listed = /* @__PURE__ */ new Map();
  const add = (token, kind) => {
    const before = listed.get(token);
    listed.set(token, before === void 0 || JSON.stringify(before) === JSON.stringify(kind) ? kind : false);
  };
  for (const key of /* @__PURE__ */ new Set([scope, "*"])) {
    const hints = arity2?.[key];
    for (const token of hints?.takers ?? []) add(token, "taker");
    for (const token of hints?.booleans ?? []) add(token, "boolean");
    for (const [token, globs] of Object.entries(hints?.takers_if ?? {})) add(token, { takerIf: globs });
  }
  return new Map([...listed].filter((entry) => entry[1] !== false));
}
function everyScopeTakers(arity2) {
  const scopes = [.../* @__PURE__ */ new Set(["", "*", ...Object.keys(arity2 ?? {})])].map((s) => arityKinds(arity2, s));
  const takers = /* @__PURE__ */ new Set();
  for (const [token] of scopes[0]) {
    const letter = /^-([^-])$/.exec(token)?.[1];
    if (letter && scopes.every((kinds) => kinds.get(token) === "taker")) takers.add(letter);
  }
  return takers;
}
var endsOptions = (words2, i2) => isDashDash(words2[i2]) && !(i2 > 0 && isFlag(words2[i2 - 1]));
function buildExist(words2, takers) {
  const flagCandidates = /* @__PURE__ */ new Map();
  for (let i2 = 0; i2 < words2.length && !endsOptions(words2, i2); i2++) {
    if (isFlag(words2[i2])) flagCandidates.set(i2, optionCandidates(words2[i2].text, takers));
  }
  const subcommands = /* @__PURE__ */ new Set();
  const leading = /* @__PURE__ */ new Set();
  const seen = /* @__PURE__ */ new Set();
  const stack = [0];
  while (stack.length) {
    const i2 = stack.pop();
    if (i2 >= words2.length || seen.has(i2)) continue;
    seen.add(i2);
    const w = words2[i2];
    if (isDashDash(w)) {
      if (i2 + 1 < words2.length) subcommands.add(i2 + 1);
    } else if (isFlag(w)) {
      leading.add(i2);
      stack.push(i2 + 1);
      if (i2 + 1 < words2.length && (isPlain(words2[i2 + 1]) || isDashDash(words2[i2 + 1]))) stack.push(i2 + 2);
    } else {
      subcommands.add(i2);
    }
  }
  const positionals = /* @__PURE__ */ new Set();
  const firstDashDash = words2.findIndex(isDashDash);
  words2.forEach((w, i2) => {
    if (isPlain(w) || firstDashDash >= 0 && i2 > firstDashDash) positionals.add(i2);
  });
  const dynamicAt = (i2) => words2[i2].knowledge === "dynamic";
  return {
    words: words2,
    hasDynamic: words2.some((w) => w.knowledge === "dynamic"),
    takers,
    flagCandidates,
    leadingCandidates: [...leading].flatMap((i2) => optionCandidates(words2[i2].text, takers)),
    leadingDynamic: [...subcommands, ...leading].some(dynamicAt),
    positionals
  };
}
function someStreamMatches(patterns, exist) {
  const { words: words2 } = exist;
  const seen = /* @__PURE__ */ new Set();
  const stack = [[0, 0]];
  while (stack.length) {
    const [i2, pos] = stack.pop();
    if (pos === patterns.length) return true;
    const key = `${i2}:${pos}`;
    if (i2 >= words2.length || seen.has(key)) continue;
    seen.add(key);
    const w = words2[i2];
    if (isDashDash(w)) {
      let p = pos;
      for (let j = i2 + 1; j < words2.length && p < patterns.length; j++, p++) {
        if (!isStatic(words2[j])) return true;
        if (!globMatches(patterns[p], words2[j].text)) break;
      }
      if (p === patterns.length) return true;
    } else if (isFlag(w)) {
      stack.push([i2 + 1, pos]);
      if (i2 + 1 < words2.length && (isPlain(words2[i2 + 1]) || isDashDash(words2[i2 + 1]))) stack.push([i2 + 2, pos]);
    } else if (!isStatic(w)) {
      return true;
    } else if (globMatches(patterns[pos], w.text)) {
      stack.push([i2 + 1, pos + 1]);
    }
  }
  return false;
}
function firstPositionalMatch(after, exist) {
  let first = Number.POSITIVE_INFINITY;
  for (const j of exist.positionals) {
    const w = exist.words[j];
    if (j < first && (!isStatic(w) || someGlob(after, w.text))) first = j;
  }
  return first;
}
function bundleMay(letters, words2) {
  const first = words2[0];
  if (!first) return false;
  return !isStatic(first) || bundleHas(letters, first.text);
}
var bundleHas = (letters, text) => !text.startsWith("-") && letters.some((l) => text.includes(l));
function existentialMatch(pattern, exist) {
  const flags2 = [...exist.flagCandidates];
  if (pattern.options && !(exist.hasDynamic || flags2.some(([, c]) => matchOptions(c, pattern.options)))) return false;
  if (pattern.leading_options && !(exist.leadingDynamic || matchOptions(exist.leadingCandidates, pattern.leading_options))) return false;
  if (pattern.positionals?.length && !someStreamMatches(pattern.positionals, exist)) return false;
  if (pattern.any_positionals) {
    const patterns = pattern.any_positionals;
    const some = [...exist.positionals].some((i2) => !isStatic(exist.words[i2]) || someGlob(patterns, exist.words[i2].text));
    if (!some) return false;
  }
  if (pattern.bundle && !bundleMay(pattern.bundle, exist.words)) return false;
  if (pattern.options_after) {
    const { positionals, options } = pattern.options_after;
    const first = firstPositionalMatch(positionals, exist);
    const some = flags2.some(([i2, c]) => i2 > first && matchOptions(c, options));
    if (!(exist.hasDynamic || some)) return false;
  }
  return true;
}
function kindsIn(forall, scope) {
  let kinds = forall.kinds.get(scope);
  if (!kinds) {
    kinds = arityKinds(forall.arity, scope);
    forall.kinds.set(scope, kinds);
  }
  return kinds;
}
var isPositional = (w, open) => !open || isPlain(w);
function steps(forall, s, after) {
  const w = forall.words[s.i];
  if (isPositional(w, s.open)) {
    let scope = s.scope;
    if (scope === "") scope = isStatic(w) && w.text !== "" && forall.arity && Object.hasOwn(forall.arity, w.text) ? w.text : "*";
    const seen = s.seen || after !== void 0 && isStatic(w) && someGlob(after, w.text);
    return [{ i: s.i + 1, scope, open: s.open, seen }];
  }
  if (isDashDash(w)) return [{ ...s, i: s.i + 1, open: false }];
  const following = forall.words[s.i + 1];
  const takes = takesNext(w.text, following && isStatic(following) ? following.text : void 0, kindsIn(forall, s.scope));
  const next = [];
  if (takes !== "always") next.push({ ...s, i: s.i + 1 });
  if (takes !== "never" && s.i + 1 < forall.words.length) next.push({ ...s, i: s.i + 2 });
  return next;
}
function walkStates(forall, after) {
  const { words: words2, arity: arity2 } = forall;
  const namedScopes = Object.keys(arity2 ?? {}).some((k) => k !== "" && k !== "*");
  const reached = [/* @__PURE__ */ new Map([[stateKey(start2()), start2()]])];
  const absorbed = /* @__PURE__ */ new Set();
  let nOptions = words2.length;
  for (let i2 = 0; i2 < words2.length; i2++) {
    const states = [...reached[i2]?.values() ?? []];
    const w = words2[i2];
    if (w.knowledge === "dynamic" || w.knowledge === "single" && namedScopes && states.some((s) => s.open && s.scope === "")) {
      nOptions = i2;
      break;
    }
    for (const s of states) {
      for (const next of steps(forall, s, after)) {
        if (next.i === i2 + 2) absorbed.add(i2 + 1);
        reached[next.i] ??= /* @__PURE__ */ new Map();
        reached[next.i].set(stateKey(next), next);
      }
    }
  }
  return { reached, absorbed, nOptions };
}
var start2 = () => ({ i: 0, scope: "", open: true, seen: false });
function buildForall(words2, arity2) {
  const base = { words: words2, arity: arity2, kinds: /* @__PURE__ */ new Map() };
  const { reached, absorbed, nOptions } = walkStates(base);
  const sure = /* @__PURE__ */ new Map();
  for (let i2 = 0; i2 < nOptions; i2++) {
    const states = [...reached[i2]?.values() ?? []];
    const w = words2[i2];
    if (!states.length || absorbed.has(i2) || !isFlag(w) || !states.every((s) => s.open)) continue;
    const kindsList = states.map((s) => kindsIn(base, s.scope));
    const [first, ...rest] = kindsList.map((kinds) => sureIdentifiers(w.text, kinds));
    const next = words2[i2 + 1];
    const nextText = next && isStatic(next) ? next.text : void 0;
    const values = kindsList.map((kinds) => optionValue(w.text, nextText, kinds));
    const same = values.every((v) => v !== void 0 && JSON.stringify(v) === JSON.stringify(values[0]));
    sure.set(i2, {
      ids: first.filter((id) => rest.every((ids) => ids.includes(id))),
      leading: states.every((s) => s.scope === ""),
      ...same ? { value: values[0] } : {}
    });
  }
  const nStatic = words2.findIndex((w) => !isStatic(w));
  return { ...base, nStatic: nStatic < 0 ? words2.length : nStatic, nOptions, sure, afterMemo: /* @__PURE__ */ new Map() };
}
function everyParse(forall, check) {
  const seen = /* @__PURE__ */ new Set();
  const stack = [[start2(), 0]];
  while (stack.length) {
    const [s, mark] = stack.pop();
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
function everyStreamMatches(patterns, forall) {
  return everyParse(forall, (s, pos) => {
    const w = forall.words[s.i];
    if (!isPositional(w, s.open)) return pos;
    if (!globMatches(patterns[pos], w.text)) return "fail";
    return pos + 1 === patterns.length ? "done" : pos + 1;
  });
}
function everyParseHasPositional(patterns, forall) {
  return everyParse(forall, (s) => {
    const w = forall.words[s.i];
    return isPositional(w, s.open) && someGlob(patterns, w.text) ? "done" : 0;
  });
}
function seenAfter(after, forall) {
  const key = JSON.stringify(after);
  let indices = forall.afterMemo.get(key);
  if (!indices) {
    const { reached } = walkStates(forall, after);
    indices = new Set([...forall.sure.keys()].filter((i2) => [...reached[i2]?.values() ?? []].every((s) => s.seen)));
    forall.afterMemo.set(key, indices);
  }
  return indices;
}
function universalMatch(pattern, forall) {
  const sure = [...forall.sure];
  if (pattern.options && !sure.some(([, o]) => intersects(o.ids, pattern.options))) return false;
  if (pattern.leading_options && !sure.some(([, o]) => o.leading && intersects(o.ids, pattern.leading_options))) return false;
  if (pattern.positionals?.length && !everyStreamMatches(pattern.positionals, forall)) return false;
  if (pattern.any_positionals && !everyParseHasPositional(pattern.any_positionals, forall)) return false;
  if (pattern.bundle) {
    const first = forall.words[0];
    if (!(first && isStatic(first) && bundleHas(pattern.bundle, first.text))) return false;
  }
  if (pattern.options_after) {
    const { positionals, options } = pattern.options_after;
    const seen = seenAfter(positionals, forall);
    if (!sure.some(([i2, o]) => seen.has(i2) && intersects(o.ids, options))) return false;
  }
  return true;
}
function optionValuesMust(cond, ctx) {
  if (ctx.exist.hasDynamic) return false;
  const { sure } = ctx.forall();
  let hit = false;
  for (const [i2, candidates] of ctx.exist.flagCandidates) {
    if (!matchOptions(candidates, cond.options)) continue;
    const value = sure.get(i2)?.value;
    if (!value || !cond.options.includes(value.id) || !value.values.every((v) => someGlob(cond.values, v))) return false;
    hit = true;
  }
  return hit;
}
function optionValuesMay(cond, exist) {
  return exist.hasDynamic || [...exist.flagCandidates.values()].some((c) => matchOptions(c, cond.options));
}
function patternMay(pattern, ctx) {
  return existentialMatch(pattern, ctx.exist) && (pattern.option_values === void 0 || optionValuesMay(pattern.option_values, ctx.exist)) && !(pattern.unless ?? []).some((u) => patternMust(u, ctx));
}
function patternMust(pattern, ctx) {
  return universalMatch(pattern, ctx.forall()) && (pattern.option_values === void 0 || optionValuesMust(pattern.option_values, ctx)) && !(pattern.unless ?? []).some((u) => patternMay(u, ctx));
}
function possibleValues(options, exist) {
  const { words: words2 } = exist;
  const values = [];
  let unknown = false;
  const addNext = (i2) => {
    const next = words2[i2 + 1];
    if (!next) return;
    if (!isStatic(next)) unknown = true;
    values.push({ value: next.text, word: i2 + 1 });
  };
  for (const [i2, candidates] of exist.flagCandidates) {
    if (!matchOptions(candidates, options)) continue;
    const text = words2[i2].text;
    if (text.startsWith("--")) {
      const eq = text.indexOf("=", 2);
      if (eq >= 0) values.push({ value: text.slice(eq + 1), word: i2 });
      else addNext(i2);
      continue;
    }
    if (matchOptions(candidates.filter((c) => c.length > 1), options)) {
      const eq = text.indexOf("=", 2);
      if (eq >= 0) values.push({ value: text.slice(eq + 1), word: i2 });
      else addNext(i2);
    }
    for (let j = 1; j < text.length; j++) {
      const letter = text[j];
      if (options.includes(letter)) {
        const rest = text.slice(j + 1);
        if (rest === "") addNext(i2);
        else {
          values.push({ value: rest, word: i2 });
          if (rest.startsWith("=")) values.push({ value: rest.slice(1), word: i2 });
        }
      }
      if (exist.takers.has(letter)) break;
    }
  }
  return unknown ? void 0 : values;
}
function surePositionals(forall) {
  const { words: words2 } = forall;
  if (forall.nStatic < words2.length) return void 0;
  const { reached, absorbed } = walkStates(forall);
  const indices = [];
  for (let i2 = 0; i2 < words2.length; i2++) {
    const w = words2[i2];
    const readings = new Set([...reached[i2]?.values() ?? []].map((s) => isPositional(w, s.open)));
    if (readings.size > 1 || readings.has(true) && absorbed.has(i2)) return void 0;
    if (readings.has(true)) indices.push(i2);
  }
  return indices;
}
function selectPositionals(selector, skip, forall) {
  const all = surePositionals(forall);
  if (!all) return void 0;
  if (selector === "--") {
    const end = forall.words.findIndex((w, i2) => isDashDash(w) && !all.includes(i2));
    return end < 0 ? [] : all.filter((i2) => i2 > end);
  }
  const list = all.slice(skip);
  const n = Number(/\d+/.exec(selector)[0]);
  if (selector.startsWith("..-")) return list.slice(0, Math.max(0, list.length - n + 1));
  if (selector.endsWith("..")) return list.slice(n - 1);
  const at = selector.startsWith("-") ? list.length - n : n - 1;
  return at >= 0 && at < list.length ? [list[at]] : [];
}
function effectTargets(item, ctx) {
  if (item.when && !patternMay(item.when, ctx)) return [];
  if (ctx.exist.hasDynamic) return void 0;
  const { options, positionals } = item.targets;
  const values = options ? possibleValues(options, ctx.exist) : [];
  const picked = positionals === void 0 ? [] : selectPositionals(positionals, item.when?.positionals?.length ?? 0, ctx.forall());
  if (!values || !picked) return void 0;
  const targets = [...values, ...picked.map((i2) => ({ value: ctx.exist.words[i2].text, word: i2 }))];
  if (targets.some((t) => someGlob(item.opaque ?? [], t.value))) return void 0;
  return targets.filter((t) => !someGlob(item.not_files ?? [], t.value));
}

// ../pi/call-analysis/commands/classify.ts
function patternHolds(leaf, pattern, commands) {
  const ctx = leafContext(leaf.words, commands.get(leaf.name)?.arity);
  return patternMust(pattern, ctx) ? "every" : patternMay(pattern, ctx) ? "some" : void 0;
}
function classify(leaf, commands) {
  const own2 = commands.get(leaf.name);
  const wildcard = leaf.name.includes("/") ? void 0 : commands.get("*");
  const ctx = leafContext(leaf.words, own2?.arity);
  const ownKnown = own2 !== void 0 && (own2.calls === void 0 || own2.calls.some((p) => patternMust(p, ctx)));
  const known = ownKnown || (wildcard?.calls ?? []).some((p) => patternMust(p, ctx));
  return { known, effects: leafEffects(own2?.effects ?? [], ctx), runs: own2?.runs ?? [] };
}
function leafEffects(items, ctx) {
  const certain = new Set(items.filter((i2) => !i2.when || patternMust({ ...i2.when, unless: void 0 }, ctx)).map((i2) => `${i2.kind}/${i2.mode}`));
  return items.flatMap((item) => itemEffects(item, certain.has(`${item.kind}/${item.mode}`), ctx));
}
function itemEffects(item, certain, ctx) {
  if (item.when && !patternMay(item.when, ctx)) return [];
  const base = {
    kind: item.kind,
    ...item.mode ? { mode: item.mode } : {},
    ...certain ? {} : { possible: true },
    ...item.inPlace ? { inPlace: true } : {},
    ...item.fromInput ? { fromInput: true } : {}
  };
  if (!item.targets) return [base];
  const targets = effectTargets({ ...item, targets: item.targets }, ctx);
  return targets ? targets.map((target) => ({ ...base, target })) : [{ ...base, unknownTarget: true }];
}

// ../pi/call-analysis/commands/commands.json
var commands_default = {
  "*": {
    calls: [
      {
        leading_options: [
          "help",
          "version"
        ]
      }
    ]
  },
  ls: {},
  tree: {
    effects: [
      {
        when: {
          options: [
            "R"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o"
          ]
        }
      }
    ]
  },
  du: {},
  df: {},
  file: {
    effects: [
      {
        when: {
          options: [
            "C",
            "compile"
          ]
        },
        kind: "write",
        mode: "truncate"
      }
    ]
  },
  stat: {},
  nm: {},
  wc: {
    arity: {
      "*": {
        booleans: [
          "-l",
          "-c",
          "-w",
          "-m",
          "-L"
        ]
      }
    },
    effects: [
      {
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  column: {},
  eza: {},
  lsd: {},
  bat: {
    effects: [
      {
        when: {
          options: [
            "pager",
            "generate-config-file"
          ]
        },
        kind: "run"
      },
      {
        when: {
          positionals: [
            "cache"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          unless: [
            {
              positionals: [
                "cache"
              ]
            }
          ]
        },
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  mdfind: {},
  locate: {},
  "fc-list": {
    effects: [
      {
        kind: "write",
        mode: "modify"
      }
    ]
  },
  "fc-match": {
    effects: [
      {
        kind: "write",
        mode: "modify"
      }
    ]
  },
  which: {},
  whereis: {},
  type: {},
  whence: {},
  realpath: {},
  readlink: {},
  dirname: {},
  basename: {},
  command: {
    arity: {
      "": {
        booleans: [
          "-p",
          "-v"
        ]
      }
    },
    calls: [
      {
        leading_options: [
          "v",
          "V"
        ]
      }
    ]
  },
  cat: {
    effects: [
      {
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  head: {
    arity: {
      "*": {
        takers: [
          "-n",
          "-c"
        ],
        booleans: [
          "-q",
          "-v"
        ]
      }
    },
    effects: [
      {
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  tail: {
    arity: {
      "*": {
        takers: [
          "-n",
          "-c"
        ],
        booleans: [
          "-f",
          "-F",
          "-q",
          "-v",
          "-r"
        ]
      }
    },
    effects: [
      {
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  nl: {},
  less: {
    effects: [
      {
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  zless: {},
  gzip: {
    arity: {
      "*": {
        takers: [
          "-S",
          "--suffix"
        ],
        booleans: [
          "-d"
        ]
      }
    },
    calls: [
      {
        options: [
          "c",
          "stdout",
          "to-stdout",
          "t",
          "test",
          "l",
          "list"
        ]
      }
    ]
  },
  gunzip: {
    arity: {
      "*": {
        takers: [
          "-S",
          "--suffix"
        ],
        booleans: [
          "-d"
        ]
      }
    },
    calls: [
      {
        options: [
          "c",
          "stdout",
          "to-stdout",
          "t",
          "test",
          "l",
          "list"
        ]
      }
    ]
  },
  gzcat: {},
  bzcat: {},
  xzcat: {},
  lz4cat: {},
  zstdcat: {},
  tar: {
    arity: {
      "*": {
        booleans: [
          "-v"
        ]
      }
    },
    calls: [
      {
        options: [
          "t",
          "list",
          "d",
          "diff",
          "compare"
        ]
      },
      {
        bundle: [
          "t"
        ]
      },
      {
        options: [
          "c",
          "create",
          "x",
          "extract",
          "get",
          "r",
          "append",
          "u",
          "update",
          "A",
          "catenate",
          "concatenate",
          "delete",
          "I",
          "use-compress-program",
          "to-command",
          "checkpoint-action",
          "rmt-command",
          "rsh-command",
          "index-file",
          "volno-file",
          "F",
          "info-script",
          "new-volume-script",
          "W"
        ]
      },
      {
        bundle: [
          "c",
          "x",
          "r",
          "u",
          "A",
          "I",
          "F",
          "W"
        ]
      }
    ],
    effects: [
      {
        when: {
          options: [
            "c",
            "create",
            "x",
            "extract",
            "get",
            "r",
            "append",
            "u",
            "update",
            "A",
            "catenate",
            "concatenate",
            "delete",
            "index-file",
            "volno-file",
            "W"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          options: [
            "I",
            "use-compress-program",
            "to-command",
            "checkpoint-action",
            "rmt-command",
            "rsh-command",
            "F",
            "info-script",
            "new-volume-script"
          ]
        },
        kind: "run"
      },
      {
        when: {
          bundle: [
            "c",
            "x",
            "r",
            "u",
            "A",
            "W"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          bundle: [
            "I",
            "F"
          ]
        },
        kind: "run"
      }
    ]
  },
  bsdtar: {
    arity: {
      "*": {
        booleans: [
          "-v"
        ]
      }
    },
    calls: [
      {
        options: [
          "t",
          "list",
          "d",
          "diff",
          "compare"
        ]
      },
      {
        bundle: [
          "t"
        ]
      },
      {
        options: [
          "c",
          "create",
          "x",
          "extract",
          "get",
          "r",
          "append",
          "u",
          "update",
          "A",
          "catenate",
          "concatenate",
          "delete",
          "I",
          "use-compress-program",
          "to-command",
          "checkpoint-action",
          "rmt-command",
          "rsh-command",
          "index-file",
          "volno-file",
          "F",
          "info-script",
          "new-volume-script",
          "W"
        ]
      },
      {
        bundle: [
          "c",
          "x",
          "r",
          "u",
          "A",
          "I",
          "F",
          "W"
        ]
      }
    ],
    effects: [
      {
        when: {
          options: [
            "c",
            "create",
            "x",
            "extract",
            "get",
            "r",
            "append",
            "u",
            "update",
            "A",
            "catenate",
            "concatenate",
            "delete",
            "index-file",
            "volno-file",
            "W"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          options: [
            "I",
            "use-compress-program",
            "to-command",
            "checkpoint-action",
            "rmt-command",
            "rsh-command",
            "F",
            "info-script",
            "new-volume-script"
          ]
        },
        kind: "run"
      },
      {
        when: {
          bundle: [
            "c",
            "x",
            "r",
            "u",
            "A",
            "W"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          bundle: [
            "I",
            "F"
          ]
        },
        kind: "run"
      }
    ]
  },
  cd: {},
  set: {
    effects: [
      {
        when: {
          options: [
            "0",
            "1",
            "2",
            "3",
            "4",
            "5",
            "6",
            "7",
            "8",
            "9",
            "A",
            "B",
            "C",
            "D",
            "E",
            "F",
            "G",
            "H",
            "I",
            "J",
            "K",
            "L",
            "M",
            "N",
            "O",
            "P",
            "Q",
            "R",
            "S",
            "T",
            "U",
            "V",
            "W",
            "X",
            "Y",
            "Z",
            "b",
            "c",
            "d",
            "f",
            "g",
            "h",
            "i",
            "j",
            "k",
            "l",
            "m",
            "n",
            "o",
            "p",
            "q",
            "r",
            "s",
            "t",
            "w",
            "y",
            "z"
          ]
        },
        kind: "sys"
      },
      {
        when: {
          positionals: [
            "+*o*"
          ]
        },
        kind: "sys"
      },
      {
        when: {
          positionals: [
            "+*A*"
          ]
        },
        kind: "sys"
      },
      {
        when: {
          positionals: [
            "+*",
            "+*"
          ]
        },
        kind: "sys"
      }
    ]
  },
  pwd: {},
  echo: {},
  printf: {},
  seq: {},
  true: {},
  ":": {},
  false: {},
  test: {},
  help: {},
  sleep: {},
  break: {},
  continue: {},
  return: {},
  exit: {},
  shift: {},
  read: {},
  print: {
    effects: [
      {
        when: {
          options: [
            "s",
            "S",
            "z",
            "p",
            "u",
            "v",
            "P"
          ]
        },
        kind: "sys"
      }
    ]
  },
  grep: {
    arity: {
      "*": {
        takers: [
          "-e",
          "-f",
          "-A",
          "-B",
          "-C",
          "-m",
          "-d",
          "-D",
          "--regexp",
          "--file",
          "--after-context",
          "--before-context",
          "--context",
          "--max-count",
          "--include",
          "--exclude",
          "--exclude-dir",
          "--label"
        ],
        booleans: [
          "-r",
          "-R",
          "-i",
          "-n",
          "-l",
          "-L",
          "-c",
          "-v",
          "-w",
          "-x",
          "-o",
          "-q",
          "-s",
          "-h",
          "-H",
          "-E",
          "-F",
          "-G",
          "-P",
          "-z",
          "-Z",
          "-a",
          "-I",
          "-b",
          "--recursive",
          "--ignore-case",
          "--line-number",
          "--count",
          "--invert-match",
          "--word-regexp",
          "--line-regexp",
          "--only-matching",
          "--quiet",
          "--silent",
          "--no-filename",
          "--with-filename"
        ]
      }
    },
    effects: [
      {
        when: {
          unless: [
            {
              options: [
                "e",
                "f",
                "regexp",
                "file"
              ]
            }
          ]
        },
        kind: "read",
        targets: {
          positionals: "2.."
        },
        not_files: [
          "-"
        ]
      },
      {
        when: {
          options: [
            "e",
            "f",
            "regexp",
            "file"
          ]
        },
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      },
      {
        kind: "read",
        targets: {
          options: [
            "f",
            "file"
          ]
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  zgrep: {},
  rg: {
    effects: [
      {
        when: {
          options: [
            "pre",
            "hostname-bin"
          ]
        },
        kind: "run"
      },
      {
        when: {
          unless: [
            {
              options: [
                "e",
                "f",
                "regexp",
                "file",
                "files"
              ]
            }
          ]
        },
        kind: "read",
        targets: {
          positionals: "2.."
        },
        not_files: [
          "-"
        ]
      },
      {
        when: {
          options: [
            "e",
            "f",
            "regexp",
            "file",
            "files"
          ]
        },
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      },
      {
        kind: "read",
        targets: {
          options: [
            "f",
            "file"
          ]
        },
        not_files: [
          "-"
        ]
      }
    ],
    arity: {
      "*": {
        takers: [
          "-e",
          "-f",
          "-g",
          "-t",
          "-T",
          "-A",
          "-B",
          "-C",
          "-m",
          "-j",
          "-M",
          "-r",
          "-E",
          "--regexp",
          "--file",
          "--glob",
          "--iglob",
          "--type",
          "--type-not",
          "--after-context",
          "--before-context",
          "--context",
          "--max-count",
          "--threads",
          "--max-columns",
          "--max-depth",
          "--max-filesize",
          "--replace",
          "--encoding",
          "--sort",
          "--sortr",
          "--type-add",
          "--colors",
          "--pre",
          "--pre-glob",
          "--hostname-bin"
        ],
        booleans: [
          "-i",
          "-S",
          "-s",
          "-n",
          "-N",
          "-l",
          "-c",
          "-v",
          "-w",
          "-x",
          "-o",
          "-q",
          "-u",
          "-L",
          "-H",
          "-F",
          "-P",
          "-z",
          "-a",
          "-U",
          "-0",
          "--files",
          "--hidden",
          "--no-ignore",
          "--json",
          "--vimgrep",
          "--count-matches",
          "--no-heading",
          "--fixed-strings",
          "--ignore-case",
          "--smart-case",
          "--line-number",
          "--files-with-matches",
          "--follow",
          "--multiline",
          "--trim"
        ]
      }
    }
  },
  ag: {},
  ack: {},
  pdfgrep: {},
  pdfinfo: {},
  "ast-grep": {
    effects: [
      {
        when: {
          options: [
            "U",
            "update-all",
            "i",
            "interactive"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "new"
          ]
        },
        kind: "write",
        mode: "truncate"
      }
    ]
  },
  pdftotext: {
    calls: [
      {
        positionals: [
          "*.pdf",
          "-"
        ]
      }
    ]
  },
  find: {
    arity: {
      "*": {
        booleans: [
          "-delete"
        ]
      }
    },
    effects: [
      {
        when: {
          options: [
            "exec",
            "execdir",
            "ok",
            "okdir"
          ]
        },
        kind: "run"
      },
      {
        when: {
          options: [
            "fprint",
            "fprint0",
            "fprintf",
            "fls"
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "fprint",
            "fprint0",
            "fprintf",
            "fls"
          ]
        }
      },
      {
        when: {
          options: [
            "delete"
          ]
        },
        kind: "write",
        mode: "delete"
      }
    ]
  },
  fd: {
    effects: [
      {
        when: {
          options: [
            "x",
            "X",
            "exec",
            "exec-batch"
          ]
        },
        kind: "run"
      }
    ]
  },
  diff: {
    arity: {
      "*": {
        takers: [
          "-U",
          "-C",
          "-x",
          "-X",
          "-I",
          "--unified",
          "--context",
          "--exclude",
          "--exclude-from",
          "--ignore-matching-lines",
          "--label"
        ],
        booleans: [
          "-u",
          "-r",
          "-q",
          "-i",
          "-w",
          "-b",
          "-B",
          "-N",
          "-a",
          "-s",
          "-y",
          "--brief",
          "--recursive",
          "--new-file",
          "--text"
        ]
      }
    },
    effects: [
      {
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  cmp: {},
  comm: {},
  git: {
    arity: {
      "": {
        takers: [
          "-C",
          "-c",
          "--git-dir",
          "--work-tree",
          "--namespace",
          "--super-prefix",
          "--attr-source"
        ],
        booleans: [
          "--no-pager"
        ]
      },
      config: {
        booleans: [
          "--global"
        ]
      }
    },
    calls: [
      {
        positionals: [
          "diff"
        ]
      },
      {
        positionals: [
          "log"
        ]
      },
      {
        positionals: [
          "show"
        ]
      },
      {
        positionals: [
          "status"
        ]
      },
      {
        positionals: [
          "blame"
        ]
      },
      {
        positionals: [
          "rev-parse"
        ]
      },
      {
        positionals: [
          "branch"
        ]
      },
      {
        positionals: [
          "remote"
        ]
      },
      {
        positionals: [
          "tag"
        ]
      },
      {
        positionals: [
          "ls-files"
        ]
      },
      {
        positionals: [
          "ls-tree"
        ]
      },
      {
        positionals: [
          "check-ignore"
        ]
      },
      {
        positionals: [
          "cat-file"
        ]
      },
      {
        positionals: [
          "grep"
        ]
      },
      {
        positionals: [
          "config"
        ],
        options: [
          "get"
        ]
      },
      {
        positionals: [
          "config"
        ],
        options: [
          "list"
        ]
      },
      {
        positionals: [
          "config",
          "get"
        ]
      },
      {
        positionals: [
          "config",
          "list"
        ]
      },
      {
        positionals: [
          "stash",
          "list"
        ]
      },
      {
        positionals: [
          "worktree",
          "list"
        ]
      },
      {
        positionals: [
          "for-each-ref"
        ]
      },
      {
        positionals: [
          "show-ref"
        ]
      },
      {
        positionals: [
          "rev-list"
        ]
      },
      {
        positionals: [
          "merge-base"
        ]
      },
      {
        positionals: [
          "describe"
        ]
      },
      {
        positionals: [
          "name-rev"
        ]
      },
      {
        positionals: [
          "shortlog"
        ]
      },
      {
        positionals: [
          "ls-remote"
        ]
      },
      {
        positionals: [
          "count-objects"
        ]
      },
      {
        positionals: [
          "diff-tree"
        ]
      },
      {
        positionals: [
          "diff-index"
        ]
      },
      {
        positionals: [
          "diff-files"
        ]
      },
      {
        positionals: [
          "check-attr"
        ]
      },
      {
        positionals: [
          "var"
        ]
      },
      {
        positionals: [
          "cherry"
        ]
      },
      {
        positionals: [
          "range-diff"
        ]
      },
      {
        positionals: [
          "stash",
          "show"
        ]
      },
      {
        positionals: [
          "reflog"
        ]
      },
      {
        positionals: [
          "branch"
        ],
        options: [
          "d",
          "D",
          "m",
          "M",
          "c",
          "C",
          "f",
          "u",
          "delete",
          "move",
          "copy",
          "force",
          "set-upstream-to",
          "unset-upstream",
          "edit-description"
        ]
      },
      {
        positionals: [
          "branch",
          "*"
        ]
      },
      {
        positionals: [
          "tag",
          "*"
        ]
      },
      {
        positionals: [
          "remote",
          "add"
        ]
      },
      {
        positionals: [
          "remote",
          "remove"
        ]
      },
      {
        positionals: [
          "remote",
          "rm"
        ]
      },
      {
        positionals: [
          "remote",
          "rename"
        ]
      },
      {
        positionals: [
          "remote",
          "set-url"
        ]
      },
      {
        positionals: [
          "remote",
          "set-head"
        ]
      },
      {
        positionals: [
          "remote",
          "set-branches"
        ]
      },
      {
        positionals: [
          "remote",
          "prune"
        ]
      },
      {
        positionals: [
          "remote",
          "update"
        ]
      },
      {
        positionals: [
          "config",
          "set"
        ]
      },
      {
        positionals: [
          "config",
          "unset"
        ]
      },
      {
        positionals: [
          "config",
          "edit"
        ]
      },
      {
        positionals: [
          "config",
          "remove-section"
        ]
      },
      {
        positionals: [
          "config",
          "rename-section"
        ]
      },
      {
        positionals: [
          "config"
        ],
        options: [
          "unset",
          "unset-all",
          "add",
          "replace-all",
          "remove-section",
          "rename-section",
          "edit",
          "e"
        ]
      },
      {
        positionals: [
          "stash",
          "drop"
        ]
      },
      {
        positionals: [
          "stash",
          "clear"
        ]
      },
      {
        positionals: [
          "checkout"
        ]
      },
      {
        positionals: [
          "reset"
        ]
      },
      {
        positionals: [
          "push"
        ]
      },
      {
        leading_options: [
          "c",
          "config-env"
        ]
      },
      {
        positionals: [
          "reflog",
          "expire"
        ]
      },
      {
        positionals: [
          "reflog",
          "delete"
        ]
      },
      {
        positionals: [
          "reflog",
          "drop"
        ]
      },
      {
        positionals: [
          "reflog",
          "write"
        ]
      },
      {
        positionals: [
          "grep"
        ],
        options: [
          "O",
          "open-files-in-pager"
        ]
      },
      {
        positionals: [
          "ls-remote"
        ],
        options: [
          "exec",
          "upload-pack"
        ]
      }
    ],
    effects: [
      {
        when: {
          positionals: [
            "branch"
          ],
          options: [
            "d",
            "D",
            "m",
            "M",
            "c",
            "C",
            "f",
            "u",
            "delete",
            "move",
            "copy",
            "force",
            "set-upstream-to",
            "unset-upstream",
            "edit-description"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "branch",
            "*"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "tag",
            "*"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "remote",
            "add"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "remote",
            "remove"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "remote",
            "rm"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "remote",
            "rename"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "remote",
            "set-url"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "remote",
            "set-head"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "remote",
            "set-branches"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "remote",
            "prune"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "remote",
            "update"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "config",
            "set"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "config",
            "unset"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "config",
            "edit"
          ]
        },
        kind: "run"
      },
      {
        when: {
          positionals: [
            "config",
            "remove-section"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "config",
            "rename-section"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "config"
          ],
          options: [
            "unset",
            "unset-all",
            "add",
            "replace-all",
            "remove-section",
            "rename-section",
            "edit",
            "e"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "stash",
            "drop"
          ]
        },
        kind: "write",
        mode: "delete"
      },
      {
        when: {
          positionals: [
            "stash",
            "clear"
          ]
        },
        kind: "write",
        mode: "delete"
      },
      {
        when: {
          positionals: [
            "checkout"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "reset"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "push"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          leading_options: [
            "c",
            "config-env"
          ]
        },
        kind: "run"
      },
      {
        when: {
          positionals: [
            "reflog",
            "expire"
          ]
        },
        kind: "write",
        mode: "delete"
      },
      {
        when: {
          positionals: [
            "reflog",
            "delete"
          ]
        },
        kind: "write",
        mode: "delete"
      },
      {
        when: {
          positionals: [
            "reflog",
            "drop"
          ]
        },
        kind: "write",
        mode: "delete"
      },
      {
        when: {
          positionals: [
            "reflog",
            "write"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "grep"
          ],
          options: [
            "O",
            "open-files-in-pager"
          ]
        },
        kind: "run"
      },
      {
        when: {
          positionals: [
            "ls-remote"
          ],
          options: [
            "exec",
            "upload-pack"
          ]
        },
        kind: "run"
      },
      {
        when: {
          unless: [
            {
              positionals: [
                "cat-file"
              ]
            },
            {
              positionals: [
                "rev-parse"
              ]
            },
            {
              positionals: [
                "status"
              ]
            },
            {
              positionals: [
                "branch"
              ]
            },
            {
              positionals: [
                "remote"
              ]
            },
            {
              positionals: [
                "tag"
              ]
            },
            {
              positionals: [
                "ls-files"
              ]
            },
            {
              positionals: [
                "ls-tree"
              ]
            },
            {
              positionals: [
                "check-ignore"
              ]
            },
            {
              positionals: [
                "grep"
              ]
            },
            {
              positionals: [
                "config"
              ]
            },
            {
              positionals: [
                "worktree"
              ]
            },
            {
              positionals: [
                "for-each-ref"
              ]
            },
            {
              positionals: [
                "show-ref"
              ]
            },
            {
              positionals: [
                "merge-base"
              ]
            },
            {
              positionals: [
                "describe"
              ]
            },
            {
              positionals: [
                "name-rev"
              ]
            },
            {
              positionals: [
                "ls-remote"
              ]
            },
            {
              positionals: [
                "count-objects"
              ]
            },
            {
              positionals: [
                "check-attr"
              ]
            },
            {
              positionals: [
                "var"
              ]
            },
            {
              positionals: [
                "cherry"
              ]
            }
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "output"
          ]
        },
        not_files: [
          "/dev/null",
          "/dev/stdout",
          "/dev/stderr"
        ]
      }
    ]
  },
  sort: {
    calls: [
      {
        unless: [
          {
            options: [
              "compress-program"
            ]
          }
        ]
      }
    ],
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output"
          ]
        }
      },
      {
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ],
    arity: {
      "*": {
        takers: [
          "-k",
          "-t",
          "-o",
          "-S",
          "-T",
          "--key",
          "--field-separator",
          "--output",
          "--buffer-size",
          "--temporary-directory",
          "--parallel"
        ],
        booleans: [
          "-n",
          "-r",
          "-u",
          "-f",
          "-b",
          "-d",
          "-g",
          "-h",
          "-M",
          "-R",
          "-s",
          "-V",
          "-c",
          "-C",
          "-m",
          "-z"
        ]
      }
    }
  },
  shuf: {
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output"
          ]
        }
      }
    ]
  },
  uniq: {
    arity: {
      "*": {
        takers: [
          "-f",
          "-s",
          "-w",
          "--skip-fields",
          "--skip-chars",
          "--check-chars"
        ],
        booleans: [
          "-c",
          "-d",
          "-D",
          "-u",
          "-i",
          "-z",
          "--count",
          "--repeated",
          "--unique",
          "--ignore-case",
          "--zero-terminated"
        ]
      }
    },
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          positionals: "2"
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  cut: {},
  tr: {},
  jq: {
    arity: {
      "*": {
        takers: [
          "--indent",
          "-L"
        ],
        booleans: [
          "-n",
          "-r",
          "-j",
          "-a",
          "-s",
          "-c",
          "-e",
          "-S",
          "-C",
          "-M",
          "-R",
          "--raw-output",
          "--raw-output0",
          "--compact-output",
          "--slurp",
          "--null-input",
          "--sort-keys",
          "--exit-status",
          "--join-output",
          "--ascii-output",
          "--seq",
          "--stream",
          "--stream-errors",
          "--raw-input",
          "--tab"
        ]
      }
    },
    effects: [
      {
        when: {
          unless: [
            {
              options: [
                "f",
                "from-file",
                "args",
                "jsonargs",
                "arg",
                "argjson",
                "rawfile",
                "slurpfile"
              ]
            }
          ]
        },
        kind: "read",
        targets: {
          positionals: "2.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  yq: {
    effects: [
      {
        when: {
          options: [
            "i",
            "inplace",
            "in-place"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  xq: {
    effects: [
      {
        when: {
          options: [
            "i",
            "inplace",
            "in-place"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  sqlite3: {
    arity: {
      "*": {
        booleans: [
          "--safe",
          "--readonly"
        ]
      }
    },
    calls: [
      {
        options: [
          "readonly"
        ],
        leading_options: [
          "safe"
        ]
      }
    ]
  },
  xmllint: {
    effects: [
      {
        when: {
          options: [
            "shell"
          ]
        },
        kind: "run"
      },
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output"
          ]
        }
      }
    ]
  },
  xxd: {
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          positionals: "2"
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  hexdump: {},
  od: {},
  strings: {},
  base64: {
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output"
          ]
        }
      }
    ]
  },
  base32: {},
  basenc: {},
  md5: {},
  md5sum: {
    arity: {
      "*": {
        takers: [
          "-a",
          "--algorithm"
        ],
        booleans: [
          "-b",
          "-t",
          "-c",
          "--check",
          "--binary",
          "--text"
        ]
      }
    },
    effects: [
      {
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  shasum: {
    arity: {
      "*": {
        takers: [
          "-a",
          "--algorithm"
        ],
        booleans: [
          "-b",
          "-t",
          "-c",
          "--check",
          "--binary",
          "--text"
        ]
      }
    },
    effects: [
      {
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  sha256sum: {
    arity: {
      "*": {
        takers: [
          "-a",
          "--algorithm"
        ],
        booleans: [
          "-b",
          "-t",
          "-c",
          "--check",
          "--binary",
          "--text"
        ]
      }
    },
    effects: [
      {
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  cksum: {},
  uuidgen: {},
  man: {
    effects: [
      {
        when: {
          options: [
            "P",
            "pager",
            "H",
            "html"
          ]
        },
        kind: "run"
      }
    ]
  },
  info: {
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output",
            "dribble"
          ]
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  apropos: {},
  whatis: {},
  tldr: {},
  uname: {},
  hostname: {
    effects: [
      {
        when: {
          positionals: [
            "*"
          ]
        },
        kind: "sys"
      },
      {
        when: {
          options: [
            "F",
            "file"
          ]
        },
        kind: "sys"
      }
    ]
  },
  date: {
    effects: [
      {
        when: {
          options: [
            "s",
            "set"
          ]
        },
        kind: "sys"
      }
    ]
  },
  cal: {},
  uptime: {},
  id: {},
  whoami: {},
  groups: {},
  who: {},
  w: {},
  nproc: {},
  sw_vers: {},
  lsblk: {},
  lscpu: {},
  lspci: {},
  timedatectl: {
    calls: [
      {
        unless: [
          {
            positionals: [
              "*"
            ]
          }
        ]
      },
      {
        positionals: [
          "status"
        ]
      },
      {
        positionals: [
          "show"
        ]
      },
      {
        positionals: [
          "list-timezones"
        ]
      },
      {
        positionals: [
          "timesync-status"
        ]
      },
      {
        positionals: [
          "show-timesync"
        ]
      }
    ]
  },
  localectl: {
    calls: [
      {
        unless: [
          {
            positionals: [
              "*"
            ]
          }
        ]
      },
      {
        positionals: [
          "status"
        ]
      },
      {
        positionals: [
          "list-*"
        ]
      }
    ]
  },
  loginctl: {
    calls: [
      {
        unless: [
          {
            positionals: [
              "*"
            ]
          }
        ]
      },
      {
        positionals: [
          "list-*"
        ]
      },
      {
        positionals: [
          "show-*"
        ]
      },
      {
        positionals: [
          "*-status"
        ]
      }
    ]
  },
  free: {},
  dmesg: {
    effects: [
      {
        when: {
          options: [
            "c",
            "read-clear",
            "C",
            "clear",
            "n",
            "console-level",
            "D",
            "console-off",
            "E",
            "console-on"
          ]
        },
        kind: "sys"
      }
    ]
  },
  vulkaninfo: {},
  ps: {},
  pgrep: {},
  pidof: {},
  pstree: {},
  lsof: {},
  dig: {},
  host: {},
  nslookup: {},
  ping: {},
  traceroute: {},
  ss: {},
  netstat: {},
  mount: {
    effects: [
      {
        when: {
          positionals: [
            "*"
          ]
        },
        kind: "sys"
      },
      {
        when: {
          options: [
            "a",
            "all"
          ]
        },
        kind: "sys"
      }
    ]
  },
  printenv: {},
  env: {
    calls: [
      {
        unless: [
          {
            positionals: [
              "*"
            ]
          },
          {
            options: [
              "S",
              "split-string"
            ]
          }
        ]
      }
    ]
  },
  defaults: {
    calls: [
      {
        positionals: [
          "read"
        ]
      }
    ]
  },
  xattr: {
    effects: [
      {
        when: {
          options: [
            "w",
            "d",
            "c"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  log: {
    calls: [
      {
        positionals: [
          "show"
        ]
      }
    ]
  },
  launchctl: {
    calls: [
      {
        positionals: [
          "list"
        ]
      }
    ]
  },
  sed: {
    arity: {
      "*": {
        takers: [
          "-e",
          "-f",
          "--expression",
          "--file",
          "--line-length",
          "-I"
        ],
        booleans: [
          "-n",
          "-E",
          "-r",
          "-s",
          "-u",
          "-z",
          "--in-place",
          "--quiet",
          "--silent",
          "--regexp-extended",
          "--separate",
          "--unbuffered",
          "--null-data",
          "--posix",
          "--debug",
          "--sandbox",
          "--follow-symlinks"
        ],
        takers_if: {
          "-i": [
            "",
            ".*"
          ]
        }
      }
    },
    calls: [
      {
        unless: [
          {
            options: [
              "i",
              "I",
              "in-place"
            ]
          },
          {
            options: [
              "e",
              "expression",
              "f",
              "file"
            ]
          },
          {
            positionals: [
              "*e*"
            ]
          },
          {
            positionals: [
              "*w*"
            ]
          },
          {
            positionals: [
              "*W*"
            ]
          }
        ]
      },
      {
        options: [
          "sandbox"
        ],
        unless: [
          {
            options: [
              "i",
              "I",
              "in-place"
            ]
          }
        ]
      }
    ],
    effects: [
      {
        when: {
          options: [
            "i",
            "I",
            "in-place"
          ],
          unless: [
            {
              options: [
                "e",
                "f",
                "expression",
                "file"
              ]
            }
          ]
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "2.."
        },
        inPlace: true
      },
      {
        when: {
          options: [
            "i",
            "I",
            "in-place"
          ],
          option_values: {
            options: [
              "e",
              "f",
              "expression",
              "file"
            ],
            values: [
              "*"
            ]
          }
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "1.."
        },
        inPlace: true
      },
      {
        when: {
          unless: [
            {
              options: [
                "i",
                "I",
                "in-place"
              ]
            },
            {
              options: [
                "e",
                "f",
                "expression",
                "file"
              ]
            }
          ]
        },
        kind: "read",
        targets: {
          positionals: "2.."
        },
        not_files: [
          "-"
        ]
      },
      {
        when: {
          options: [
            "e",
            "f",
            "expression",
            "file"
          ],
          unless: [
            {
              options: [
                "i",
                "I",
                "in-place"
              ]
            }
          ]
        },
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-"
        ]
      }
    ]
  },
  awk: {
    arity: {
      "": {
        takers: [
          "-v",
          "--assign",
          "-F",
          "--field-separator",
          "-i",
          "--include",
          "-l",
          "--load",
          "-f",
          "--file",
          "-e",
          "--source"
        ]
      }
    },
    calls: [
      {
        unless: [
          {
            positionals: [
              "*|*"
            ]
          },
          {
            positionals: [
              "*system*"
            ]
          }
        ]
      },
      {
        options: [
          "e",
          "source",
          "f",
          "file",
          "i",
          "include",
          "l",
          "load",
          "E",
          "exec",
          "d",
          "dump-variables",
          "p",
          "profile",
          "o",
          "pretty-print"
        ]
      }
    ],
    effects: [
      {
        when: {
          options: [
            "e",
            "source",
            "f",
            "file",
            "i",
            "include",
            "l",
            "load",
            "E",
            "exec"
          ]
        },
        kind: "run"
      },
      {
        when: {
          options: [
            "d",
            "dump-variables",
            "p",
            "profile",
            "o",
            "pretty-print"
          ]
        },
        kind: "write",
        mode: "truncate"
      },
      {
        when: {
          option_values: {
            options: [
              "i",
              "include"
            ],
            values: [
              "inplace",
              "inplace.awk"
            ]
          },
          unless: [
            {
              options: [
                "f",
                "file",
                "e",
                "source"
              ]
            }
          ]
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "2.."
        },
        inPlace: true
      },
      {
        when: {
          options: [
            "f",
            "file",
            "e",
            "source"
          ],
          option_values: {
            options: [
              "i",
              "include"
            ],
            values: [
              "inplace",
              "inplace.awk"
            ]
          }
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "1.."
        },
        inPlace: true
      },
      {
        when: {
          unless: [
            {
              options: [
                "f",
                "file",
                "e",
                "source"
              ]
            }
          ]
        },
        kind: "read",
        targets: {
          positionals: "2.."
        },
        not_files: [
          "-",
          "*=*"
        ]
      },
      {
        when: {
          options: [
            "f",
            "file",
            "e",
            "source"
          ]
        },
        kind: "read",
        targets: {
          positionals: "1.."
        },
        not_files: [
          "-",
          "*=*"
        ]
      }
    ]
  },
  bc: {},
  getent: {},
  h5dump: {
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output",
            "O",
            "ddl"
          ]
        }
      }
    ]
  },
  h5ls: {},
  ncdump: {},
  journalctl: {
    effects: [
      {
        when: {
          options: [
            "vacuum-size",
            "vacuum-time",
            "vacuum-files",
            "rotate",
            "flush",
            "sync",
            "relinquish-var",
            "smart-relinquish-var",
            "setup-keys",
            "update-catalog"
          ]
        },
        kind: "sys"
      },
      {
        kind: "write",
        mode: "modify",
        targets: {
          options: [
            "cursor-file"
          ]
        }
      }
    ]
  },
  systemctl: {
    calls: [
      {
        positionals: [
          "is-active"
        ]
      },
      {
        positionals: [
          "is-enabled"
        ]
      },
      {
        positionals: [
          "list-*"
        ]
      },
      {
        positionals: [
          "status"
        ]
      }
    ]
  },
  sysctl: {
    effects: [
      {
        when: {
          options: [
            "w",
            "write",
            "p",
            "load",
            "system",
            "f"
          ]
        },
        kind: "sys"
      },
      {
        when: {
          any_positionals: [
            "*=*"
          ]
        },
        kind: "sys"
      }
    ]
  },
  "xdg-mime": {
    calls: [
      {
        positionals: [
          "query"
        ]
      }
    ]
  },
  luac: {
    arity: {
      "*": {
        booleans: [
          "-p",
          "-l"
        ]
      }
    },
    calls: [
      {
        leading_options: [
          "p"
        ],
        options: [
          "l"
        ]
      },
      {
        options: [
          "o"
        ]
      }
    ],
    effects: [
      {
        when: {
          options: [
            "o"
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o"
          ]
        }
      }
    ]
  },
  luajit: {
    arity: {
      "*": {
        booleans: [
          "-b"
        ]
      }
    },
    calls: [
      {
        leading_options: [
          "h"
        ]
      },
      {
        leading_options: [
          "b"
        ],
        options: [
          "l"
        ]
      },
      {
        leading_options: [
          "b"
        ],
        positionals: [
          "*",
          "*"
        ]
      }
    ],
    effects: [
      {
        when: {
          leading_options: [
            "b"
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          positionals: "2"
        }
      }
    ]
  },
  typst: {
    effects: [
      {
        when: {
          positionals: [
            "compile"
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          positionals: "2"
        },
        not_files: [
          "-"
        ]
      },
      {
        when: {
          positionals: [
            "c"
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          positionals: "2"
        },
        not_files: [
          "-"
        ]
      },
      {
        when: {
          positionals: [
            "watch"
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          positionals: "2"
        },
        not_files: [
          "-"
        ]
      },
      {
        when: {
          positionals: [
            "w"
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          positionals: "2"
        },
        not_files: [
          "-"
        ]
      },
      {
        when: {
          positionals: [
            "compile",
            "*"
          ],
          unless: [
            {
              positionals: [
                "compile",
                "*",
                "*"
              ]
            }
          ]
        },
        kind: "write",
        mode: "truncate"
      },
      {
        when: {
          positionals: [
            "c",
            "*"
          ],
          unless: [
            {
              positionals: [
                "c",
                "*",
                "*"
              ]
            }
          ]
        },
        kind: "write",
        mode: "truncate"
      },
      {
        when: {
          positionals: [
            "watch",
            "*"
          ],
          unless: [
            {
              positionals: [
                "watch",
                "*",
                "*"
              ]
            }
          ]
        },
        kind: "write",
        mode: "truncate"
      },
      {
        when: {
          positionals: [
            "w",
            "*"
          ],
          unless: [
            {
              positionals: [
                "w",
                "*",
                "*"
              ]
            }
          ]
        },
        kind: "write",
        mode: "truncate"
      },
      {
        when: {
          positionals: [
            "init"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  tlmgr: {
    calls: [
      {
        positionals: [
          "info"
        ]
      },
      {
        positionals: [
          "install"
        ]
      },
      {
        positionals: [
          "update"
        ]
      }
    ],
    effects: [
      {
        when: {
          positionals: [
            "install"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "update"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  kpsewhich: {},
  javap: {},
  pkgconf: {
    effects: [
      {
        kind: "write",
        mode: "append",
        targets: {
          options: [
            "log-file"
          ]
        }
      }
    ]
  },
  "pkg-config": {
    effects: [
      {
        kind: "write",
        mode: "append",
        targets: {
          options: [
            "log-file"
          ]
        }
      }
    ]
  },
  brew: {
    calls: [
      {
        leading_options: [
          "prefix",
          "cellar",
          "cache",
          "repository",
          "repo",
          "caskroom",
          "taps",
          "env",
          "config",
          "version",
          "S"
        ]
      },
      {
        positionals: [
          "info"
        ]
      },
      {
        positionals: [
          "abv"
        ]
      },
      {
        positionals: [
          "desc"
        ]
      },
      {
        positionals: [
          "deps"
        ]
      },
      {
        positionals: [
          "uses"
        ]
      },
      {
        positionals: [
          "leaves"
        ]
      },
      {
        positionals: [
          "list"
        ]
      },
      {
        positionals: [
          "ls"
        ]
      },
      {
        positionals: [
          "search"
        ]
      },
      {
        positionals: [
          "options"
        ]
      },
      {
        positionals: [
          "missing"
        ]
      },
      {
        positionals: [
          "vulns"
        ]
      },
      {
        positionals: [
          "tap-info"
        ]
      },
      {
        positionals: [
          "which-formula"
        ]
      },
      {
        positionals: [
          "commands"
        ]
      },
      {
        positionals: [
          "command"
        ]
      },
      {
        positionals: [
          "config"
        ]
      },
      {
        positionals: [
          "doctor"
        ]
      },
      {
        positionals: [
          "dr"
        ]
      },
      {
        positionals: [
          "environment"
        ]
      },
      {
        positionals: [
          "shellenv"
        ]
      },
      {
        positionals: [
          "formulae"
        ]
      },
      {
        positionals: [
          "casks"
        ]
      },
      {
        positionals: [
          "log"
        ]
      },
      {
        positionals: [
          "services",
          "list"
        ]
      },
      {
        positionals: [
          "services",
          "info"
        ]
      },
      {
        positionals: [
          "analytics",
          "state"
        ]
      },
      {
        positionals: [
          "completions",
          "state"
        ]
      },
      {
        positionals: [
          "developer",
          "state"
        ]
      },
      {
        positionals: [
          "cleanup"
        ],
        options: [
          "n",
          "dry-run"
        ]
      },
      {
        positionals: [
          "autoremove"
        ],
        options: [
          "n",
          "dry-run"
        ]
      },
      {
        positionals: [
          "outdated"
        ]
      },
      {
        positionals: [
          "update"
        ]
      },
      {
        positionals: [
          "up"
        ]
      },
      {
        positionals: [
          "fetch"
        ]
      }
    ],
    effects: [
      {
        when: {
          positionals: [
            "outdated"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "update"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "up"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "fetch"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  cargo: {
    calls: [
      {
        positionals: [
          "locate-project"
        ]
      },
      {
        positionals: [
          "metadata"
        ]
      },
      {
        positionals: [
          "pkgid"
        ]
      },
      {
        positionals: [
          "report"
        ]
      },
      {
        positionals: [
          "search"
        ]
      },
      {
        positionals: [
          "tree"
        ]
      },
      {
        positionals: [
          "verify-project"
        ]
      },
      {
        positionals: [
          "fetch"
        ]
      },
      {
        positionals: [
          "fmt"
        ]
      },
      {
        positionals: [
          "generate-lockfile"
        ]
      },
      {
        positionals: [
          "update"
        ]
      },
      {
        options: [
          "config",
          "Z"
        ]
      }
    ],
    effects: [
      {
        when: {
          options: [
            "config",
            "Z"
          ]
        },
        kind: "run"
      },
      {
        when: {
          positionals: [
            "fetch"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "fmt"
          ]
        },
        kind: "write",
        mode: "format"
      },
      {
        when: {
          positionals: [
            "generate-lockfile"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "update"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ],
    runs: [
      {
        path: "rust-toolchain",
        format: "toml",
        up: true,
        keys: [
          "toolchain.path"
        ]
      },
      {
        path: "rust-toolchain.toml",
        format: "toml",
        up: true,
        keys: [
          "toolchain.path"
        ]
      },
      {
        path: ".cargo/config",
        format: "toml",
        up: true,
        except_keys: [
          "build.jobs",
          "build.target",
          "build.target-dir",
          "term.*",
          "net.offline",
          "net.retry"
        ]
      },
      {
        path: ".cargo/config.toml",
        format: "toml",
        up: true,
        except_keys: [
          "build.jobs",
          "build.target",
          "build.target-dir",
          "term.*",
          "net.offline",
          "net.retry"
        ]
      }
    ]
  },
  conda: {
    calls: [
      {
        positionals: [
          "info"
        ]
      },
      {
        positionals: [
          "list"
        ]
      },
      {
        positionals: [
          "search"
        ]
      },
      {
        positionals: [
          "env",
          "list"
        ]
      },
      {
        positionals: [
          "env",
          "export"
        ],
        unless: [
          {
            options: [
              "f",
              "file"
            ]
          }
        ]
      }
    ]
  },
  flatpak: {
    calls: [
      {
        positionals: [
          "info"
        ]
      },
      {
        positionals: [
          "list"
        ]
      }
    ]
  },
  npm: {
    calls: [
      {
        positionals: [
          "root"
        ]
      },
      {
        positionals: [
          "info"
        ]
      },
      {
        positionals: [
          "list"
        ]
      },
      {
        positionals: [
          "ls"
        ]
      },
      {
        positionals: [
          "view"
        ]
      }
    ]
  },
  opencode: {
    arity: {
      models: {
        booleans: [
          "--verbose",
          "--pure",
          "--print-logs"
        ],
        takers: [
          "--log-level"
        ]
      }
    },
    calls: [
      {
        positionals: [
          "models"
        ]
      },
      {
        positionals: [
          "models"
        ],
        options: [
          "refresh"
        ]
      }
    ],
    effects: [
      {
        when: {
          positionals: [
            "models"
          ],
          options: [
            "refresh"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  pacman: {
    arity: {
      "": {
        booleans: [
          "-S"
        ]
      }
    },
    calls: [
      {
        options: [
          "Q"
        ]
      },
      {
        leading_options: [
          "S"
        ],
        options: [
          "i",
          "s"
        ]
      },
      {
        options: [
          "R",
          "U",
          "D",
          "F",
          "T",
          "y",
          "w"
        ]
      }
    ],
    effects: [
      {
        when: {
          options: [
            "R",
            "U",
            "D",
            "F",
            "T",
            "y",
            "w"
          ]
        },
        kind: "sys"
      }
    ]
  },
  pip: {
    calls: [
      {
        positionals: [
          "list"
        ]
      },
      {
        positionals: [
          "show"
        ]
      }
    ]
  },
  pip3: {
    calls: [
      {
        positionals: [
          "list"
        ]
      },
      {
        positionals: [
          "show"
        ]
      }
    ]
  },
  pnpm: {
    calls: [
      {
        positionals: [
          "info"
        ]
      }
    ]
  },
  uv: {
    calls: [
      {
        positionals: [
          "pip",
          "list"
        ]
      },
      {
        positionals: [
          "pip",
          "search"
        ]
      },
      {
        positionals: [
          "pip",
          "show"
        ]
      }
    ]
  },
  luarocks: {
    calls: [
      {
        positionals: [
          "search"
        ]
      }
    ]
  },
  basedpyright: {
    effects: [
      {
        when: {
          options: [
            "createstub",
            "writebaseline"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          options: [
            "gitlabcodequality"
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "gitlabcodequality"
          ]
        }
      }
    ]
  },
  pyright: {
    effects: [
      {
        when: {
          options: [
            "createstub"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  mypy: {
    effects: [
      {
        when: {
          options: [
            "install-types"
          ]
        },
        kind: "sys"
      },
      {
        when: {
          options: [
            "python-executable",
            "config-file"
          ]
        },
        kind: "run"
      },
      {
        kind: "write",
        mode: "modify"
      }
    ],
    runs: [
      {
        path: "mypy.ini",
        format: "ini",
        up: true,
        keys: [
          "mypy.plugins",
          "mypy.python_executable",
          "mypy.install_types"
        ]
      },
      {
        path: ".mypy.ini",
        format: "ini",
        up: true,
        keys: [
          "mypy.plugins",
          "mypy.python_executable",
          "mypy.install_types"
        ]
      },
      {
        path: "setup.cfg",
        format: "ini",
        up: true,
        keys: [
          "mypy.plugins",
          "mypy.python_executable",
          "mypy.install_types"
        ]
      },
      {
        path: "pyproject.toml",
        format: "toml",
        up: true,
        keys: [
          "tool.mypy.plugins",
          "tool.mypy.python_executable",
          "tool.mypy.install_types"
        ]
      }
    ]
  },
  shellcheck: {},
  luacheck: {},
  "lua-language-server": {
    runs: [
      {
        path: ".luarc.json",
        format: "json",
        anchor: "operand",
        keys: [
          "runtime.plugin",
          "Lua.runtime.plugin"
        ]
      },
      {
        path: ".luarc.jsonc",
        format: "json",
        anchor: "operand",
        keys: [
          "runtime.plugin",
          "Lua.runtime.plugin"
        ]
      }
    ]
  },
  "bash-language-server": {},
  "harper-ls": {},
  texlab: {},
  chktex: {
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output"
          ]
        }
      }
    ]
  },
  pylint: {
    effects: [
      {
        when: {
          options: [
            "init-hook",
            "load-plugins",
            "rcfile"
          ]
        },
        kind: "run"
      }
    ],
    runs: [
      {
        path: "pylintrc",
        up: true,
        format: "ini",
        keys: [
          "*.init-hook",
          "*.load-plugins"
        ]
      },
      {
        path: ".pylintrc",
        up: true,
        format: "ini",
        keys: [
          "*.init-hook",
          "*.load-plugins"
        ]
      },
      {
        path: "setup.cfg",
        up: true,
        format: "ini",
        keys: [
          "*.init-hook",
          "*.load-plugins"
        ]
      },
      {
        path: "tox.ini",
        up: true,
        format: "ini",
        keys: [
          "*.init-hook",
          "*.load-plugins"
        ]
      },
      {
        path: "pyproject.toml",
        up: true,
        format: "toml",
        keys: [
          "tool.pylint.*.init-hook",
          "tool.pylint.*.load-plugins"
        ]
      }
    ]
  },
  flake8: {
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "output-file"
          ]
        }
      }
    ],
    runs: [
      {
        path: ".flake8",
        up: true,
        format: "ini",
        keys: [
          "flake8:local-plugins"
        ]
      },
      {
        path: "setup.cfg",
        up: true,
        format: "ini",
        keys: [
          "flake8:local-plugins"
        ]
      },
      {
        path: "tox.ini",
        up: true,
        format: "ini",
        keys: [
          "flake8:local-plugins"
        ]
      }
    ]
  },
  bandit: {
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output"
          ]
        }
      }
    ]
  },
  yamllint: {},
  vale: {
    effects: [
      {
        when: {
          positionals: [
            "sync"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  hadolint: {},
  actionlint: {
    effects: [
      {
        when: {
          options: [
            "shellcheck",
            "pyflakes"
          ]
        },
        kind: "run"
      }
    ]
  },
  lintr: {
    runs: [
      {
        path: ".lintr",
        up: true
      }
    ]
  },
  markdownlint: {
    effects: [
      {
        when: {
          options: [
            "fix"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  typos: {
    effects: [
      {
        when: {
          options: [
            "w",
            "write-changes"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  codespell: {
    effects: [
      {
        when: {
          options: [
            "w",
            "write-changes"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  "clang-tidy": {
    effects: [
      {
        when: {
          options: [
            "fix",
            "fix-errors",
            "fix-notes"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  "golangci-lint": {
    effects: [
      {
        when: {
          options: [
            "fix"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  sqlfluff: {
    effects: [
      {
        when: {
          positionals: [
            "fix"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "format"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  shfmt: {
    effects: [
      {
        when: {
          options: [
            "w"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  "clang-format": {
    effects: [
      {
        when: {
          options: [
            "i"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  gofmt: {
    effects: [
      {
        when: {
          options: [
            "w"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  goimports: {
    effects: [
      {
        when: {
          options: [
            "w"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  latexindent: {
    effects: [
      {
        when: {
          options: [
            "w",
            "overwrite"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      },
      {
        when: {
          options: [
            "o",
            "output",
            "outputfile"
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output",
            "outputfile"
          ]
        }
      }
    ]
  },
  typstyle: {
    effects: [
      {
        when: {
          options: [
            "i",
            "inplace"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  prettier: {
    effects: [
      {
        when: {
          options: [
            "w",
            "write"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ],
    runs: [
      {
        path: "prettier.config.*",
        up: true
      },
      {
        path: ".prettierrc.{js,cjs,mjs,ts,cts,mts,yaml,yml,json5}",
        up: true
      },
      {
        path: ".prettierrc.toml",
        up: true,
        format: "toml",
        keys: [
          "plugins"
        ]
      },
      {
        path: ".prettierrc",
        up: true,
        format: "json",
        keys: [
          "plugins"
        ]
      },
      {
        path: ".prettierrc.json",
        up: true,
        format: "json",
        keys: [
          "plugins"
        ]
      },
      {
        path: "package.json",
        up: true,
        format: "json",
        keys: [
          "prettier"
        ]
      }
    ]
  },
  prettierd: {
    effects: [
      {
        when: {
          options: [
            "w",
            "write"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ],
    runs: [
      {
        path: "prettier.config.*",
        up: true
      },
      {
        path: ".prettierrc.{js,cjs,mjs,ts,cts,mts,yaml,yml,json5}",
        up: true
      },
      {
        path: ".prettierrc.toml",
        up: true,
        format: "toml",
        keys: [
          "plugins"
        ]
      },
      {
        path: ".prettierrc",
        up: true,
        format: "json",
        keys: [
          "plugins"
        ]
      },
      {
        path: ".prettierrc.json",
        up: true,
        format: "json",
        keys: [
          "plugins"
        ]
      },
      {
        path: "package.json",
        up: true,
        format: "json",
        keys: [
          "prettier"
        ]
      }
    ]
  },
  eslint: {
    effects: [
      {
        when: {
          options: [
            "fix"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ],
    runs: [
      {
        path: "eslint.config.*",
        up: true
      },
      {
        path: ".eslintrc",
        up: true
      },
      {
        path: ".eslintrc.*",
        up: true
      },
      {
        path: "package.json",
        up: true,
        format: "json",
        keys: [
          "eslintConfig"
        ]
      }
    ]
  },
  eslint_d: {
    effects: [
      {
        when: {
          options: [
            "fix"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ],
    runs: [
      {
        path: "eslint.config.*",
        up: true
      },
      {
        path: ".eslintrc",
        up: true
      },
      {
        path: ".eslintrc.*",
        up: true
      },
      {
        path: "package.json",
        up: true,
        format: "json",
        keys: [
          "eslintConfig"
        ]
      }
    ]
  },
  biome: {
    effects: [
      {
        when: {
          options: [
            "write",
            "fix",
            "apply",
            "apply-unsafe"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  rustfmt: {
    effects: [
      {
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ],
    runs: [
      {
        path: "rust-toolchain",
        format: "toml",
        up: true,
        keys: [
          "toolchain.path"
        ]
      },
      {
        path: "rust-toolchain.toml",
        format: "toml",
        up: true,
        keys: [
          "toolchain.path"
        ]
      }
    ]
  },
  black: {
    effects: [
      {
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  isort: {
    effects: [
      {
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  yamlfmt: {
    effects: [
      {
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  mdformat: {
    effects: [
      {
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  typstfmt: {
    effects: [
      {
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  styler: {
    effects: [
      {
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  tsc: {
    effects: [
      {
        kind: "write",
        mode: "truncate"
      }
    ]
  },
  taplo: {
    calls: [
      {
        positionals: [
          "lint"
        ]
      },
      {
        positionals: [
          "get"
        ]
      },
      {
        positionals: [
          "format"
        ]
      },
      {
        positionals: [
          "fmt"
        ]
      }
    ],
    effects: [
      {
        when: {
          positionals: [
            "format"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      },
      {
        when: {
          positionals: [
            "fmt"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  tinymist: {
    calls: [
      {
        positionals: [
          "lsp"
        ]
      }
    ]
  },
  docker: {
    calls: [
      {
        positionals: [
          "images"
        ]
      }
    ]
  },
  go: {
    calls: [
      {
        positionals: [
          "vet"
        ]
      }
    ]
  },
  air: {
    calls: [
      {
        positionals: [
          "check"
        ]
      },
      {
        positionals: [
          "format"
        ]
      }
    ],
    effects: [
      {
        when: {
          positionals: [
            "format"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  gh: {
    arity: {
      "*": {
        takers: [
          "-R",
          "--repo",
          "--hostname"
        ]
      },
      api: {
        takers: [
          "-X",
          "--method",
          "-f",
          "--raw-field",
          "-F",
          "--field",
          "-H",
          "--header",
          "-q",
          "--jq",
          "-t",
          "--template",
          "--input",
          "-p",
          "--preview",
          "--cache"
        ],
        booleans: [
          "-i",
          "--include",
          "--paginate",
          "--slurp",
          "--silent",
          "--verbose",
          "--allow-escape-sequences"
        ]
      }
    },
    calls: [
      {
        positionals: [
          "alias",
          "list"
        ]
      },
      {
        positionals: [
          "api"
        ]
      },
      {
        positionals: [
          "auth",
          "status"
        ]
      },
      {
        positionals: [
          "cache",
          "list"
        ]
      },
      {
        positionals: [
          "config",
          "get"
        ]
      },
      {
        positionals: [
          "config",
          "list"
        ]
      },
      {
        positionals: [
          "extension",
          "list"
        ]
      },
      {
        positionals: [
          "gist",
          "list"
        ]
      },
      {
        positionals: [
          "gist",
          "view"
        ]
      },
      {
        positionals: [
          "issue",
          "list"
        ]
      },
      {
        positionals: [
          "issue",
          "status"
        ]
      },
      {
        positionals: [
          "issue",
          "view"
        ]
      },
      {
        positionals: [
          "label",
          "list"
        ]
      },
      {
        positionals: [
          "org",
          "list"
        ]
      },
      {
        positionals: [
          "pr",
          "checks"
        ]
      },
      {
        positionals: [
          "pr",
          "diff"
        ]
      },
      {
        positionals: [
          "pr",
          "list"
        ]
      },
      {
        positionals: [
          "pr",
          "status"
        ]
      },
      {
        positionals: [
          "pr",
          "view"
        ]
      },
      {
        positionals: [
          "project",
          "list"
        ]
      },
      {
        positionals: [
          "project",
          "view"
        ]
      },
      {
        positionals: [
          "release",
          "list"
        ]
      },
      {
        positionals: [
          "release",
          "view"
        ]
      },
      {
        positionals: [
          "repo",
          "list"
        ]
      },
      {
        positionals: [
          "repo",
          "view"
        ]
      },
      {
        positionals: [
          "ruleset"
        ]
      },
      {
        positionals: [
          "run",
          "list"
        ]
      },
      {
        positionals: [
          "run",
          "view"
        ]
      },
      {
        positionals: [
          "search"
        ]
      },
      {
        positionals: [
          "status"
        ]
      },
      {
        positionals: [
          "workflow",
          "list"
        ]
      },
      {
        positionals: [
          "workflow",
          "view"
        ]
      },
      {
        positionals: [
          "api"
        ],
        options: [
          "X",
          "method",
          "f",
          "raw-field"
        ],
        unless: [
          {
            option_values: {
              options: [
                "X",
                "method"
              ],
              values: [
                "GET"
              ]
            }
          }
        ]
      },
      {
        positionals: [
          "api"
        ],
        options: [
          "F",
          "field",
          "input",
          "hostname"
        ]
      },
      {
        positionals: [
          "api",
          "graphql"
        ],
        options: [
          "f",
          "raw-field"
        ]
      },
      {
        positionals: [
          "issue",
          "create"
        ]
      }
    ],
    effects: [
      {
        when: {
          positionals: [
            "api"
          ],
          options: [
            "X",
            "method",
            "f",
            "raw-field"
          ],
          unless: [
            {
              option_values: {
                options: [
                  "X",
                  "method"
                ],
                values: [
                  "GET"
                ]
              }
            }
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          positionals: [
            "api"
          ],
          options: [
            "F",
            "field",
            "input",
            "hostname"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          positionals: [
            "api",
            "graphql"
          ],
          options: [
            "f",
            "raw-field"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          positionals: [
            "issue",
            "create"
          ]
        },
        kind: "net",
        mode: "send"
      }
    ]
  },
  aws: {
    arity: {
      "*": {
        takers: [
          "--region",
          "--profile",
          "--endpoint-url",
          "--output",
          "--cli-binary-format",
          "--ca-bundle",
          "--cli-read-timeout",
          "--cli-connect-timeout"
        ]
      }
    },
    calls: [
      {
        positionals: [
          "s3",
          "ls"
        ]
      },
      {
        positionals: [
          "*",
          "get-*"
        ]
      },
      {
        positionals: [
          "*",
          "describe-*"
        ]
      },
      {
        positionals: [
          "*",
          "list-*"
        ]
      },
      {
        positionals: [
          "*",
          "head-*"
        ]
      }
    ]
  },
  kitty: {
    calls: [
      {
        positionals: [
          "@",
          "get-colors"
        ]
      },
      {
        positionals: [
          "@",
          "get-text"
        ]
      },
      {
        positionals: [
          "@",
          "ls"
        ]
      },
      {
        positionals: [
          "@",
          "close-tab"
        ]
      },
      {
        positionals: [
          "@",
          "close-window"
        ]
      },
      {
        positionals: [
          "@",
          "launch"
        ]
      }
    ],
    effects: [
      {
        when: {
          positionals: [
            "@",
            "close-tab"
          ]
        },
        kind: "sys"
      },
      {
        when: {
          positionals: [
            "@",
            "close-window"
          ]
        },
        kind: "sys"
      },
      {
        when: {
          positionals: [
            "@",
            "launch"
          ]
        },
        kind: "run"
      }
    ]
  },
  hyprctl: {
    calls: [
      {
        positionals: [
          "activewindow"
        ]
      },
      {
        positionals: [
          "activeworkspace"
        ]
      },
      {
        positionals: [
          "animations"
        ]
      },
      {
        positionals: [
          "binds"
        ]
      },
      {
        positionals: [
          "clients"
        ]
      },
      {
        positionals: [
          "configerrors"
        ]
      },
      {
        positionals: [
          "cursorpos"
        ]
      },
      {
        positionals: [
          "decorations"
        ]
      },
      {
        positionals: [
          "devices"
        ]
      },
      {
        positionals: [
          "get*"
        ]
      },
      {
        positionals: [
          "globalshortcuts"
        ]
      },
      {
        positionals: [
          "instances"
        ]
      },
      {
        positionals: [
          "layers"
        ]
      },
      {
        positionals: [
          "layouts"
        ]
      },
      {
        positionals: [
          "monitors"
        ]
      },
      {
        positionals: [
          "rollinglog"
        ]
      },
      {
        positionals: [
          "splash"
        ]
      },
      {
        positionals: [
          "systeminfo"
        ]
      },
      {
        positionals: [
          "version"
        ]
      },
      {
        positionals: [
          "workspacerules"
        ]
      },
      {
        positionals: [
          "workspaces"
        ]
      }
    ]
  },
  mlr: {
    calls: [
      {
        unless: [
          {
            any_positionals: [
              "*system*",
              "*exec*",
              "*tee*>*",
              "*emit*>*",
              "*print*>*",
              "*dump*>*",
              "*tee*|*",
              "*emit*|*",
              "*print*|*",
              "*dump*|*"
            ]
          },
          {
            options_after: {
              positionals: [
                "put",
                "filter"
              ],
              options: [
                "f"
              ]
            }
          }
        ]
      },
      {
        options: [
          "I",
          "in-place"
        ]
      },
      {
        any_positionals: [
          "split",
          "tee"
        ]
      },
      {
        leading_options: [
          "prepipe",
          "prepipex",
          "load",
          "mload",
          "s"
        ]
      }
    ],
    effects: [
      {
        when: {
          options: [
            "I",
            "in-place"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          any_positionals: [
            "split",
            "tee"
          ]
        },
        kind: "write",
        mode: "truncate"
      },
      {
        when: {
          leading_options: [
            "prepipe",
            "prepipex",
            "load",
            "mload",
            "s"
          ]
        },
        kind: "run"
      }
    ]
  },
  qalc: {
    effects: [
      {
        when: {
          options: [
            "s",
            "set"
          ]
        },
        kind: "write",
        mode: "modify"
      }
    ]
  },
  paste: {},
  tac: {},
  col: {},
  curl: {
    arity: {
      "*": {
        takers: [
          "-o",
          "--output",
          "-D",
          "--dump-header",
          "-w",
          "--write-out",
          "-H",
          "--header",
          "-A",
          "--user-agent",
          "-e",
          "--referer",
          "-u",
          "--user",
          "-m",
          "--max-time",
          "--connect-timeout",
          "--retry",
          "-b",
          "--cookie",
          "-X",
          "--request"
        ],
        booleans: [
          "-s",
          "--silent",
          "-S",
          "--show-error",
          "-L",
          "--location",
          "-f",
          "--fail",
          "-I",
          "--head",
          "-i",
          "--include",
          "-k",
          "--insecure",
          "-v",
          "--verbose",
          "-G",
          "--get",
          "--compressed"
        ]
      }
    },
    calls: [
      {
        unless: [
          {
            options: [
              "O",
              "remote-name",
              "remote-name-all",
              "remote-header-name",
              "J",
              "output-dir",
              "create-dirs",
              "no-clobber",
              "K",
              "config",
              "T",
              "upload-file",
              "d",
              "data",
              "data-ascii",
              "data-binary",
              "data-raw",
              "data-urlencode",
              "F",
              "form",
              "X",
              "request",
              "json",
              "hsts",
              "alt-svc",
              "ssl-sessions",
              "form-string",
              "Q",
              "quote",
              "expand-output",
              "expand-output-dir",
              "expand-dump-header",
              "expand-trace",
              "expand-trace-ascii",
              "expand-config",
              "expand-upload-file",
              "expand-data",
              "expand-data-ascii",
              "expand-data-binary",
              "expand-data-raw",
              "expand-data-urlencode",
              "expand-form",
              "expand-form-string",
              "expand-request",
              "expand-json",
              "expand-cookie-jar",
              "expand-libcurl",
              "expand-etag-save",
              "expand-stderr",
              "expand-hsts",
              "expand-alt-svc",
              "expand-ssl-sessions",
              "expand-write-out",
              "expand-quote"
            ]
          }
        ]
      }
    ],
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output"
          ]
        },
        not_files: [
          "/dev/null",
          "/dev/stdout",
          "/dev/stderr",
          "-"
        ],
        opaque: [
          "*#*"
        ]
      },
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "D",
            "dump-header",
            "c",
            "cookie-jar",
            "stderr"
          ]
        },
        not_files: [
          "/dev/null",
          "/dev/stdout",
          "/dev/stderr",
          "-"
        ]
      },
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "trace",
            "trace-ascii"
          ]
        },
        not_files: [
          "/dev/null",
          "/dev/stdout",
          "/dev/stderr",
          "-",
          "%"
        ]
      },
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "libcurl",
            "etag-save"
          ]
        },
        not_files: [
          "/dev/null",
          "/dev/stdout",
          "/dev/stderr"
        ]
      },
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "w",
            "write-out"
          ]
        },
        not_files: [
          "*"
        ],
        opaque: [
          "@*",
          "*%output{*"
        ]
      },
      {
        kind: "net",
        mode: "get",
        targets: {
          positionals: "1.."
        }
      },
      {
        when: {
          options: [
            "d",
            "data",
            "data-ascii",
            "data-binary",
            "data-raw",
            "data-urlencode",
            "F",
            "form",
            "form-string",
            "T",
            "upload-file",
            "json"
          ]
        },
        kind: "net",
        mode: "send"
      }
    ]
  },
  wget: {
    arity: {
      "*": {
        takers: [
          "-e",
          "--execute",
          "-o",
          "--output-file",
          "-a",
          "--append-output",
          "--report-speed",
          "-i",
          "--input-file",
          "-B",
          "--base",
          "--config",
          "--rejected-log",
          "-t",
          "--tries",
          "--retry-on-http-error",
          "-O",
          "--output-document",
          "--start-pos",
          "--progress",
          "-T",
          "--timeout",
          "--dns-timeout",
          "--connect-timeout",
          "--read-timeout",
          "-w",
          "--wait",
          "--waitretry",
          "-Q",
          "--quota",
          "--bind-address",
          "--limit-rate",
          "--restrict-file-names",
          "--prefer-family",
          "--user",
          "--password",
          "--local-encoding",
          "--remote-encoding",
          "-n",
          "-P",
          "--directory-prefix",
          "--cut-dirs",
          "--http-user",
          "--http-password",
          "--default-page",
          "--header",
          "--compression",
          "--max-redirect",
          "--proxy-user",
          "--proxy-password",
          "--referer",
          "-U",
          "--user-agent",
          "--load-cookies",
          "--save-cookies",
          "--post-data",
          "--post-file",
          "--method",
          "--body-data",
          "--body-file",
          "--secure-protocol",
          "--certificate",
          "--certificate-type",
          "--private-key",
          "--private-key-type",
          "--ca-certificate",
          "--ca-directory",
          "--crl-file",
          "--pinnedpubkey",
          "--random-file",
          "--ciphers",
          "--hsts-file",
          "--ftp-user",
          "--ftp-password",
          "--warc-file",
          "--warc-header",
          "--warc-max-size",
          "--warc-dedup",
          "--warc-tempdir",
          "-l",
          "--level",
          "--backups",
          "-A",
          "--accept",
          "-R",
          "--reject",
          "--accept-regex",
          "--reject-regex",
          "--regex-type",
          "-D",
          "--domains",
          "--exclude-domains",
          "--follow-tags",
          "--ignore-tags",
          "-I",
          "--include-directories",
          "-X",
          "--exclude-directories"
        ],
        booleans: [
          "-q",
          "--quiet",
          "-v",
          "--verbose",
          "-S",
          "--server-response",
          "-N",
          "--timestamping",
          "-c",
          "--continue",
          "-4",
          "-6",
          "--no-hsts",
          "--spider",
          "--no-check-certificate"
        ]
      }
    },
    calls: [
      {
        options: [
          "O",
          "output-document"
        ],
        unless: [
          {
            options: [
              "o",
              "output-file",
              "a",
              "append-output",
              "rejected-log",
              "b",
              "background",
              "P",
              "directory-prefix",
              "x",
              "force-directories",
              "r",
              "recursive",
              "m",
              "mirror",
              "p",
              "page-requisites",
              "k",
              "convert-links",
              "K",
              "backup-converted",
              "backups",
              "delete-after",
              "no-remove-listing",
              "save-cookies",
              "warc-file",
              "warc-cdx",
              "warc-tempdir",
              "e",
              "execute",
              "config",
              "use-askpass",
              "i",
              "input-file",
              "B",
              "base",
              "input-metalink",
              "metalink-over-http",
              "metalink-index",
              "preferred-location",
              "post-data",
              "post-file",
              "method",
              "body-data",
              "body-file",
              "hsts-file"
            ]
          }
        ]
      }
    ],
    effects: [
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "O",
            "output-document"
          ]
        },
        not_files: [
          "/dev/null",
          "/dev/stdout",
          "/dev/stderr",
          "-"
        ]
      },
      {
        kind: "net",
        mode: "get",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  http: {
    effects: [
      {
        when: {
          options: [
            "d",
            "download"
          ]
        },
        kind: "write",
        mode: "truncate"
      },
      {
        when: {
          positionals: [
            "POST"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          positionals: [
            "post"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          positionals: [
            "PUT"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          positionals: [
            "put"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          positionals: [
            "DELETE"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          positionals: [
            "delete"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          positionals: [
            "PATCH"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        when: {
          positionals: [
            "patch"
          ]
        },
        kind: "net",
        mode: "send"
      },
      {
        kind: "write",
        mode: "truncate",
        targets: {
          options: [
            "o",
            "output"
          ]
        },
        not_files: [
          "/dev/null",
          "/dev/stdout",
          "/dev/stderr",
          "-"
        ]
      },
      {
        kind: "net",
        mode: "get"
      }
    ]
  },
  mktemp: {
    effects: [
      {
        kind: "write",
        mode: "truncate"
      }
    ]
  },
  ruff: {
    effects: [
      {
        when: {
          options: [
            "fix",
            "fix-only"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        when: {
          positionals: [
            "format"
          ]
        },
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  selene: {},
  stylua: {
    effects: [
      {
        when: {
          options: [
            "replace"
          ]
        },
        kind: "write",
        mode: "modify"
      },
      {
        kind: "write",
        mode: "format",
        targets: {
          positionals: "1.."
        }
      }
    ]
  },
  claude: {
    calls: [
      {
        positionals: [
          "config",
          "list"
        ]
      },
      {
        positionals: [
          "mcp",
          "list"
        ]
      }
    ]
  },
  flyte: {
    calls: [
      {
        positionals: [
          "get"
        ]
      }
    ]
  },
  flytectl: {
    arity: {
      "*": {
        takers: [
          "--config",
          "--admin-endpoint"
        ]
      }
    },
    calls: [
      {
        positionals: [
          "get"
        ]
      }
    ]
  },
  zsh: {
    calls: [
      {
        options: [
          "n"
        ]
      },
      {
        options: [
          "c",
          "i",
          "s",
          "f",
          "o",
          "exec"
        ]
      },
      {
        positionals: [
          "+*"
        ]
      }
    ],
    effects: [
      {
        when: {
          options: [
            "c",
            "i",
            "s",
            "f",
            "o",
            "exec"
          ]
        },
        kind: "run"
      },
      {
        when: {
          positionals: [
            "+*"
          ]
        },
        kind: "run"
      }
    ]
  },
  rm: {
    arity: {
      "*": {
        booleans: [
          "-r",
          "-R",
          "-f",
          "-i",
          "-I",
          "-d",
          "-v"
        ]
      }
    },
    effects: [
      {
        when: {
          unless: [
            {
              options: [
                "r",
                "R",
                "recursive",
                "d",
                "dir"
              ]
            }
          ]
        },
        kind: "write",
        mode: "delete",
        targets: {
          positionals: "1.."
        },
        opaque: [
          "*/"
        ]
      },
      {
        when: {
          options: [
            "r",
            "R",
            "recursive",
            "d",
            "dir"
          ]
        },
        kind: "write",
        mode: "delete"
      }
    ]
  },
  magick: {
    calls: [
      {
        positionals: [
          "identify"
        ]
      },
      {
        any_positionals: [
          "msl:*",
          "msL:*",
          "mSl:*",
          "mSL:*",
          "Msl:*",
          "MsL:*",
          "MSl:*",
          "MSL:*",
          "@*"
        ]
      }
    ],
    effects: [
      {
        when: {
          any_positionals: [
            "msl:*",
            "msL:*",
            "mSl:*",
            "mSL:*",
            "Msl:*",
            "MsL:*",
            "MSl:*",
            "MSL:*",
            "@*"
          ]
        },
        kind: "run"
      }
    ]
  },
  identify: {
    effects: [
      {
        when: {
          any_positionals: [
            "msl:*",
            "msL:*",
            "mSl:*",
            "mSL:*",
            "Msl:*",
            "MsL:*",
            "MSl:*",
            "MSL:*",
            "@*"
          ]
        },
        kind: "run"
      }
    ]
  },
  gsed: {
    arity: {
      "*": {
        takers: [
          "-e",
          "-f",
          "--expression",
          "--file",
          "--line-length"
        ],
        booleans: [
          "-n",
          "-E",
          "-r",
          "-s",
          "-u",
          "-z",
          "-i",
          "--in-place",
          "--quiet",
          "--silent",
          "--regexp-extended",
          "--separate",
          "--unbuffered",
          "--null-data",
          "--posix",
          "--debug",
          "--sandbox",
          "--follow-symlinks"
        ]
      }
    },
    calls: [
      {
        unless: [
          {
            options: [
              "i",
              "I",
              "in-place"
            ]
          },
          {
            options: [
              "e",
              "expression",
              "f",
              "file"
            ]
          },
          {
            positionals: [
              "*e*"
            ]
          },
          {
            positionals: [
              "*w*"
            ]
          },
          {
            positionals: [
              "*W*"
            ]
          }
        ]
      },
      {
        options: [
          "sandbox"
        ],
        unless: [
          {
            options: [
              "i",
              "I",
              "in-place"
            ]
          }
        ]
      }
    ],
    effects: [
      {
        when: {
          options: [
            "i",
            "I",
            "in-place"
          ],
          unless: [
            {
              options: [
                "e",
                "f",
                "expression",
                "file"
              ]
            }
          ]
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "2.."
        },
        inPlace: true
      },
      {
        when: {
          options: [
            "i",
            "I",
            "in-place"
          ],
          option_values: {
            options: [
              "e",
              "f",
              "expression",
              "file"
            ],
            values: [
              "*"
            ]
          }
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "1.."
        },
        inPlace: true
      }
    ]
  },
  perl: {
    arity: {
      "*": {
        takers: [
          "-e",
          "-E",
          "-I",
          "-M",
          "-m"
        ],
        booleans: [
          "-p",
          "-n",
          "-i",
          "-a",
          "-l",
          "-w",
          "-s",
          "-c",
          "-t",
          "-T",
          "-W",
          "-X",
          "-0",
          "-F",
          "-d",
          "-D",
          "-C",
          "-S",
          "-U",
          "-v",
          "-x"
        ]
      }
    },
    calls: [],
    effects: [
      {
        when: {
          options: [
            "i"
          ],
          unless: [
            {
              options: [
                "e",
                "E"
              ]
            }
          ]
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "2.."
        },
        inPlace: true
      },
      {
        when: {
          options: [
            "i"
          ],
          option_values: {
            options: [
              "e",
              "E"
            ],
            values: [
              "*"
            ]
          }
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "1.."
        },
        inPlace: true
      }
    ]
  },
  ruby: {
    arity: {
      "*": {
        takers: [
          "-e",
          "-r",
          "-I",
          "-C",
          "-E"
        ],
        booleans: [
          "-p",
          "-n",
          "-i",
          "-a",
          "-l",
          "-c",
          "-d",
          "-s",
          "-S",
          "-w",
          "-W",
          "-v",
          "-x",
          "-0",
          "-F",
          "-y"
        ]
      }
    },
    calls: [],
    effects: [
      {
        when: {
          options: [
            "i"
          ],
          unless: [
            {
              options: [
                "e"
              ]
            }
          ]
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "2.."
        },
        inPlace: true
      },
      {
        when: {
          options: [
            "i"
          ],
          option_values: {
            options: [
              "e"
            ],
            values: [
              "*"
            ]
          }
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "1.."
        },
        inPlace: true
      }
    ]
  },
  gawk: {
    arity: {
      "": {
        takers: [
          "-v",
          "--assign",
          "-F",
          "--field-separator",
          "-i",
          "--include",
          "-l",
          "--load"
        ]
      }
    },
    calls: [],
    effects: [
      {
        when: {
          option_values: {
            options: [
              "i",
              "include"
            ],
            values: [
              "inplace",
              "inplace.awk"
            ]
          },
          unless: [
            {
              options: [
                "f",
                "file",
                "e",
                "source"
              ]
            }
          ]
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "2.."
        },
        inPlace: true
      },
      {
        when: {
          options: [
            "f",
            "file",
            "e",
            "source"
          ],
          option_values: {
            options: [
              "i",
              "include"
            ],
            values: [
              "inplace",
              "inplace.awk"
            ]
          }
        },
        kind: "write",
        mode: "modify",
        targets: {
          positionals: "1.."
        },
        inPlace: true
      }
    ]
  },
  tee: {
    arity: {
      "*": {
        booleans: [
          "-a",
          "-i",
          "-p",
          "--append",
          "--ignore-interrupts"
        ]
      }
    },
    effects: [
      {
        when: {
          unless: [
            {
              options: [
                "a",
                "append"
              ]
            }
          ]
        },
        kind: "write",
        mode: "truncate",
        targets: {
          positionals: "1.."
        },
        fromInput: true
      },
      {
        when: {
          options: [
            "a",
            "append"
          ]
        },
        kind: "write",
        mode: "append",
        targets: {
          positionals: "1.."
        },
        fromInput: true
      }
    ]
  }
};

// ../pi/call-analysis/commands/load.ts
import { readFileSync } from "node:fs";

// ../pi/node_modules/typebox/build/system/arguments/arguments.mjs
var arguments_exports = {};
__export(arguments_exports, {
  Match: () => Match
});
function Match(args2, match2) {
  return match2[args2.length]?.(...args2) ?? (() => {
    throw Error("Invalid Arguments");
  })();
}

// ../pi/node_modules/typebox/build/system/settings/settings.mjs
var settings_exports = {};
__export(settings_exports, {
  Get: () => Get,
  Reset: () => Reset,
  Set: () => Set2
});

// ../pi/node_modules/typebox/build/guard/guard.mjs
var guard_exports = {};
__export(guard_exports, {
  Counted: () => Counted,
  Entries: () => Entries,
  EntriesRegExp: () => EntriesRegExp,
  Every: () => Every,
  EveryAll: () => EveryAll,
  GraphemeCount: () => GraphemeCount2,
  HasPropertyKey: () => HasPropertyKey,
  IsArray: () => IsArray,
  IsBigInt: () => IsBigInt,
  IsBoolean: () => IsBoolean,
  IsClassInstance: () => IsClassInstance,
  IsConstructor: () => IsConstructor,
  IsDeepEqual: () => IsDeepEqual,
  IsEqual: () => IsEqual,
  IsFunction: () => IsFunction,
  IsGreaterEqualThan: () => IsGreaterEqualThan,
  IsGreaterThan: () => IsGreaterThan,
  IsInteger: () => IsInteger,
  IsLessEqualThan: () => IsLessEqualThan,
  IsLessThan: () => IsLessThan,
  IsMaxLength: () => IsMaxLength2,
  IsMinLength: () => IsMinLength2,
  IsMultipleOf: () => IsMultipleOf,
  IsNull: () => IsNull,
  IsNumber: () => IsNumber,
  IsObject: () => IsObject,
  IsObjectNotArray: () => IsObjectNotArray,
  IsString: () => IsString,
  IsSymbol: () => IsSymbol,
  IsUndefined: () => IsUndefined,
  IsUnsafePropertyKey: () => IsUnsafePropertyKey,
  IsValueLike: () => IsValueLike,
  Keys: () => Keys,
  ShiftLeft: () => ShiftLeft,
  Some: () => Some,
  SomeAll: () => SomeAll,
  Symbols: () => Symbols,
  Values: () => Values
});

// ../pi/node_modules/typebox/build/guard/string.mjs
function IsBetween(value, min, max) {
  return value >= min && value <= max;
}
function IsZeroWidthJoiner(value) {
  return value === 8205;
}
function IsHighSurrogate(value) {
  return IsBetween(value, 55296, 56319);
}
function IsRegionalIndicator(value) {
  return IsBetween(value, 127462, 127487);
}
function IsVariationSelector(value) {
  return IsBetween(value, 65024, 65039);
}
function IsCombiningMark(value) {
  return IsBetween(value, 768, 879) || IsBetween(value, 6832, 6911) || IsBetween(value, 7616, 7679) || IsBetween(value, 65056, 65071);
}
function CodePointLength(value) {
  return value > 65535 ? 2 : 1;
}
function ConsumeModifiers(value, index) {
  while (index < value.length) {
    const point = value.codePointAt(index);
    if (IsCombiningMark(point) || IsVariationSelector(point)) {
      index += CodePointLength(point);
    } else {
      break;
    }
  }
  return index;
}
function NextGraphemeClusterIndex(value, clusterStart) {
  const startCP = value.codePointAt(clusterStart);
  let clusterEnd = clusterStart + CodePointLength(startCP);
  clusterEnd = ConsumeModifiers(value, clusterEnd);
  while (clusterEnd < value.length - 1 && IsZeroWidthJoiner(value.codePointAt(clusterEnd))) {
    const nextCP = value.codePointAt(clusterEnd + 1);
    clusterEnd += 1 + CodePointLength(nextCP);
    clusterEnd = ConsumeModifiers(value, clusterEnd);
  }
  if (IsRegionalIndicator(startCP) && clusterEnd < value.length && IsRegionalIndicator(value.codePointAt(clusterEnd))) {
    clusterEnd += CodePointLength(value.codePointAt(clusterEnd));
  }
  return clusterEnd;
}
function IsGraphemeCodePoint(value) {
  return value >= 768 && // above special range
  (IsHighSurrogate(value) || IsCombiningMark(value) || IsVariationSelector(value) || IsZeroWidthJoiner(value));
}
function GraphemeCount(value) {
  let count = 0;
  let index = 0;
  while (index < value.length) {
    index = NextGraphemeClusterIndex(value, index);
    count++;
  }
  return count;
}
function IsMinLengthSegmented(value, minLength) {
  let count = 0;
  let index = 0;
  while (index < value.length) {
    index = NextGraphemeClusterIndex(value, index);
    if (++count >= minLength)
      return true;
  }
  return false;
}
function IsMaxLengthSegmented(value, maxLength) {
  let count = 0;
  let index = 0;
  while (index < value.length) {
    index = NextGraphemeClusterIndex(value, index);
    if (++count > maxLength)
      return false;
  }
  return true;
}
function IsMinLength(value, minLength) {
  if (minLength === 0)
    return true;
  if (value.length < minLength)
    return false;
  let index = 0;
  while (true) {
    if (IsGraphemeCodePoint(value.charCodeAt(index))) {
      return IsMinLengthSegmented(value, minLength);
    }
    if (++index >= minLength)
      return true;
  }
}
function IsMaxLength(value, maxLength) {
  if (value.length <= maxLength)
    return true;
  let index = 0;
  while (true) {
    if (IsGraphemeCodePoint(value.charCodeAt(index))) {
      return IsMaxLengthSegmented(value, maxLength);
    }
    if (++index > maxLength)
      return false;
  }
}

// ../pi/node_modules/typebox/build/guard/guard.mjs
function IsArray(value) {
  return Array.isArray(value);
}
function IsBigInt(value) {
  return IsEqual(typeof value, "bigint");
}
function IsBoolean(value) {
  return IsEqual(typeof value, "boolean");
}
function IsConstructor(value) {
  if (IsUndefined(value) || !IsFunction(value))
    return false;
  const result = Function.prototype.toString.call(value);
  if (/^class\s/.test(result))
    return true;
  if (/\[native code\]/.test(result))
    return true;
  return false;
}
function IsFunction(value) {
  return IsEqual(typeof value, "function");
}
function IsInteger(value) {
  return Number.isInteger(value);
}
function IsNull(value) {
  return IsEqual(value, null);
}
function IsNumber(value) {
  return Number.isFinite(value);
}
function IsObjectNotArray(value) {
  return IsObject(value) && !IsArray(value);
}
function IsObject(value) {
  return IsEqual(typeof value, "object") && !IsNull(value);
}
function IsString(value) {
  return IsEqual(typeof value, "string");
}
function IsSymbol(value) {
  return IsEqual(typeof value, "symbol");
}
function IsUndefined(value) {
  return IsEqual(value, void 0);
}
function IsEqual(left, right) {
  return left === right;
}
function IsGreaterThan(left, right) {
  return left > right;
}
function IsLessThan(left, right) {
  return left < right;
}
function IsLessEqualThan(left, right) {
  return left <= right;
}
function IsGreaterEqualThan(left, right) {
  return left >= right;
}
function IsMultipleOf(dividend, divisor) {
  if (IsBigInt(dividend) || IsBigInt(divisor)) {
    return BigInt(dividend) % BigInt(divisor) === 0n;
  }
  const tolerance = 1e-10;
  if (!IsNumber(dividend))
    return true;
  if (IsInteger(dividend) && 1 / divisor % 1 === 0)
    return true;
  const mod = dividend % divisor;
  return Math.min(Math.abs(mod), Math.abs(mod - divisor), Math.abs(mod + divisor)) < tolerance;
}
function IsClassInstance(value) {
  if (!IsObject(value))
    return false;
  const proto = globalThis.Object.getPrototypeOf(value);
  if (IsNull(proto))
    return false;
  return IsEqual(typeof proto.constructor, "function") && !(IsEqual(proto.constructor, globalThis.Object) || IsEqual(proto.constructor.name, "Object"));
}
function IsValueLike(value) {
  return IsBigInt(value) || IsBoolean(value) || IsNull(value) || IsNumber(value) || IsString(value) || IsUndefined(value);
}
function GraphemeCount2(value) {
  return GraphemeCount(value);
}
function IsMaxLength2(value, length) {
  return IsMaxLength(value, length);
}
function IsMinLength2(value, length) {
  return IsMinLength(value, length);
}
function Every(value, offset, callback) {
  return value.every((item, index) => index < offset || callback(item, index));
}
function EveryAll(value, offset, callback) {
  let result = true;
  value.forEach((item, index) => {
    if (index >= offset && !callback(item, index))
      result = false;
  });
  return result;
}
function Some(value, callback) {
  return value.some((value2, index) => callback(value2, index));
}
function SomeAll(value, callback) {
  let result = false;
  value.forEach((item, index) => {
    if (callback(item, index))
      result = true;
  });
  return result;
}
function Counted(value, callback) {
  return value.reduce((result, value2, index) => callback(value2, index) ? ++result : result, 0);
}
function ShiftLeft(array, true_, false_) {
  return IsEqual(array.length, 0) ? false_() : true_(array[0], array.slice(1));
}
function IsUnsafePropertyKey(key) {
  return IsEqual(key, "__proto__") || IsEqual(key, "constructor") || IsEqual(key, "prototype");
}
function HasPropertyKey(value, key) {
  return IsUnsafePropertyKey(key) ? Object.prototype.hasOwnProperty.call(value, key) : key in value;
}
function EntriesRegExp(value) {
  return Keys(value).map((key) => [new RegExp(`^${key}$`), value[key]]);
}
function Entries(value) {
  return Object.entries(value);
}
function Keys(value) {
  return Object.getOwnPropertyNames(value);
}
function Symbols(value) {
  return Object.getOwnPropertySymbols(value);
}
function Values(value) {
  return Object.values(value);
}
function DeepEqualObject(left, right) {
  if (!IsObject(right))
    return false;
  const keys = Keys(left);
  return IsEqual(keys.length, Keys(right).length) && keys.every((key) => IsDeepEqual(left[key], right[key]));
}
function DeepEqualArray(left, right) {
  return IsArray(right) && IsEqual(left.length, right.length) && left.every((_, index) => IsDeepEqual(left[index], right[index]));
}
function IsDeepEqual(left, right) {
  return IsArray(left) ? DeepEqualArray(left, right) : IsObject(left) ? DeepEqualObject(left, right) : IsEqual(left, right);
}

// ../pi/node_modules/typebox/build/guard/globals.mjs
var globals_exports = {};
__export(globals_exports, {
  IsBigInt64Array: () => IsBigInt64Array,
  IsBigUint64Array: () => IsBigUint64Array,
  IsBoolean: () => IsBoolean2,
  IsDate: () => IsDate,
  IsFloat32Array: () => IsFloat32Array,
  IsFloat64Array: () => IsFloat64Array,
  IsInt16Array: () => IsInt16Array,
  IsInt32Array: () => IsInt32Array,
  IsInt8Array: () => IsInt8Array,
  IsMap: () => IsMap,
  IsNumber: () => IsNumber2,
  IsRegExp: () => IsRegExp,
  IsSet: () => IsSet,
  IsString: () => IsString2,
  IsTypeArray: () => IsTypeArray,
  IsUint16Array: () => IsUint16Array,
  IsUint32Array: () => IsUint32Array,
  IsUint8Array: () => IsUint8Array,
  IsUint8ClampedArray: () => IsUint8ClampedArray
});
function IsBoolean2(value) {
  return value instanceof Boolean;
}
function IsNumber2(value) {
  return value instanceof Number;
}
function IsString2(value) {
  return value instanceof String;
}
function IsTypeArray(value) {
  return globalThis.ArrayBuffer.isView(value);
}
function IsInt8Array(value) {
  return value instanceof globalThis.Int8Array;
}
function IsUint8Array(value) {
  return value instanceof globalThis.Uint8Array;
}
function IsUint8ClampedArray(value) {
  return value instanceof globalThis.Uint8ClampedArray;
}
function IsInt16Array(value) {
  return value instanceof globalThis.Int16Array;
}
function IsUint16Array(value) {
  return value instanceof globalThis.Uint16Array;
}
function IsInt32Array(value) {
  return value instanceof globalThis.Int32Array;
}
function IsUint32Array(value) {
  return value instanceof globalThis.Uint32Array;
}
function IsFloat32Array(value) {
  return value instanceof globalThis.Float32Array;
}
function IsFloat64Array(value) {
  return value instanceof globalThis.Float64Array;
}
function IsBigInt64Array(value) {
  return value instanceof globalThis.BigInt64Array;
}
function IsBigUint64Array(value) {
  return value instanceof globalThis.BigUint64Array;
}
function IsRegExp(value) {
  return value instanceof globalThis.RegExp;
}
function IsDate(value) {
  return value instanceof globalThis.Date;
}
function IsSet(value) {
  return value instanceof globalThis.Set;
}
function IsMap(value) {
  return value instanceof globalThis.Map;
}

// ../pi/node_modules/typebox/build/guard/index.mjs
var guard_default = guard_exports;

// ../pi/node_modules/typebox/build/system/settings/settings.mjs
var settings = {
  immutableTypes: false,
  maxErrors: 8,
  maxInstantiationCount: 128,
  useAcceleration: true,
  exactOptionalPropertyTypes: false,
  enumerableKind: false,
  correctiveParse: false,
  unionPrioritySort: true
};
function Reset() {
  settings.immutableTypes = false;
  settings.maxErrors = 8;
  settings.maxInstantiationCount = 128;
  settings.useAcceleration = true;
  settings.exactOptionalPropertyTypes = false;
  settings.enumerableKind = false;
  settings.correctiveParse = false;
  settings.unionPrioritySort = true;
}
function Set2(options) {
  for (const key of guard_exports.Keys(options)) {
    const value = options[key];
    if (value !== void 0) {
      Object.defineProperty(settings, key, { value });
    }
  }
}
function Get() {
  return settings;
}

// ../pi/node_modules/typebox/build/schema/types/_refine.mjs
function IsRefine(value) {
  return guard_exports.HasPropertyKey(value, "~refine") && guard_exports.IsArray(value["~refine"]) && guard_exports.Every(value["~refine"], 0, (value2) => guard_exports.IsObject(value2) && guard_exports.HasPropertyKey(value2, "check") && guard_exports.HasPropertyKey(value2, "error") && guard_exports.IsFunction(value2.check) && guard_exports.IsFunction(value2.error));
}

// ../pi/node_modules/typebox/build/schema/types/schema.mjs
function IsSchemaObject(value) {
  return guard_exports.IsObject(value) && !guard_exports.IsArray(value);
}
function IsSchemaBoolean(value) {
  return guard_exports.IsBoolean(value);
}
function IsSchema(value) {
  return IsSchemaObject(value) || IsSchemaBoolean(value);
}

// ../pi/node_modules/typebox/build/schema/types/additionalItems.mjs
function IsAdditionalItems(schema) {
  return guard_exports.HasPropertyKey(schema, "additionalItems") && IsSchema(schema.additionalItems);
}

// ../pi/node_modules/typebox/build/schema/types/additionalProperties.mjs
function IsAdditionalProperties(schema) {
  return guard_exports.HasPropertyKey(schema, "additionalProperties") && IsSchema(schema.additionalProperties);
}

// ../pi/node_modules/typebox/build/schema/types/allOf.mjs
function IsAllOf(schema) {
  return guard_exports.HasPropertyKey(schema, "allOf") && guard_exports.IsArray(schema.allOf) && schema.allOf.every((value) => IsSchema(value));
}

// ../pi/node_modules/typebox/build/schema/types/anchor.mjs
function IsAnchor(schema) {
  return guard_exports.HasPropertyKey(schema, "$anchor") && guard_exports.IsString(schema.$anchor);
}

// ../pi/node_modules/typebox/build/schema/types/anyOf.mjs
function IsAnyOf(schema) {
  return guard_exports.HasPropertyKey(schema, "anyOf") && guard_exports.IsArray(schema.anyOf) && schema.anyOf.every((value) => IsSchema(value));
}

// ../pi/node_modules/typebox/build/schema/types/const.mjs
function IsConst(value) {
  return guard_exports.HasPropertyKey(value, "const");
}

// ../pi/node_modules/typebox/build/schema/types/contains.mjs
function IsContains(schema) {
  return guard_exports.HasPropertyKey(schema, "contains") && IsSchema(schema.contains);
}

// ../pi/node_modules/typebox/build/schema/types/default.mjs
function IsDefault(schema) {
  return guard_exports.HasPropertyKey(schema, "default");
}

// ../pi/node_modules/typebox/build/schema/types/dependencies.mjs
function IsDependencies(schema) {
  return guard_exports.HasPropertyKey(schema, "dependencies") && guard_exports.IsObject(schema.dependencies) && Object.values(schema.dependencies).every((value) => IsSchema(value) || guard_exports.IsArray(value) && value.every((value2) => guard_exports.IsString(value2)));
}

// ../pi/node_modules/typebox/build/schema/types/dependentRequired.mjs
function IsDependentRequired(schema) {
  return guard_exports.HasPropertyKey(schema, "dependentRequired") && guard_exports.IsObject(schema.dependentRequired) && Object.values(schema.dependentRequired).every((value) => guard_exports.IsArray(value) && value.every((value2) => guard_exports.IsString(value2)));
}

// ../pi/node_modules/typebox/build/schema/types/dependentSchemas.mjs
function IsDependentSchemas(schema) {
  return guard_exports.HasPropertyKey(schema, "dependentSchemas") && guard_exports.IsObject(schema.dependentSchemas) && Object.values(schema.dependentSchemas).every((value) => IsSchema(value));
}

// ../pi/node_modules/typebox/build/schema/types/dynamicAnchor.mjs
function IsDynamicAnchor(schema) {
  return guard_exports.HasPropertyKey(schema, "$dynamicAnchor") && guard_exports.IsString(schema.$dynamicAnchor);
}

// ../pi/node_modules/typebox/build/schema/types/dynamicRef.mjs
function IsDynamicRef(schema) {
  return guard_exports.HasPropertyKey(schema, "$dynamicRef") && guard_exports.IsString(schema.$dynamicRef);
}

// ../pi/node_modules/typebox/build/schema/types/else.mjs
function IsElse(schema) {
  return guard_exports.HasPropertyKey(schema, "else") && IsSchema(schema.else);
}

// ../pi/node_modules/typebox/build/schema/types/enum.mjs
function IsEnum(schema) {
  return guard_exports.HasPropertyKey(schema, "enum") && guard_exports.IsArray(schema.enum);
}

// ../pi/node_modules/typebox/build/schema/types/exclusiveMaximum.mjs
function IsExclusiveMaximum(schema) {
  return guard_exports.HasPropertyKey(schema, "exclusiveMaximum") && (guard_exports.IsNumber(schema.exclusiveMaximum) || guard_exports.IsBigInt(schema.exclusiveMaximum));
}

// ../pi/node_modules/typebox/build/schema/types/exclusiveMinimum.mjs
function IsExclusiveMinimum(schema) {
  return guard_exports.HasPropertyKey(schema, "exclusiveMinimum") && (guard_exports.IsNumber(schema.exclusiveMinimum) || guard_exports.IsBigInt(schema.exclusiveMinimum));
}

// ../pi/node_modules/typebox/build/schema/types/format.mjs
function IsFormat(schema) {
  return guard_exports.HasPropertyKey(schema, "format") && guard_exports.IsString(schema.format);
}

// ../pi/node_modules/typebox/build/schema/types/id.mjs
function IsId(schema) {
  return guard_exports.HasPropertyKey(schema, "$id") && guard_exports.IsString(schema.$id);
}

// ../pi/node_modules/typebox/build/schema/types/if.mjs
function IsIf(schema) {
  return guard_exports.HasPropertyKey(schema, "if") && IsSchema(schema.if);
}

// ../pi/node_modules/typebox/build/schema/types/items.mjs
function IsItems(schema) {
  return guard_exports.HasPropertyKey(schema, "items") && (IsSchema(schema.items) || guard_exports.IsArray(schema.items) && schema.items.every((value) => {
    return IsSchema(value);
  }));
}
function IsItemsSized(schema) {
  return IsItems(schema) && guard_exports.IsArray(schema.items);
}

// ../pi/node_modules/typebox/build/schema/types/maximum.mjs
function IsMaximum(schema) {
  return guard_exports.HasPropertyKey(schema, "maximum") && (guard_exports.IsNumber(schema.maximum) || guard_exports.IsBigInt(schema.maximum));
}

// ../pi/node_modules/typebox/build/schema/types/maxContains.mjs
function IsMaxContains(schema) {
  return guard_exports.HasPropertyKey(schema, "maxContains") && guard_exports.IsNumber(schema.maxContains);
}

// ../pi/node_modules/typebox/build/schema/types/maxItems.mjs
function IsMaxItems(schema) {
  return guard_exports.HasPropertyKey(schema, "maxItems") && guard_exports.IsNumber(schema.maxItems);
}

// ../pi/node_modules/typebox/build/schema/types/maxLength.mjs
function IsMaxLength3(schema) {
  return guard_exports.HasPropertyKey(schema, "maxLength") && guard_exports.IsNumber(schema.maxLength);
}

// ../pi/node_modules/typebox/build/schema/types/maxProperties.mjs
function IsMaxProperties(schema) {
  return guard_exports.HasPropertyKey(schema, "maxProperties") && guard_exports.IsNumber(schema.maxProperties);
}

// ../pi/node_modules/typebox/build/schema/types/minimum.mjs
function IsMinimum(schema) {
  return guard_exports.HasPropertyKey(schema, "minimum") && (guard_exports.IsNumber(schema.minimum) || guard_exports.IsBigInt(schema.minimum));
}

// ../pi/node_modules/typebox/build/schema/types/minContains.mjs
function IsMinContains(schema) {
  return guard_exports.HasPropertyKey(schema, "minContains") && guard_exports.IsNumber(schema.minContains);
}

// ../pi/node_modules/typebox/build/schema/types/minItems.mjs
function IsMinItems(schema) {
  return guard_exports.HasPropertyKey(schema, "minItems") && guard_exports.IsNumber(schema.minItems);
}

// ../pi/node_modules/typebox/build/schema/types/minLength.mjs
function IsMinLength3(schema) {
  return guard_exports.HasPropertyKey(schema, "minLength") && guard_exports.IsNumber(schema.minLength);
}

// ../pi/node_modules/typebox/build/schema/types/minProperties.mjs
function IsMinProperties(schema) {
  return guard_exports.HasPropertyKey(schema, "minProperties") && guard_exports.IsNumber(schema.minProperties);
}

// ../pi/node_modules/typebox/build/schema/types/multipleOf.mjs
function IsMultipleOf2(schema) {
  return guard_exports.HasPropertyKey(schema, "multipleOf") && (guard_exports.IsNumber(schema.multipleOf) || guard_exports.IsBigInt(schema.multipleOf));
}

// ../pi/node_modules/typebox/build/schema/types/not.mjs
function IsNot(schema) {
  return guard_exports.HasPropertyKey(schema, "not") && IsSchema(schema.not);
}

// ../pi/node_modules/typebox/build/schema/types/oneOf.mjs
function IsOneOf(schema) {
  return guard_exports.HasPropertyKey(schema, "oneOf") && guard_exports.IsArray(schema.oneOf) && schema.oneOf.every((value) => IsSchema(value));
}

// ../pi/node_modules/typebox/build/schema/types/pattern.mjs
function IsPattern(schema) {
  return guard_exports.HasPropertyKey(schema, "pattern") && (guard_exports.IsString(schema.pattern) || schema.pattern instanceof RegExp);
}

// ../pi/node_modules/typebox/build/schema/types/patternProperties.mjs
function IsPatternProperties(schema) {
  return guard_exports.HasPropertyKey(schema, "patternProperties") && guard_exports.IsObject(schema.patternProperties) && Object.values(schema.patternProperties).every((value) => IsSchema(value));
}

// ../pi/node_modules/typebox/build/schema/types/prefixItems.mjs
function IsPrefixItems(schema) {
  return guard_exports.HasPropertyKey(schema, "prefixItems") && guard_exports.IsArray(schema.prefixItems) && schema.prefixItems.every((schema2) => IsSchema(schema2));
}

// ../pi/node_modules/typebox/build/schema/types/properties.mjs
function IsProperties(schema) {
  return guard_exports.HasPropertyKey(schema, "properties") && guard_exports.IsObject(schema.properties) && Object.values(schema.properties).every((value) => IsSchema(value));
}

// ../pi/node_modules/typebox/build/schema/types/propertyNames.mjs
function IsPropertyNames(schema) {
  return guard_exports.HasPropertyKey(schema, "propertyNames") && (guard_exports.IsObject(schema.propertyNames) || IsSchema(schema.propertyNames));
}

// ../pi/node_modules/typebox/build/schema/types/recursiveAnchor.mjs
function IsRecursiveAnchor(schema) {
  return guard_exports.HasPropertyKey(schema, "$recursiveAnchor") && guard_exports.IsBoolean(schema.$recursiveAnchor);
}
function IsRecursiveAnchorTrue(schema) {
  return IsRecursiveAnchor(schema) && guard_exports.IsEqual(schema.$recursiveAnchor, true);
}

// ../pi/node_modules/typebox/build/schema/types/recursiveRef.mjs
function IsRecursiveRef(schema) {
  return guard_exports.HasPropertyKey(schema, "$recursiveRef") && guard_exports.IsString(schema.$recursiveRef);
}

// ../pi/node_modules/typebox/build/schema/types/ref.mjs
function IsRef(schema) {
  return guard_exports.HasPropertyKey(schema, "$ref") && guard_exports.IsString(schema.$ref);
}

// ../pi/node_modules/typebox/build/schema/types/required.mjs
function IsRequired(schema) {
  return guard_exports.HasPropertyKey(schema, "required") && guard_exports.IsArray(schema.required) && schema.required.every((value) => guard_exports.IsString(value));
}

// ../pi/node_modules/typebox/build/schema/types/then.mjs
function IsThen(schema) {
  return guard_exports.HasPropertyKey(schema, "then") && IsSchema(schema.then);
}

// ../pi/node_modules/typebox/build/schema/types/type.mjs
function IsType(schema) {
  return guard_exports.HasPropertyKey(schema, "type") && (guard_exports.IsString(schema.type) || guard_exports.IsArray(schema.type) && schema.type.every((value) => guard_exports.IsString(value)));
}

// ../pi/node_modules/typebox/build/schema/types/uniqueItems.mjs
function IsUniqueItems(schema) {
  return guard_exports.HasPropertyKey(schema, "uniqueItems") && guard_exports.IsBoolean(schema.uniqueItems);
}

// ../pi/node_modules/typebox/build/schema/types/unevaluatedItems.mjs
function IsUnevaluatedItems(schema) {
  return guard_exports.HasPropertyKey(schema, "unevaluatedItems") && IsSchema(schema.unevaluatedItems);
}

// ../pi/node_modules/typebox/build/schema/types/unevaluatedProperties.mjs
function IsUnevaluatedProperties(schema) {
  return guard_exports.HasPropertyKey(schema, "unevaluatedProperties") && IsSchema(schema.unevaluatedProperties);
}

// ../pi/node_modules/typebox/build/schema/engine/_context.mjs
var CheckContext = class {
  constructor() {
    const indices = /* @__PURE__ */ new Set();
    const keys = /* @__PURE__ */ new Set();
    this.stack = [{ indices, keys }];
  }
  // ----------------------------------------------------------------
  // Stack
  // ----------------------------------------------------------------
  Push() {
    const indices = /* @__PURE__ */ new Set();
    const keys = /* @__PURE__ */ new Set();
    this.stack.push({ indices, keys });
    return true;
  }
  Pop() {
    this.stack.pop();
    return true;
  }
  // ----------------------------------------------------------------
  // Top
  // ----------------------------------------------------------------
  AddIndex(index) {
    this.GetIndices().add(index);
    return true;
  }
  AddKey(key) {
    this.GetKeys().add(key);
    return true;
  }
  GetIndices() {
    const top = this.stack[this.stack.length - 1];
    return top.indices;
  }
  GetKeys() {
    const top = this.stack[this.stack.length - 1];
    return top.keys;
  }
  Merge(results) {
    for (const context of results) {
      context.GetIndices().forEach((value) => this.GetIndices().add(value));
      context.GetKeys().forEach((value) => this.GetKeys().add(value));
    }
    return true;
  }
};
var ErrorContext = class extends CheckContext {
  constructor() {
    super();
    this.errors = [];
  }
  AtCapacity() {
    return this.errors.length >= settings_exports.Get().maxErrors;
  }
  AddError(error) {
    if (!this.AtCapacity())
      this.errors.push(error);
    return false;
  }
  GetErrors() {
    return this.errors;
  }
};

// ../pi/node_modules/typebox/build/schema/engine/_refine.mjs
function CheckRefine(_stack, _context, schema, value) {
  return guard_exports.Every(schema["~refine"], 0, (refinement, _) => refinement.check(value));
}
function ErrorRefine(_stack, context, schemaPath, instancePath, schema, value) {
  return guard_exports.EveryAll(schema["~refine"], 0, (refinement, index) => {
    return refinement.check(value) || context.AddError({
      keyword: "~refine",
      schemaPath,
      instancePath,
      params: { index, message: refinement.error(value) }
    });
  });
}

// ../pi/node_modules/typebox/build/schema/engine/additionalItems.mjs
function IsValid(schema) {
  return IsItems(schema) && guard_exports.IsArray(schema.items);
}
function CheckAdditionalItems(stack, context, schema, value) {
  if (!IsValid(schema))
    return true;
  const isAdditionalItems = guard_exports.Every(value, 0, (item, index) => {
    return guard_exports.IsLessThan(index, schema.items.length) || CheckSchemaPushStack(stack, context, schema.additionalItems, item) && context.AddIndex(index);
  });
  return isAdditionalItems;
}
function ErrorAdditionalItems(stack, context, schemaPath, instancePath, schema, value) {
  if (!IsValid(schema))
    return true;
  const isAdditionalItems = guard_exports.Every(value, 0, (item, index) => {
    const nextSchemaPath = `${schemaPath}/additionalItems`;
    const nextInstancePath = `${instancePath}/${index}`;
    return guard_exports.IsLessThan(index, schema.items.length) || ErrorSchemaPushStack(stack, context, nextSchemaPath, nextInstancePath, schema.additionalItems, item) && context.AddIndex(index);
  });
  return isAdditionalItems;
}

// ../pi/node_modules/typebox/build/schema/engine/_regexp.mjs
function UnicodeRegExp(pattern) {
  return new RegExp(pattern, "u");
}

// ../pi/node_modules/typebox/build/schema/engine/additionalProperties.mjs
function GetPropertyKeyAsPattern(key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `^${escaped}$`;
}
function GetPropertiesPattern(schema) {
  const patterns = [];
  if (IsPatternProperties(schema))
    patterns.push(...guard_exports.Keys(schema.patternProperties));
  if (IsProperties(schema))
    patterns.push(...guard_exports.Keys(schema.properties).map(GetPropertyKeyAsPattern));
  return guard_exports.IsEqual(patterns.length, 0) ? "(?!)" : `(${patterns.join("|")})`;
}
function CheckAdditionalProperties(stack, context, schema, value) {
  const regexp = UnicodeRegExp(GetPropertiesPattern(schema));
  const isAdditionalProperties = guard_exports.Every(guard_exports.Keys(value), 0, (key, _index) => {
    return regexp.test(key) || CheckSchemaPushStack(stack, context, schema.additionalProperties, value[key]) && context.AddKey(key);
  });
  return isAdditionalProperties;
}
function ErrorAdditionalProperties(stack, context, schemaPath, instancePath, schema, value) {
  const regexp = UnicodeRegExp(GetPropertiesPattern(schema));
  const additionalProperties = [];
  const isAdditionalProperties = guard_exports.EveryAll(guard_exports.Keys(value), 0, (key, _index) => {
    const nextSchemaPath = `${schemaPath}/additionalProperties`;
    const nextInstancePath = `${instancePath}/${key}`;
    const isAdditionalProperty = regexp.test(key) || ErrorSchemaPushStack(stack, context, nextSchemaPath, nextInstancePath, schema.additionalProperties, value[key]) && context.AddKey(key);
    if (!isAdditionalProperty)
      additionalProperties.push(key);
    return isAdditionalProperty;
  });
  return isAdditionalProperties || context.AddError({
    keyword: "additionalProperties",
    schemaPath,
    instancePath,
    params: { additionalProperties }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/allOf.mjs
function CheckAllOf(stack, context, schema, value) {
  const results = schema.allOf.reduce((result, schema2) => {
    const nextContext = new CheckContext();
    return CheckSchema(stack, nextContext, schema2, value) ? [...result, nextContext] : result;
  }, []);
  return guard_exports.IsEqual(results.length, schema.allOf.length) && context.Merge(results);
}
function ErrorAllOf(stack, context, schemaPath, instancePath, schema, value) {
  const failedContexts = [];
  const results = schema.allOf.reduce((result, schema2, index) => {
    const nextSchemaPath = `${schemaPath}/allOf/${index}`;
    const nextContext = new ErrorContext();
    const isSchema = ErrorSchema(stack, nextContext, nextSchemaPath, instancePath, schema2, value);
    if (!isSchema)
      failedContexts.push(nextContext);
    return isSchema ? [...result, nextContext] : result;
  }, []);
  const isAllOf = guard_exports.IsEqual(results.length, schema.allOf.length) && context.Merge(results);
  if (!isAllOf)
    failedContexts.forEach((failed2) => failed2.GetErrors().forEach((error) => context.AddError(error)));
  return isAllOf;
}

// ../pi/node_modules/typebox/build/schema/engine/anyOf.mjs
function CheckAnyOf(stack, context, schema, value) {
  const results = schema.anyOf.reduce((result, schema2) => {
    const nextContext = new CheckContext();
    return CheckSchema(stack, nextContext, schema2, value) ? [...result, nextContext] : result;
  }, []);
  return guard_exports.IsGreaterThan(results.length, 0) && context.Merge(results);
}
function ErrorAnyOf(stack, context, schemaPath, instancePath, schema, value) {
  const failedContexts = [];
  const results = schema.anyOf.reduce((result, schema2, index) => {
    const nextContext = new ErrorContext();
    const nextSchemaPath = `${schemaPath}/anyOf/${index}`;
    const isSchema = ErrorSchema(stack, nextContext, nextSchemaPath, instancePath, schema2, value);
    if (!isSchema)
      failedContexts.push(nextContext);
    return isSchema ? [...result, nextContext] : result;
  }, []);
  const isAnyOf = guard_exports.IsGreaterThan(results.length, 0) && context.Merge(results);
  if (!isAnyOf)
    failedContexts.forEach((failed2) => failed2.GetErrors().forEach((error) => context.AddError(error)));
  return isAnyOf || context.AddError({
    keyword: "anyOf",
    schemaPath,
    instancePath,
    params: {}
  });
}

// ../pi/node_modules/typebox/build/schema/engine/boolean.mjs
function CheckSchemaBoolean(_stack, _context, schema, _value) {
  return schema;
}
function ErrorSchemaBoolean(stack, context, schemaPath, instancePath, schema, value) {
  return CheckSchemaBoolean(stack, context, schema, value) || context.AddError({
    keyword: "boolean",
    schemaPath,
    instancePath,
    params: {}
  });
}

// ../pi/node_modules/typebox/build/schema/engine/const.mjs
function CheckConst(_stack, _context, schema, value) {
  return guard_exports.IsValueLike(schema.const) ? guard_exports.IsEqual(value, schema.const) : guard_exports.IsDeepEqual(value, schema.const);
}
function ErrorConst(stack, context, schemaPath, instancePath, schema, value) {
  return CheckConst(stack, context, schema, value) || context.AddError({
    keyword: "const",
    schemaPath,
    instancePath,
    params: { allowedValue: schema.const }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/contains.mjs
function IsValid2(schema) {
  return !(IsMinContains(schema) && guard_exports.IsEqual(schema.minContains, 0));
}
function CheckContains(stack, context, schema, value) {
  if (!IsValid2(schema))
    return true;
  return !guard_exports.IsEqual(value.length, 0) && guard_exports.SomeAll(value, (item, index) => {
    return CheckSchema(stack, context, schema.contains, item) && context.AddIndex(index);
  });
}
function ErrorContains(stack, context, schemaPath, instancePath, schema, value) {
  return CheckContains(stack, context, schema, value) || context.AddError({
    keyword: "contains",
    schemaPath,
    instancePath,
    params: { minContains: 1 }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/dependencies.mjs
function CheckDependencies(stack, context, schema, value) {
  const isLength = guard_exports.IsEqual(guard_exports.Keys(value).length, 0);
  const isEvery = guard_exports.Every(guard_exports.Entries(schema.dependencies), 0, ([key, schema2]) => {
    return !guard_exports.HasPropertyKey(value, key) || (guard_exports.IsArray(schema2) ? schema2.every((key2) => guard_exports.HasPropertyKey(value, key2)) : CheckSchema(stack, context, schema2, value));
  });
  return isLength || isEvery;
}
function ErrorDependencies(stack, context, schemaPath, instancePath, schema, value) {
  const isLength = guard_exports.IsEqual(guard_exports.Keys(value).length, 0);
  const isEvery = guard_exports.EveryAll(guard_exports.Entries(schema.dependencies), 0, ([key, schema2]) => {
    const nextSchemaPath = `${schemaPath}/dependencies/${key}`;
    return !guard_exports.HasPropertyKey(value, key) || (guard_exports.IsArray(schema2) ? schema2.every((dependency) => guard_exports.HasPropertyKey(value, dependency) || context.AddError({
      keyword: "dependencies",
      schemaPath,
      instancePath,
      params: { property: key, dependencies: schema2 }
    })) : ErrorSchema(stack, context, nextSchemaPath, instancePath, schema2, value));
  });
  return isLength || isEvery;
}

// ../pi/node_modules/typebox/build/schema/engine/dependentRequired.mjs
function CheckDependentRequired(_stack, _context, schema, value) {
  const isLength = guard_exports.IsEqual(guard_exports.Keys(value).length, 0);
  const isEvery = guard_exports.Every(guard_exports.Entries(schema.dependentRequired), 0, ([key, keys]) => {
    return !guard_exports.HasPropertyKey(value, key) || keys.every((key2) => guard_exports.HasPropertyKey(value, key2));
  });
  return isLength || isEvery;
}
function ErrorDependentRequired(_stack, context, schemaPath, instancePath, schema, value) {
  const isLength = guard_exports.IsEqual(guard_exports.Keys(value).length, 0);
  const isEveryEntry = guard_exports.EveryAll(guard_exports.Entries(schema.dependentRequired), 0, ([key, keys]) => {
    return !guard_exports.HasPropertyKey(value, key) || guard_exports.EveryAll(keys, 0, (dependency) => guard_exports.HasPropertyKey(value, dependency) || context.AddError({
      keyword: "dependentRequired",
      schemaPath,
      instancePath,
      params: { property: key, dependencies: keys }
    }));
  });
  return isLength || isEveryEntry;
}

// ../pi/node_modules/typebox/build/schema/engine/dependentSchemas.mjs
function CheckDependentSchemas(stack, context, schema, value) {
  const isLength = guard_exports.IsEqual(guard_exports.Keys(value).length, 0);
  const isEvery = guard_exports.Every(guard_exports.Entries(schema.dependentSchemas), 0, ([key, schema2]) => {
    return !guard_exports.HasPropertyKey(value, key) || CheckSchema(stack, context, schema2, value);
  });
  return isLength || isEvery;
}
function ErrorDependentSchemas(stack, context, schemaPath, instancePath, schema, value) {
  const isLength = guard_exports.IsEqual(guard_exports.Keys(value).length, 0);
  const isEvery = guard_exports.EveryAll(guard_exports.Entries(schema.dependentSchemas), 0, ([key, schema2]) => {
    const nextSchemaPath = `${schemaPath}/dependentSchemas/${key}`;
    return !guard_exports.HasPropertyKey(value, key) || ErrorSchema(stack, context, nextSchemaPath, instancePath, schema2, value);
  });
  return isLength || isEvery;
}

// ../pi/node_modules/typebox/build/schema/engine/dynamicRef.mjs
function CheckDynamicRef(stack, context, schema, value) {
  const target = stack.DynamicRef(schema) ?? false;
  return IsSchema(target) && CheckSchema(stack, context, target, value);
}
function ErrorDynamicRef(stack, context, _schemaPath, instancePath, schema, value) {
  const target = stack.DynamicRef(schema) ?? false;
  return IsSchema(target) && ErrorSchema(stack, context, "#", instancePath, target, value);
}

// ../pi/node_modules/typebox/build/schema/engine/enum.mjs
function CheckEnum(_stack, _context, schema, value) {
  return guard_exports.Some(schema.enum, (option) => guard_exports.IsValueLike(option) ? guard_exports.IsEqual(value, option) : guard_exports.IsDeepEqual(value, option));
}
function ErrorEnum(stack, context, schemaPath, instancePath, schema, value) {
  return CheckEnum(stack, context, schema, value) || context.AddError({
    keyword: "enum",
    schemaPath,
    instancePath,
    params: { allowedValues: schema.enum }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/exclusiveMaximum.mjs
function CheckExclusiveMaximum(_stack, _context, schema, value) {
  return guard_exports.IsLessThan(value, schema.exclusiveMaximum);
}
function ErrorExclusiveMaximum(stack, context, schemaPath, instancePath, schema, value) {
  return CheckExclusiveMaximum(stack, context, schema, value) || context.AddError({
    keyword: "exclusiveMaximum",
    schemaPath,
    instancePath,
    params: { comparison: "<", limit: schema.exclusiveMaximum }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/exclusiveMinimum.mjs
function CheckExclusiveMinimum(_stack, _context, schema, value) {
  return guard_exports.IsGreaterThan(value, schema.exclusiveMinimum);
}
function ErrorExclusiveMinimum(stack, context, schemaPath, instancePath, schema, value) {
  return CheckExclusiveMinimum(stack, context, schema, value) || context.AddError({
    keyword: "exclusiveMinimum",
    schemaPath,
    instancePath,
    params: { comparison: ">", limit: schema.exclusiveMinimum }
  });
}

// ../pi/node_modules/typebox/build/format/format.mjs
var format_exports = {};
__export(format_exports, {
  Clear: () => Clear,
  Entries: () => Entries2,
  Get: () => Get2,
  Has: () => Has,
  IsDate: () => IsDate2,
  IsDateTime: () => IsDateTime,
  IsDuration: () => IsDuration,
  IsEmail: () => IsEmail,
  IsHostname: () => IsHostname2,
  IsIPv4: () => IsIPv4,
  IsIPv6: () => IsIPv6,
  IsIdnEmail: () => IsIdnEmail,
  IsIdnHostname: () => IsIdnHostname2,
  IsIri: () => IsIri,
  IsIriReference: () => IsIriReference,
  IsJsonPointer: () => IsJsonPointer,
  IsJsonPointerUriFragment: () => IsJsonPointerUriFragment,
  IsRegex: () => IsRegex,
  IsRelativeJsonPointer: () => IsRelativeJsonPointer,
  IsTime: () => IsTime,
  IsUri: () => IsUri,
  IsUriReference: () => IsUriReference,
  IsUriTemplate: () => IsUriTemplate,
  IsUrl: () => IsUrl,
  IsUuid: () => IsUuid,
  Reset: () => Reset2,
  Set: () => Set3,
  Test: () => Test
});

// ../pi/node_modules/typebox/build/format/date.mjs
var DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
var DATE = /^(\d\d\d\d)-(\d\d)-(\d\d)$/;
function IsLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}
function IsDate2(value) {
  const matches = DATE.exec(value);
  if (!matches)
    return false;
  const year = +matches[1];
  const month = +matches[2];
  const day = +matches[3];
  return month >= 1 && month <= 12 && day >= 1 && day <= (month === 2 && IsLeapYear(year) ? 29 : DAYS[month]);
}

// ../pi/node_modules/typebox/build/format/time.mjs
var TIME = /^(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:([Zz])|([+-])(\d\d):(\d\d))?$/;
function IsTime(value, strictTimeZone = true) {
  const matches = TIME.exec(value);
  if (!matches)
    return false;
  if (strictTimeZone && !matches[4] && !matches[5])
    return false;
  const hr = +matches[1];
  const min = +matches[2];
  const sec = +matches[3];
  if (hr > 23 || min > 59 || sec > 60)
    return false;
  if (matches[5]) {
    const tzH2 = +matches[6];
    const tzM2 = +matches[7];
    if (tzH2 > 23 || tzM2 > 59)
      return false;
  }
  if (sec < 60)
    return true;
  const tzSign = matches[5] === "-" ? -1 : 1;
  const tzH = +(matches[6] || 0);
  const tzM = +(matches[7] || 0);
  const totalUtcMin = hr * 60 + min - tzSign * (tzH * 60 + tzM);
  return (totalUtcMin % 1440 + 1440) % 1440 === 1439;
}

// ../pi/node_modules/typebox/build/format/date_time.mjs
function IsDateTime(value) {
  const dateTime = value.split(/T/i);
  return dateTime.length === 2 && IsDate2(dateTime[0]) && IsTime(dateTime[1]);
}

// ../pi/node_modules/typebox/build/format/duration.mjs
var Duration = /^P((\d+Y(\d+M(\d+D)?)?|\d+M(\d+D)?|\d+D)(T(\d+H(\d+M(\d+S)?)?|\d+M(\d+S)?|\d+S))?|T(\d+H(\d+M(\d+S)?)?|\d+M(\d+S)?|\d+S)|\d+W)$/;
function IsDuration(value) {
  return Duration.test(value);
}

// ../pi/node_modules/typebox/build/format/email.mjs
var Email = /^(?:[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*|"(?:[^"\\]|\\[\x20-\x7e])*")@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[(?:IPv6:[a-f0-9:]+|(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3})\])$/i;
function IsEmail(value) {
  return Email.test(value);
}

// ../pi/node_modules/typebox/build/format/idna/pattern/pattern.mjs
var RE_RULE_HYPHEN_PLACEMENT = /^(?!-).*(?<!-)$/;
var RE_RULE_NOT_RESERVED_ACE = /^(?!..--)/;
var RE_ASCII_LDH = /^[a-zA-Z0-9-]*$/;
var RE_ASCII = new RegExp("^\\p{ASCII}*$", "u");
var RE_NON_ASCII = /[^\p{ASCII}]/u;
var RE_ASCII_DIGIT = /[0-9]/;
var RE_ARABIC_INDIC_DIGIT = /[\u{0660}-\u{0669}]/u;
var RE_EXT_ARABIC_INDIC_DIGIT = /[\u{06f0}-\u{06f9}]/u;
var RE_COMMON_SEPARATOR = /[\u{002e}\u{002c}\u{003a}\u{002f}]/u;
var RE_EUROPEAN_SEPARATOR = /[\u{002d}\u{002b}]/u;
var RE_MARK_NONSPACING = new RegExp("\\p{Mn}", "u");
var RE_MARK_SPACING_COMBINING = new RegExp("\\p{Mc}", "u");
var RE_MARK_ENCLOSING = new RegExp("\\p{Me}", "u");
var RE_COMBINING_MARK = /[\p{Mn}\p{Mc}\p{Me}]/u;
var RE_LETTER = new RegExp("\\p{L}", "u");
var RE_NUMBER_DECIMAL = new RegExp("\\p{Nd}", "u");
var RE_SCRIPT_GREEK = new RegExp("\\p{Script=Greek}", "u");
var RE_SCRIPT_HEBREW = new RegExp("\\p{Script=Hebrew}", "u");
var RE_SCRIPT_JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
var RE_SCRIPT_ARABIC_LETTER = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Mandaic}]/u;
var RE_VIRAMA = /[\u{094d}\u{09cd}\u{0a4d}\u{0acd}\u{0b4d}\u{0bcd}\u{0c4d}\u{0ccd}\u{0d3b}\u{0d3c}\u{0d4d}\u{0dca}\u{1b44}\u{1baa}\u{1bab}\u{a9c0}\u{11046}\u{1107f}\u{110b9}\u{11133}\u{11134}\u{111c0}\u{11235}\u{1134d}\u{11442}\u{114c2}\u{115bf}\u{1163f}\u{116b6}\u{11c3f}\u{11d44}\u{11d45}]/u;
var RE_RFC5892_DISALLOWED = /[\u{0640}\u{07fa}\u{302e}\u{302f}\u{3031}\u{3032}\u{3033}\u{3034}\u{3035}\u{303b}]/u;
var RE_CONTEXTO_EXCEPTIONS = /[\u{00b7}\u{0375}\u{05f3}\u{05f4}\u{200c}\u{200d}\u{30fb}]/u;
var RE_PVALID_EXCEPTIONS = /[\u{00df}\u{03c2}\u{06fd}\u{06fe}\u{0f0b}\u{3007}]/u;
var RE_EUROPEAN_NUMBER = new RegExp([
  RE_ASCII_DIGIT,
  RE_EXT_ARABIC_INDIC_DIGIT
].map((regexp) => regexp.source).join("|"), "u");
var RE_PERMITTED_CATEGORY = new RegExp([
  RE_LETTER,
  RE_EUROPEAN_SEPARATOR,
  RE_COMMON_SEPARATOR,
  RE_NUMBER_DECIMAL,
  RE_MARK_NONSPACING,
  RE_MARK_SPACING_COMBINING,
  RE_CONTEXTO_EXCEPTIONS,
  RE_PVALID_EXCEPTIONS
].map((regexp) => regexp.source).join("|"), "u");

// ../pi/node_modules/typebox/build/format/idna/label/ascii.mjs
function IsAsciiLabel(value) {
  return RE_RULE_HYPHEN_PLACEMENT.test(value) && RE_RULE_NOT_RESERVED_ACE.test(value) && RE_ASCII_LDH.test(value);
}

// ../pi/node_modules/typebox/build/format/idna/format/puny.mjs
var PUNYCODE_BASE = 36;
var PUNYCODE_TMIN = 1;
var PUNYCODE_TMAX = 26;
var PUNYCODE_SKEW = 38;
var PUNYCODE_DAMP = 700;
var PUNYCODE_INITIAL_BIAS = 72;
var PUNYCODE_INITIAL_N = 128;
function ThrowDontCare() {
  throw null;
}
function IsAcePrefixed(value) {
  return value.toLowerCase().startsWith("xn--");
}
function Adapt(delta, numPoints, firstTime) {
  delta = firstTime ? Math.floor(delta / PUNYCODE_DAMP) : delta >> 1;
  delta += Math.floor(delta / numPoints);
  let k = 0;
  while (delta > (PUNYCODE_BASE - PUNYCODE_TMIN) * PUNYCODE_TMAX >> 1) {
    delta = Math.floor(delta / (PUNYCODE_BASE - PUNYCODE_TMIN));
    k += PUNYCODE_BASE;
  }
  return k + Math.floor((PUNYCODE_BASE - PUNYCODE_TMIN + 1) * delta / (delta + PUNYCODE_SKEW));
}
function Decode(value) {
  const output = [];
  let n = PUNYCODE_INITIAL_N;
  let i2 = 0;
  let bias = PUNYCODE_INITIAL_BIAS;
  const delimIdx = value.lastIndexOf("-");
  if (delimIdx > 0) {
    for (let j = 0; j < delimIdx; j++) {
      const cp = value.charCodeAt(j);
      if (cp >= 128)
        ThrowDontCare();
      output.push(cp);
    }
  }
  let inIdx = delimIdx < 0 ? 0 : delimIdx + 1;
  while (inIdx < value.length) {
    const oldi = i2;
    let w = 1;
    let k = PUNYCODE_BASE;
    while (true) {
      if (inIdx >= value.length)
        ThrowDontCare();
      const ch = value.charCodeAt(inIdx++);
      let digit2;
      if (ch >= 97 && ch <= 122)
        digit2 = ch - 97;
      else if (ch >= 48 && ch <= 57)
        digit2 = ch - 48 + 26;
      else
        ThrowDontCare();
      i2 += digit2 * w;
      const t = k <= bias ? PUNYCODE_TMIN : k >= bias + PUNYCODE_TMAX ? PUNYCODE_TMAX : k - bias;
      if (digit2 < t)
        break;
      w *= PUNYCODE_BASE - t;
      k += PUNYCODE_BASE;
    }
    const outLen = output.length + 1;
    bias = Adapt(i2 - oldi, outLen, oldi === 0);
    n += Math.floor(i2 / outLen);
    i2 %= outLen;
    output.splice(i2, 0, n);
    i2++;
  }
  return String.fromCodePoint(...output);
}
function DigitToChar(digit2) {
  return digit2 < 26 ? String.fromCharCode(digit2 + 97) : String.fromCharCode(digit2 - 26 + 48);
}
var RE_REPLACE_NON_ASCII = new RegExp(RE_NON_ASCII.source, "gu");
function Encode(input) {
  const basic = input.replace(RE_REPLACE_NON_ASCII, "");
  const basicLength = basic.length;
  const result = basicLength > 0 ? [basic, "-"] : [];
  const codePoints2 = Array.from(input, (char) => char.codePointAt(0));
  let n = PUNYCODE_INITIAL_N;
  let delta = 0;
  let bias = PUNYCODE_INITIAL_BIAS;
  let handledCPCount = basicLength;
  while (handledCPCount < codePoints2.length) {
    let m = Infinity;
    for (const cp of codePoints2) {
      if (cp >= n && cp < m)
        m = cp;
    }
    delta += (m - n) * (handledCPCount + 1);
    n = m;
    for (const cp of codePoints2) {
      if (cp < n)
        delta++;
      if (cp === n) {
        let q = delta;
        for (let k = PUNYCODE_BASE; ; k += PUNYCODE_BASE) {
          const t = k <= bias ? PUNYCODE_TMIN : k >= bias + PUNYCODE_TMAX ? PUNYCODE_TMAX : k - bias;
          if (q < t)
            break;
          const digit2 = t + (q - t) % (PUNYCODE_BASE - t);
          result.push(DigitToChar(digit2));
          q = Math.floor((q - t) / (PUNYCODE_BASE - t));
        }
        result.push(DigitToChar(q));
        bias = Adapt(delta, handledCPCount + 1, handledCPCount === basicLength);
        delta = 0;
        handledCPCount++;
      }
    }
    delta++;
    n++;
  }
  return result.join("");
}

// ../pi/node_modules/typebox/build/format/idna/format/bidi.mjs
var RE_RTL_ALLOWED = /^(?:R|AL|AN|EN|ES|CS|ET|ON|BN|NSM)$/;
var RE_LTR_ALLOWED = /^(?:L|EN|ES|CS|ET|ON|BN|NSM)$/;
var RE_RTL_CLASSES = /^(?:R|AL|AN)$/;
function HasBidiChars(value) {
  if (IsAcePrefixed(value)) {
    try {
      return HasRightToLeftCharacters(Decode(value.slice(4).toLowerCase()));
    } catch {
      return false;
    }
  }
  return HasRightToLeftCharacters(value);
}
function GetBidiClass(codePoint) {
  const char = String.fromCodePoint(codePoint);
  return RE_EUROPEAN_NUMBER.test(char) ? "EN" : RE_ARABIC_INDIC_DIGIT.test(char) ? "AN" : (
    // Pattern.RE_EUROPEAN_SEPARATOR.test(char) ? 'ES' : // (no-spec-coverage)
    // Pattern.RE_COMMON_SEPARATOR.test(char) ? 'CS' : // (no-spec-coverage)
    RE_MARK_NONSPACING.test(char) ? "NSM" : RE_SCRIPT_HEBREW.test(char) ? "R" : RE_SCRIPT_ARABIC_LETTER.test(char) ? "AL" : RE_LETTER.test(char) ? "L" : "ON"
  );
}
function HasRightToLeftCharacters(value) {
  for (const ch of value)
    if (RE_RTL_CLASSES.test(GetBidiClass(ch.codePointAt(0))))
      return true;
  return false;
}
function SatisfiesBidiRule(value) {
  let isRtl = false;
  let allowed2 = RE_LTR_ALLOWED;
  let sawEN = false;
  let sawAN = false;
  let isFirst = true;
  for (const ch of value) {
    const bidiClass = GetBidiClass(ch.codePointAt(0));
    if (isFirst) {
      if (bidiClass !== "L" && bidiClass !== "R" && bidiClass !== "AL")
        return false;
      isRtl = bidiClass === "R" || bidiClass === "AL";
      allowed2 = isRtl ? RE_RTL_ALLOWED : RE_LTR_ALLOWED;
      isFirst = false;
    }
    if (!allowed2.test(bidiClass))
      return false;
    if (bidiClass === "EN")
      sawEN = true;
    else if (bidiClass === "AN")
      sawAN = true;
  }
  if (isRtl && sawEN && sawAN)
    return false;
  return true;
}

// ../pi/node_modules/typebox/build/format/idna/label/unicode.mjs
function ExceedsMaxALabelLength(value) {
  return RE_NON_ASCII.test(value) && Encode(value).length + 4 > 63;
}
function HasInvalidHyphens(chars) {
  if (chars[0] === "-" || chars[chars.length - 1] === "-")
    return true;
  return chars.slice(2).join("").startsWith("--");
}
function IsUnicodeLabel(value) {
  if (ExceedsMaxALabelLength(value))
    return false;
  if (HasRightToLeftCharacters(value) && !SatisfiesBidiRule(value))
    return false;
  const chars = [...value];
  const codePoints2 = chars.map((c) => c.codePointAt(0));
  const length = codePoints2.length;
  if (HasInvalidHyphens(chars))
    return false;
  if (RE_COMBINING_MARK.test(chars[0]))
    return false;
  let hasJapanese = false;
  for (let i2 = 0; i2 < length; i2++) {
    const codePoint = codePoints2[i2];
    const char = chars[i2];
    if (RE_RFC5892_DISALLOWED.test(char))
      return false;
    if (!RE_PERMITTED_CATEGORY.test(char))
      return false;
    if (RE_SCRIPT_JAPANESE.test(char))
      hasJapanese = true;
    const prev = codePoints2[i2 - 1], next = codePoints2[i2 + 1];
    switch (codePoint) {
      case 183:
        if (prev !== 108 || next !== 108)
          return false;
        break;
      // MIDDLE DOT (Catalan)
      case 885:
        if (!next || !RE_SCRIPT_GREEK.test(chars[i2 + 1]))
          return false;
        break;
      // Greek KERAIA
      case 1523:
      case 1524:
        if (!prev || !RE_SCRIPT_HEBREW.test(chars[i2 - 1]))
          return false;
        break;
      // Hebrew GERESH
      case 8204:
        if (!prev || prev < 128 && !RE_VIRAMA.test(chars[i2 - 1]))
          return false;
        break;
      case 8205:
        if (!prev || !RE_VIRAMA.test(chars[i2 - 1]))
          return false;
        break;
      case 12539:
        break;
    }
  }
  if (value.includes("\u30FB") && !hasJapanese)
    return false;
  return true;
}

// ../pi/node_modules/typebox/build/format/idna/label/puny.mjs
function IsPunyLabel(value) {
  if (!IsAcePrefixed(value))
    return false;
  try {
    const body2 = value.slice(4).toLowerCase();
    if (body2.lastIndexOf("-") === 0)
      return false;
    const decoded = Decode(body2);
    if (!RE_NON_ASCII.test(decoded))
      return false;
    return IsUnicodeLabel(decoded);
  } catch {
    return false;
  }
}

// ../pi/node_modules/typebox/build/format/idna/hostname.mjs
function IsValidLabelLength(value) {
  return value.length > 0 && value.length <= 63;
}
function IsLabel(value) {
  return IsValidLabelLength(value) && (IsPunyLabel(value) || IsAsciiLabel(value));
}
function IsHostname(value) {
  if (value.length === 0 || value.length > 253)
    return false;
  if (value.charCodeAt(value.length - 1) === 46)
    return false;
  return value.split(".").every((label) => IsLabel(label));
}

// ../pi/node_modules/typebox/build/format/idna/idn-hostname.mjs
function IsValidLabelLength2(value) {
  return value.length > 0 && value.length <= 63;
}
function IsLabel2(value) {
  return IsValidLabelLength2(value) && (IsPunyLabel(value) || IsUnicodeLabel(value));
}
function NormalizeHostname(value) {
  return value.replace(/[\uff01-\uff5e]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 65248)).normalize("NFC").replace(/[\u00ad\u034f\u180b-\u180d\u200b\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, "").replace(/[\u002E\u3002\uFF0E\uFF61]/g, ".");
}
function IsIdnHostname(value) {
  if (value.length === 0 || value.includes(" "))
    return false;
  const normalized = NormalizeHostname(value);
  if (normalized.length > 253)
    return false;
  const labels = normalized.split(".");
  const hasBidiChars = labels.some((label) => HasBidiChars(label));
  return labels.every((label) => IsLabel2(label) && (!hasBidiChars || SatisfiesBidiRule(label)));
}

// ../pi/node_modules/typebox/build/format/hostname.mjs
function IsHostname2(value) {
  return IsHostname(value);
}

// ../pi/node_modules/typebox/build/format/idn_email.mjs
var IdnEmail = /^(?:[A-Za-z0-9!#$%&'*+\/=?^_`{|}~\u{0080}-\u{10FFFF}-]+(?:\.[A-Za-z0-9!#$%&'*+\/=?^_`{|}~\u{0080}-\u{10FFFF}-]+)*|"(?:[^"\\]|\\.)*")@[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62})(?<!-)(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62})(?<!-))*$/iu;
function IsIdnEmail(value) {
  return IdnEmail.test(value.normalize("NFC"));
}

// ../pi/node_modules/typebox/build/format/idn_hostname.mjs
function IsIdnHostname2(value) {
  return IsIdnHostname(value);
}

// ../pi/node_modules/typebox/build/format/ipv4.mjs
var IPv4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
function IsIPv4(value) {
  return IPv4.test(value);
}

// ../pi/node_modules/typebox/build/format/ipv6.mjs
var IPv6 = /^(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:)?[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)$/i;
function IsIPv6(value) {
  return IPv6.test(value);
}

// ../pi/node_modules/typebox/build/format/iri_reference.mjs
var InvalidIriChars = /[\x00-\x20\x7F\\]|%(?![0-9a-fA-F]{2})/;
var MalformedScheme = /^[a-zA-Z][a-zA-Z0-9+\-.]*\/\//;
function IsIriReference(value) {
  return !InvalidIriChars.test(value) && !MalformedScheme.test(value) && URL.canParse(value, "http://example.com");
}

// ../pi/node_modules/typebox/build/format/iri.mjs
var IpvFutureMatchMaxLength = 2048;
var IpvFutureMatch = /\[[vV][0-9a-fA-F]+\.[^\]]+\]/;
var InvalidIriChars2 = /[\x00-\x20<>\^`{|}\\]/;
var InvalidPercentEncoding = /%(?![0-9a-fA-F]{2})/;
function NarrowIpvFuture(value) {
  return value.length < IpvFutureMatchMaxLength ? value.replace(IpvFutureMatch, "[::1]") : value;
}
function IsIri(value) {
  if (InvalidIriChars2.test(value))
    return false;
  if (InvalidPercentEncoding.test(value))
    return false;
  return URL.canParse(NarrowIpvFuture(value));
}

// ../pi/node_modules/typebox/build/format/json_pointer_uri_fragment.mjs
var JsonPointerUriFragment = /^#(?:\/(?:[a-z0-9_\-.!$&'()*+,;:=@]|%[0-9a-f]{2}|~0|~1)*)*$/i;
function IsJsonPointerUriFragment(value) {
  return JsonPointerUriFragment.test(value);
}

// ../pi/node_modules/typebox/build/format/json_pointer.mjs
var JsonPointer = /^(?:\/(?:[^~/]|~0|~1)*)*$/;
function IsJsonPointer(value) {
  return JsonPointer.test(value);
}

// ../pi/node_modules/typebox/build/format/regex.mjs
function IsRegex(value) {
  try {
    new RegExp(value, "u");
    return true;
  } catch {
    return false;
  }
}

// ../pi/node_modules/typebox/build/format/relative_json_pointer.mjs
var RelativeJsonPointer = /^(?:0|[1-9][0-9]*)(?:#|(?:\/(?:[^~/]|~0|~1)*)*)$/;
function IsRelativeJsonPointer(value) {
  return RelativeJsonPointer.test(value);
}

// ../pi/node_modules/typebox/build/format/uri_reference.mjs
var UriReference = /^(?:[a-z][a-z0-9+\-.]*:(?:\/\/(?:(?:[-a-z0-9._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:[\da-f]{1,4}:){6}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|::(?:[\da-f]{1,4}:){5}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:[\da-f]{1,4})?::(?:[\da-f]{1,4}:){4}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,1}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){3}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,2}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){2}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,3}[\da-f]{1,4})?::[\da-f]{1,4}:(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,4}[\da-f]{1,4})?::(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})?::[\da-f]{1,4}|(?:(?:[\da-f]{1,4}:){0,6}[\da-f]{1,4})?::)|v[0-9a-f]+\.[-a-z0-9._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|(?:[-a-z0-9._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:\/\/(?:(?:[-a-z0-9._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:[\da-f]{1,4}:){6}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|::(?:[\da-f]{1,4}:){5}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:[\da-f]{1,4})?::(?:[\da-f]{1,4}:){4}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,1}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){3}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,2}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){2}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,3}[\da-f]{1,4})?::[\da-f]{1,4}:(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,4}[\da-f]{1,4})?::(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})?::[\da-f]{1,4}|(?:(?:[\da-f]{1,4}:){0,6}[\da-f]{1,4})?::)|v[0-9a-f]+\.[-a-z0-9._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|(?:[-a-z0-9._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[-a-z0-9._~!$&'()*+,;=@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?)(?:\?(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i;
function IsUriReference(value) {
  return UriReference.test(value);
}

// ../pi/node_modules/typebox/build/format/uri_template.mjs
var UriTemplate = /^(?:(?:[^\x00-\x20"<>%\\^`{|}\x7f]|%[0-9a-f]{2})|\{[+#./;?&=,!@|]?(?:[a-z0-9_]|%[0-9a-f]{2})+(?:\.(?:[a-z0-9_]|%[0-9a-f]{2})+)*(?::[1-9]\d{0,3}|\*)?(?:,(?:[a-z0-9_]|%[0-9a-f]{2})+(?:\.(?:[a-z0-9_]|%[0-9a-f]{2})+)*(?::[1-9]\d{0,3}|\*)?)*\})*$/i;
function IsUriTemplate(value) {
  return UriTemplate.test(value);
}

// ../pi/node_modules/typebox/build/format/uri.mjs
var Uri = /^[a-z][a-z0-9+\-.]*:(?:\/\/(?:(?:[-a-z0-9._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:[\da-f]{1,4}:){6}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|::(?:[\da-f]{1,4}:){5}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:[\da-f]{1,4})?::(?:[\da-f]{1,4}:){4}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,1}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){3}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,2}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){2}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,3}[\da-f]{1,4})?::[\da-f]{1,4}:(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,4}[\da-f]{1,4})?::(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})?::[\da-f]{1,4}|(?:(?:[\da-f]{1,4}:){0,6}[\da-f]{1,4})?::)|v[0-9a-f]+\.[-a-z0-9._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|(?:[-a-z0-9._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?(?:\?(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i;
function IsUri(value) {
  return Uri.test(value);
}

// ../pi/node_modules/typebox/build/format/url.mjs
function IsUrl(value) {
  return URL.canParse(value);
}

// ../pi/node_modules/typebox/build/format/uuid.mjs
var Uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function IsUuid(value) {
  return Uuid.test(value);
}

// ../pi/node_modules/typebox/build/format/_registry.mjs
var formats = /* @__PURE__ */ new Map();
function Clear() {
  formats.clear();
}
function Entries2() {
  return [...formats.entries()];
}
function Set3(format, check) {
  formats.set(format, check);
}
function Has(format) {
  return formats.has(format);
}
function Get2(format) {
  return formats.get(format);
}
function Test(format, value) {
  return formats.get(format)?.(value) ?? true;
}
function Reset2() {
  Clear();
  formats.set("date-time", IsDateTime);
  formats.set("date", IsDate2);
  formats.set("duration", IsDuration);
  formats.set("email", IsEmail);
  formats.set("hostname", IsHostname2);
  formats.set("idn-email", IsIdnEmail);
  formats.set("idn-hostname", IsIdnHostname2);
  formats.set("ipv4", IsIPv4);
  formats.set("ipv6", IsIPv6);
  formats.set("iri-reference", IsIriReference);
  formats.set("iri", IsIri);
  formats.set("json-pointer-uri-fragment", IsJsonPointerUriFragment);
  formats.set("json-pointer", IsJsonPointer);
  formats.set("regex", IsRegex);
  formats.set("relative-json-pointer", IsRelativeJsonPointer);
  formats.set("time", IsTime);
  formats.set("uri-reference", IsUriReference);
  formats.set("uri-template", IsUriTemplate);
  formats.set("uri", IsUri);
  formats.set("url", IsUrl);
  formats.set("uuid", IsUuid);
}
Reset2();

// ../pi/node_modules/typebox/build/schema/engine/format.mjs
function CheckFormat(_stack, _context, schema, value) {
  return format_exports.Test(schema.format, value);
}
function ErrorFormat(stack, context, schemaPath, instancePath, schema, value) {
  return CheckFormat(stack, context, schema, value) || context.AddError({
    keyword: "format",
    schemaPath,
    instancePath,
    params: { format: schema.format }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/if.mjs
function CheckIf(stack, context, schema, value) {
  const thenSchema = IsThen(schema) ? schema.then : true;
  const elseSchema = IsElse(schema) ? schema.else : true;
  return CheckSchema(stack, context, schema.if, value) ? CheckSchema(stack, context, thenSchema, value) : CheckSchema(stack, context, elseSchema, value);
}
function ErrorIf(stack, context, schemaPath, instancePath, schema, value) {
  const thenSchema = IsThen(schema) ? schema.then : true;
  const elseSchema = IsElse(schema) ? schema.else : true;
  const trueContext = new ErrorContext();
  const isIf = ErrorSchema(stack, trueContext, `${schemaPath}/if`, instancePath, schema.if, value) ? ErrorSchema(stack, trueContext, `${schemaPath}/then`, instancePath, thenSchema, value) || context.AddError({
    keyword: "if",
    schemaPath,
    instancePath,
    params: { failingKeyword: "then" }
  }) : ErrorSchema(stack, context, `${schemaPath}/else`, instancePath, elseSchema, value) || context.AddError({
    keyword: "if",
    schemaPath,
    instancePath,
    params: { failingKeyword: "else" }
  });
  if (isIf)
    context.Merge([trueContext]);
  return isIf;
}

// ../pi/node_modules/typebox/build/schema/engine/items.mjs
function CheckItemsSized(stack, context, schema, value) {
  return guard_exports.Every(schema.items, 0, (schema2, index) => {
    return guard_exports.IsLessEqualThan(value.length, index) || CheckSchemaPushStack(stack, context, schema2, value[index]) && context.AddIndex(index);
  });
}
function ErrorItemsSized(stack, context, schemaPath, instancePath, schema, value) {
  return guard_exports.EveryAll(schema.items, 0, (schema2, index) => {
    const nextSchemaPath = `${schemaPath}/items/${index}`;
    const nextInstancePath = `${instancePath}/${index}`;
    return guard_exports.IsLessEqualThan(value.length, index) || ErrorSchemaPushStack(stack, context, nextSchemaPath, nextInstancePath, schema2, value[index]) && context.AddIndex(index);
  });
}
function CheckItemsUnsized(stack, context, schema, value) {
  const offset = IsPrefixItems(schema) ? schema.prefixItems.length : 0;
  return guard_exports.Every(value, offset, (element, index) => {
    return CheckSchemaPushStack(stack, context, schema.items, element) && context.AddIndex(index);
  });
}
function ErrorItemsUnsized(stack, context, schemaPath, instancePath, schema, value) {
  const offset = IsPrefixItems(schema) ? schema.prefixItems.length : 0;
  return guard_exports.EveryAll(value, offset, (element, index) => {
    const nextSchemaPath = `${schemaPath}/items`;
    const nextInstancePath = `${instancePath}/${index}`;
    return ErrorSchemaPushStack(stack, context, nextSchemaPath, nextInstancePath, schema.items, element) && context.AddIndex(index);
  });
}
function CheckItems(stack, context, schema, value) {
  return IsItemsSized(schema) ? CheckItemsSized(stack, context, schema, value) : CheckItemsUnsized(stack, context, schema, value);
}
function ErrorItems(stack, context, schemaPath, instancePath, schema, value) {
  return IsItemsSized(schema) ? ErrorItemsSized(stack, context, schemaPath, instancePath, schema, value) : ErrorItemsUnsized(stack, context, schemaPath, instancePath, schema, value);
}

// ../pi/node_modules/typebox/build/schema/engine/maxContains.mjs
function IsValid3(schema) {
  return IsContains(schema);
}
function CheckMaxContains(stack, context, schema, value) {
  if (!IsValid3(schema))
    return true;
  const count = guard_exports.Counted(value, (item) => CheckSchema(stack, context, schema.contains, item));
  return guard_exports.IsLessEqualThan(count, schema.maxContains);
}
function ErrorMaxContains(stack, context, schemaPath, instancePath, schema, value) {
  const minContains = IsMinContains(schema) ? schema.minContains : 1;
  return CheckMaxContains(stack, context, schema, value) || context.AddError({
    keyword: "contains",
    schemaPath,
    instancePath,
    params: { minContains, maxContains: schema.maxContains }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/maximum.mjs
function CheckMaximum(_stack, _context, schema, value) {
  return guard_exports.IsLessEqualThan(value, schema.maximum);
}
function ErrorMaximum(stack, context, schemaPath, instancePath, schema, value) {
  return CheckMaximum(stack, context, schema, value) || context.AddError({
    keyword: "maximum",
    schemaPath,
    instancePath,
    params: { comparison: "<=", limit: schema.maximum }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/maxItems.mjs
function CheckMaxItems(_stack, _context, schema, value) {
  return guard_exports.IsLessEqualThan(value.length, schema.maxItems);
}
function ErrorMaxItems(stack, context, schemaPath, instancePath, schema, value) {
  return CheckMaxItems(stack, context, schema, value) || context.AddError({
    keyword: "maxItems",
    schemaPath,
    instancePath,
    params: { limit: schema.maxItems }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/maxLength.mjs
function CheckMaxLength(_stack, _context, schema, value) {
  return guard_exports.IsMaxLength(value, schema.maxLength);
}
function ErrorMaxLength(stack, context, schemaPath, instancePath, schema, value) {
  return CheckMaxLength(stack, context, schema, value) || context.AddError({
    keyword: "maxLength",
    schemaPath,
    instancePath,
    params: { limit: schema.maxLength }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/maxProperties.mjs
function CheckMaxProperties(_stack, _context, schema, value) {
  return guard_exports.IsLessEqualThan(guard_exports.Keys(value).length, schema.maxProperties);
}
function ErrorMaxProperties(stack, context, schemaPath, instancePath, schema, value) {
  return CheckMaxProperties(stack, context, schema, value) || context.AddError({
    keyword: "maxProperties",
    schemaPath,
    instancePath,
    params: { limit: schema.maxProperties }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/minContains.mjs
function IsValid4(schema) {
  return IsContains(schema);
}
function CheckMinContains(stack, context, schema, value) {
  if (!IsValid4(schema))
    return true;
  const count = guard_exports.Counted(value, (item, index) => CheckSchema(stack, context, schema.contains, item) && context.AddIndex(index));
  return guard_exports.IsGreaterEqualThan(count, schema.minContains);
}
function ErrorMinContains(stack, context, schemaPath, instancePath, schema, value) {
  return CheckMinContains(stack, context, schema, value) || context.AddError({
    keyword: "contains",
    schemaPath,
    instancePath,
    params: { minContains: schema.minContains }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/minimum.mjs
function CheckMinimum(_stack, _context, schema, value) {
  return guard_exports.IsGreaterEqualThan(value, schema.minimum);
}
function ErrorMinimum(stack, context, schemaPath, instancePath, schema, value) {
  return CheckMinimum(stack, context, schema, value) || context.AddError({
    keyword: "minimum",
    schemaPath,
    instancePath,
    params: { comparison: ">=", limit: schema.minimum }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/minItems.mjs
function CheckMinItems(_stack, _context, schema, value) {
  return guard_exports.IsGreaterEqualThan(value.length, schema.minItems);
}
function ErrorMinItems(stack, context, schemaPath, instancePath, schema, value) {
  return CheckMinItems(stack, context, schema, value) || context.AddError({
    keyword: "minItems",
    schemaPath,
    instancePath,
    params: { limit: schema.minItems }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/minLength.mjs
function CheckMinLength(_stack, _context, schema, value) {
  return guard_exports.IsMinLength(value, schema.minLength);
}
function ErrorMinLength(stack, context, schemaPath, instancePath, schema, value) {
  return CheckMinLength(stack, context, schema, value) || context.AddError({
    keyword: "minLength",
    schemaPath,
    instancePath,
    params: { limit: schema.minLength }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/minProperties.mjs
function CheckMinProperties(_stack, _context, schema, value) {
  return guard_exports.IsGreaterEqualThan(guard_exports.Keys(value).length, schema.minProperties);
}
function ErrorMinProperties(stack, context, schemaPath, instancePath, schema, value) {
  return CheckMinProperties(stack, context, schema, value) || context.AddError({
    keyword: "minProperties",
    schemaPath,
    instancePath,
    params: { limit: schema.minProperties }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/multipleOf.mjs
function CheckMultipleOf(_stack, _context, schema, value) {
  return guard_exports.IsMultipleOf(value, schema.multipleOf);
}
function ErrorMultipleOf(stack, context, schemaPath, instancePath, schema, value) {
  return CheckMultipleOf(stack, context, schema, value) || context.AddError({
    keyword: "multipleOf",
    schemaPath,
    instancePath,
    params: { multipleOf: schema.multipleOf }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/not.mjs
function CheckNot(stack, context, schema, value) {
  const nextContext = new CheckContext();
  const isSchema = !CheckSchema(stack, nextContext, schema.not, value);
  const isNot = isSchema && context.Merge([nextContext]);
  return isNot;
}
function ErrorNot(stack, context, schemaPath, instancePath, schema, value) {
  return CheckNot(stack, context, schema, value) || context.AddError({
    keyword: "not",
    schemaPath,
    instancePath,
    params: {}
  });
}

// ../pi/node_modules/typebox/build/schema/engine/oneOf.mjs
function CheckOneOf(stack, context, schema, value) {
  const passedContexts = schema.oneOf.reduce((result, schema2) => {
    const nextContext = new CheckContext();
    return CheckSchema(stack, nextContext, schema2, value) ? [...result, nextContext] : result;
  }, []);
  return guard_exports.IsEqual(passedContexts.length, 1) && context.Merge(passedContexts);
}
function ErrorOneOf(stack, context, schemaPath, instancePath, schema, value) {
  const failedContexts = [];
  const passingSchemas = [];
  const passedContexts = schema.oneOf.reduce((result, schema2, index) => {
    const nextContext = new ErrorContext();
    const nextSchemaPath = `${schemaPath}/oneOf/${index}`;
    const isSchema = ErrorSchema(stack, nextContext, nextSchemaPath, instancePath, schema2, value);
    if (isSchema)
      passingSchemas.push(index);
    if (!isSchema)
      failedContexts.push(nextContext);
    return isSchema ? [...result, nextContext] : result;
  }, []);
  const isOneOf = guard_exports.IsEqual(passedContexts.length, 1) && context.Merge(passedContexts);
  if (!isOneOf && guard_exports.IsEqual(passingSchemas.length, 0))
    failedContexts.forEach((failed2) => failed2.GetErrors().forEach((error) => context.AddError(error)));
  return isOneOf || context.AddError({
    keyword: "oneOf",
    schemaPath,
    instancePath,
    params: { passingSchemas }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/pattern.mjs
function CheckPattern(_stack, _context, schema, value) {
  const regexp = guard_exports.IsString(schema.pattern) ? UnicodeRegExp(schema.pattern) : schema.pattern;
  return regexp.test(value);
}
function ErrorPattern(stack, context, schemaPath, instancePath, schema, value) {
  return CheckPattern(stack, context, schema, value) || context.AddError({
    keyword: "pattern",
    schemaPath,
    instancePath,
    params: { pattern: schema.pattern }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/patternProperties.mjs
function CheckPatternProperties(stack, context, schema, value) {
  return guard_exports.Every(guard_exports.Entries(schema.patternProperties), 0, ([pattern, schema2]) => {
    const regexp = UnicodeRegExp(pattern);
    return guard_exports.Every(guard_exports.Entries(value), 0, ([key, prop]) => {
      return !regexp.test(key) || CheckSchemaPushStack(stack, context, schema2, prop) && context.AddKey(key);
    });
  });
}
function ErrorPatternProperties(stack, context, schemaPath, instancePath, schema, value) {
  return guard_exports.EveryAll(guard_exports.Entries(schema.patternProperties), 0, ([pattern, schema2]) => {
    const nextSchemaPath = `${schemaPath}/patternProperties/${pattern}`;
    const regexp = UnicodeRegExp(pattern);
    return guard_exports.EveryAll(guard_exports.Entries(value), 0, ([key, value2]) => {
      const nextInstancePath = `${instancePath}/${key}`;
      const notKey = !regexp.test(key);
      return notKey || ErrorSchemaPushStack(stack, context, nextSchemaPath, nextInstancePath, schema2, value2) && context.AddKey(key);
    });
  });
}

// ../pi/node_modules/typebox/build/schema/engine/prefixItems.mjs
function CheckPrefixItems(stack, context, schema, value) {
  return guard_exports.IsEqual(value.length, 0) || guard_exports.Every(schema.prefixItems, 0, (schema2, index) => {
    return guard_exports.IsLessEqualThan(value.length, index) || CheckSchemaPushStack(stack, context, schema2, value[index]) && context.AddIndex(index);
  });
}
function ErrorPrefixItems(stack, context, schemaPath, instancePath, schema, value) {
  return guard_exports.IsEqual(value.length, 0) || guard_exports.EveryAll(schema.prefixItems, 0, (schema2, index) => {
    const nextSchemaPath = `${schemaPath}/prefixItems/${index}`;
    const nextInstancePath = `${instancePath}/${index}`;
    return guard_exports.IsLessEqualThan(value.length, index) || ErrorSchemaPushStack(stack, context, nextSchemaPath, nextInstancePath, schema2, value[index]) && context.AddIndex(index);
  });
}

// ../pi/node_modules/typebox/build/schema/engine/_exact_optional.mjs
function IsExactOptional(required, key) {
  return required.includes(key) || settings_exports.Get().exactOptionalPropertyTypes;
}
function InexactOptionalCheck(value, key) {
  return guard_exports.IsUndefined(value[key]);
}

// ../pi/node_modules/typebox/build/schema/engine/properties.mjs
function CheckProperties(stack, context, schema, value) {
  const required = IsRequired(schema) ? schema.required : [];
  const isProperties = guard_exports.Every(guard_exports.Entries(schema.properties), 0, ([key, schema2]) => {
    const isProperty = !guard_exports.HasPropertyKey(value, key) || CheckSchemaPushStack(stack, context, schema2, value[key]) && context.AddKey(key);
    return IsExactOptional(required, key) ? isProperty : InexactOptionalCheck(value, key) || isProperty;
  });
  return isProperties;
}
function ErrorProperties(stack, context, schemaPath, instancePath, schema, value) {
  const required = IsRequired(schema) ? schema.required : [];
  const isProperties = guard_exports.EveryAll(guard_exports.Entries(schema.properties), 0, ([key, schema2]) => {
    const nextSchemaPath = `${schemaPath}/properties/${key}`;
    const nextInstancePath = `${instancePath}/${key}`;
    const isProperty = () => !guard_exports.HasPropertyKey(value, key) || ErrorSchemaPushStack(stack, context, nextSchemaPath, nextInstancePath, schema2, value[key]) && context.AddKey(key);
    return IsExactOptional(required, key) ? isProperty() : InexactOptionalCheck(value, key) || isProperty();
  });
  return isProperties;
}

// ../pi/node_modules/typebox/build/schema/engine/propertyNames.mjs
function CheckPropertyNames(stack, context, schema, value) {
  return guard_exports.Every(guard_exports.Keys(value), 0, (key, _index) => CheckSchema(stack, context, schema.propertyNames, key));
}
function ErrorPropertyNames(stack, context, schemaPath, instancePath, schema, value) {
  const propertyNames = [];
  const isPropertyNames = guard_exports.EveryAll(guard_exports.Keys(value), 0, (key, _index) => {
    const nextInstancePath = `${instancePath}/${key}`;
    const nextSchemaPath = `${schemaPath}/propertyNames`;
    const isPropertyName = ErrorSchema(stack, context, nextSchemaPath, nextInstancePath, schema.propertyNames, key);
    if (!isPropertyName)
      propertyNames.push(key);
    return isPropertyName;
  });
  return isPropertyNames || context.AddError({
    keyword: "propertyNames",
    schemaPath,
    instancePath,
    params: { propertyNames }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/recursiveRef.mjs
function CheckRecursiveRef(stack, context, schema, value) {
  const target = stack.RecursiveRef(schema) ?? false;
  return IsSchema(target) && CheckSchema(stack, context, target, value);
}
function ErrorRecursiveRef(stack, context, _schemaPath, instancePath, schema, value) {
  const target = stack.RecursiveRef(schema) ?? false;
  return IsSchema(target) && ErrorSchema(stack, context, "#", instancePath, target, value);
}

// ../pi/node_modules/typebox/build/schema/engine/ref.mjs
function CheckRef(stack, context, schema, value) {
  const target = stack.Ref(schema) ?? false;
  const nextContext = new CheckContext();
  const result = IsSchema(target) && CheckSchema(stack, nextContext, target, value);
  if (result)
    context.Merge([nextContext]);
  return result;
}
function ErrorRef(stack, context, _schemaPath, instancePath, schema, value) {
  const target = stack.Ref(schema) ?? false;
  const nextContext = new ErrorContext();
  const result = IsSchema(target) && ErrorSchema(stack, nextContext, "#", instancePath, target, value);
  if (result)
    context.Merge([nextContext]);
  if (!result)
    nextContext.GetErrors().forEach((error) => context.AddError(error));
  return result;
}

// ../pi/node_modules/typebox/build/schema/engine/required.mjs
function CheckRequired(_stack, _context, schema, value) {
  return guard_exports.Every(schema.required, 0, (key) => guard_exports.HasPropertyKey(value, key));
}
function ErrorRequired(_stack, context, schemaPath, instancePath, schema, value) {
  const requiredProperties = [];
  const isRequired = guard_exports.EveryAll(schema.required, 0, (key) => {
    const hasKey = guard_exports.HasPropertyKey(value, key);
    if (!hasKey)
      requiredProperties.push(key);
    return hasKey;
  });
  return isRequired || context.AddError({
    keyword: "required",
    schemaPath,
    instancePath,
    params: { requiredProperties }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/type.mjs
function CheckTypeName(_stack, _context, type, _schema, value) {
  return (
    // jsonschema
    guard_exports.IsEqual(type, "object") ? guard_exports.IsObjectNotArray(value) : guard_exports.IsEqual(type, "array") ? guard_exports.IsArray(value) : guard_exports.IsEqual(type, "boolean") ? guard_exports.IsBoolean(value) : guard_exports.IsEqual(type, "integer") ? guard_exports.IsInteger(value) : guard_exports.IsEqual(type, "number") ? guard_exports.IsNumber(value) : guard_exports.IsEqual(type, "null") ? guard_exports.IsNull(value) : guard_exports.IsEqual(type, "string") ? guard_exports.IsString(value) : (
      // xschema
      guard_exports.IsEqual(type, "bigint") ? guard_exports.IsBigInt(value) : guard_exports.IsEqual(type, "constructor") ? guard_exports.IsConstructor(value) : guard_exports.IsEqual(type, "function") ? guard_exports.IsFunction(value) : guard_exports.IsEqual(type, "symbol") ? guard_exports.IsSymbol(value) : guard_exports.IsEqual(type, "undefined") ? guard_exports.IsUndefined(value) : guard_exports.IsEqual(type, "void") ? guard_exports.IsUndefined(value) : true
    )
  );
}
function CheckTypeNames(stack, context, types, schema, value) {
  return guard_exports.Some(types, (type) => CheckTypeName(stack, context, type, schema, value));
}
function CheckType(stack, context, schema, value) {
  return guard_exports.IsArray(schema.type) ? CheckTypeNames(stack, context, schema.type, schema, value) : CheckTypeName(stack, context, schema.type, schema, value);
}
function ErrorType(stack, context, schemaPath, instancePath, schema, value) {
  const isType = guard_exports.IsArray(schema.type) ? CheckTypeNames(stack, context, schema.type, schema, value) : CheckTypeName(stack, context, schema.type, schema, value);
  return isType || context.AddError({
    keyword: "type",
    schemaPath,
    instancePath,
    params: { type: schema.type }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/unevaluatedItems.mjs
function CheckUnevaluatedItems(stack, context, schema, value) {
  const indices = context.GetIndices();
  return guard_exports.Every(value, 0, (item, index) => {
    return (indices.has(index) || CheckSchema(stack, context, schema.unevaluatedItems, item)) && context.AddIndex(index);
  });
}
function ErrorUnevaluatedItems(stack, context, schemaPath, instancePath, schema, value) {
  const indices = context.GetIndices();
  const unevaluatedItems = [];
  const isUnevaluatedItems = guard_exports.EveryAll(value, 0, (item, index) => {
    const nextContext = new ErrorContext();
    const isEvaluatedItem = (indices.has(index) || ErrorSchema(stack, nextContext, schemaPath, instancePath, schema.unevaluatedItems, item)) && context.AddIndex(index);
    if (!isEvaluatedItem)
      unevaluatedItems.push(index);
    return isEvaluatedItem;
  });
  return isUnevaluatedItems || context.AddError({
    keyword: "unevaluatedItems",
    schemaPath,
    instancePath,
    params: { unevaluatedItems }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/unevaluatedProperties.mjs
function CheckUnevaluatedProperties(stack, context, schema, value) {
  const keys = context.GetKeys();
  return guard_exports.Every(guard_exports.Entries(value), 0, ([key, prop]) => {
    return keys.has(key) || CheckSchema(stack, context, schema.unevaluatedProperties, prop) && context.AddKey(key);
  });
}
function ErrorUnevaluatedProperties(stack, context, schemaPath, instancePath, schema, value) {
  const keys = context.GetKeys();
  const unevaluatedProperties = [];
  const isUnevaluatedProperties = guard_exports.EveryAll(guard_exports.Entries(value), 0, ([key, prop]) => {
    const nextContext = new ErrorContext();
    const isEvaluatedProperty = keys.has(key) || ErrorSchema(stack, nextContext, schemaPath, instancePath, schema.unevaluatedProperties, prop) && context.AddKey(key);
    if (!isEvaluatedProperty)
      unevaluatedProperties.push(key);
    return isEvaluatedProperty;
  });
  return isUnevaluatedProperties || context.AddError({
    keyword: "unevaluatedProperties",
    schemaPath,
    instancePath,
    params: { unevaluatedProperties }
  });
}

// ../pi/node_modules/typebox/build/system/hashing/hash.mjs
var hash_exports = {};
__export(hash_exports, {
  Hash: () => Hash,
  HashCode: () => HashCode
});

// ../pi/node_modules/typebox/build/system/unreachable/unreachable.mjs
function Unreachable() {
  throw new Error("Unreachable");
}

// ../pi/node_modules/typebox/build/system/hashing/hash.mjs
function InstanceKeys(value) {
  const propertyKeys = /* @__PURE__ */ new Set();
  let current = value;
  while (current && current !== Object.prototype) {
    for (const key of Reflect.ownKeys(current)) {
      if (key !== "constructor" && typeof key !== "symbol")
        propertyKeys.add(key);
    }
    current = Object.getPrototypeOf(current);
  }
  return [...propertyKeys];
}
function IsIEEE754(value) {
  return typeof value === "number";
}
var ByteMarker;
(function(ByteMarker2) {
  ByteMarker2[ByteMarker2["Array"] = 0] = "Array";
  ByteMarker2[ByteMarker2["BigInt"] = 1] = "BigInt";
  ByteMarker2[ByteMarker2["Boolean"] = 2] = "Boolean";
  ByteMarker2[ByteMarker2["Date"] = 3] = "Date";
  ByteMarker2[ByteMarker2["Constructor"] = 4] = "Constructor";
  ByteMarker2[ByteMarker2["Function"] = 5] = "Function";
  ByteMarker2[ByteMarker2["Null"] = 6] = "Null";
  ByteMarker2[ByteMarker2["Number"] = 7] = "Number";
  ByteMarker2[ByteMarker2["Object"] = 8] = "Object";
  ByteMarker2[ByteMarker2["RegExp"] = 9] = "RegExp";
  ByteMarker2[ByteMarker2["String"] = 10] = "String";
  ByteMarker2[ByteMarker2["Symbol"] = 11] = "Symbol";
  ByteMarker2[ByteMarker2["TypeArray"] = 12] = "TypeArray";
  ByteMarker2[ByteMarker2["Undefined"] = 13] = "Undefined";
})(ByteMarker || (ByteMarker = {}));
var Accumulator = BigInt("14695981039346656037");
var [Prime, Size] = [BigInt("1099511628211"), BigInt(
  "18446744073709551616"
  /* 2 ^ 64 */
)];
var Bytes = Array.from({ length: 256 }).map((_, i2) => BigInt(i2));
var F64 = new Float64Array(1);
var F64In = new DataView(F64.buffer);
var F64Out = new Uint8Array(F64.buffer);
function FNV1A64_OP(byte) {
  Accumulator = Accumulator ^ Bytes[byte];
  Accumulator = Accumulator * Prime % Size;
}
function FromArray(value) {
  FNV1A64_OP(ByteMarker.Array);
  for (const item of value) {
    FromValue(item);
  }
}
function FromBigInt(value) {
  FNV1A64_OP(ByteMarker.BigInt);
  F64In.setBigInt64(0, value);
  for (const byte of F64Out) {
    FNV1A64_OP(byte);
  }
}
function FromBoolean(value) {
  FNV1A64_OP(ByteMarker.Boolean);
  FNV1A64_OP(value ? 1 : 0);
}
function FromConstructor(value) {
  FNV1A64_OP(ByteMarker.Constructor);
  FromValue(value.toString());
}
function FromDate(value) {
  FNV1A64_OP(ByteMarker.Date);
  FromValue(value.getTime());
}
function FromFunction(value) {
  FNV1A64_OP(ByteMarker.Function);
  FromValue(value.toString());
}
function FromNull(_value) {
  FNV1A64_OP(ByteMarker.Null);
}
function FromNumber(value) {
  FNV1A64_OP(ByteMarker.Number);
  F64In.setFloat64(
    0,
    value,
    true
    /* little-endian */
  );
  for (const byte of F64Out) {
    FNV1A64_OP(byte);
  }
}
function FromObject(value) {
  FNV1A64_OP(ByteMarker.Object);
  for (const key of InstanceKeys(value).sort()) {
    FromValue(key);
    FromValue(value[key]);
  }
}
function FromRegExp(value) {
  FNV1A64_OP(ByteMarker.RegExp);
  FromString(value.toString());
}
var encoder = new TextEncoder();
function FromString(value) {
  FNV1A64_OP(ByteMarker.String);
  for (const byte of encoder.encode(value)) {
    FNV1A64_OP(byte);
  }
}
function FromSymbol(value) {
  FNV1A64_OP(ByteMarker.Symbol);
  FromValue(value.toString());
}
function FromTypeArray(value) {
  FNV1A64_OP(ByteMarker.TypeArray);
  const buffer = new Uint8Array(value.buffer);
  for (let i2 = 0; i2 < buffer.length; i2++) {
    FNV1A64_OP(buffer[i2]);
  }
}
function FromUndefined(_value) {
  return FNV1A64_OP(ByteMarker.Undefined);
}
function FromValue(value) {
  return globals_exports.IsTypeArray(value) ? FromTypeArray(value) : globals_exports.IsDate(value) ? FromDate(value) : globals_exports.IsRegExp(value) ? FromRegExp(value) : globals_exports.IsBoolean(value) ? FromBoolean(value.valueOf()) : globals_exports.IsString(value) ? FromString(value.valueOf()) : globals_exports.IsNumber(value) ? FromNumber(value.valueOf()) : IsIEEE754(value) ? FromNumber(value) : guard_exports.IsArray(value) ? FromArray(value) : guard_exports.IsBoolean(value) ? FromBoolean(value) : guard_exports.IsBigInt(value) ? FromBigInt(value) : guard_exports.IsConstructor(value) ? FromConstructor(value) : guard_exports.IsNull(value) ? FromNull(value) : guard_exports.IsObject(value) ? FromObject(value) : guard_exports.IsString(value) ? FromString(value) : guard_exports.IsSymbol(value) ? FromSymbol(value) : guard_exports.IsUndefined(value) ? FromUndefined(value) : guard_exports.IsFunction(value) ? FromFunction(value) : Unreachable();
}
function HashCode(value) {
  Accumulator = BigInt("14695981039346656037");
  FromValue(value);
  return Accumulator;
}
function Hash(value) {
  return HashCode(value).toString(16).padStart(16, "0");
}

// ../pi/node_modules/typebox/build/schema/engine/uniqueItems.mjs
function IsValid5(schema) {
  return !guard_exports.IsEqual(schema.uniqueItems, false);
}
function CheckUniqueItems(_stack, _context, schema, value) {
  if (!IsValid5(schema))
    return true;
  const set = new Set(value.map(hash_exports.Hash)).size;
  const isLength = value.length;
  return guard_exports.IsEqual(set, isLength);
}
function ErrorUniqueItems(_stack, context, schemaPath, instancePath, schema, value) {
  if (!IsValid5(schema))
    return true;
  const set = /* @__PURE__ */ new Set();
  const duplicateItems = value.reduce((result, value2, index) => {
    const hash = hash_exports.Hash(value2);
    if (set.has(hash))
      return [...result, index];
    set.add(hash);
    return result;
  }, []);
  const isUniqueItems = guard_exports.IsEqual(duplicateItems.length, 0);
  return isUniqueItems || context.AddError({
    keyword: "uniqueItems",
    schemaPath,
    instancePath,
    params: { duplicateItems }
  });
}

// ../pi/node_modules/typebox/build/schema/engine/schema.mjs
function CheckSchemaPushStack(stack, context, schema, value) {
  return context.Push() && CheckSchema(stack, context, schema, value) && context.Pop();
}
function CheckSchema(stack, context, schema, value) {
  stack.Push(schema);
  const result = IsSchemaBoolean(schema) ? CheckSchemaBoolean(stack, context, schema, value) : (!IsType(schema) || CheckType(stack, context, schema, value)) && (!(guard_exports.IsObject(value) && !guard_exports.IsArray(value)) || (!IsRequired(schema) || CheckRequired(stack, context, schema, value)) && (!IsAdditionalProperties(schema) || CheckAdditionalProperties(stack, context, schema, value)) && (!IsDependencies(schema) || CheckDependencies(stack, context, schema, value)) && (!IsDependentRequired(schema) || CheckDependentRequired(stack, context, schema, value)) && (!IsDependentSchemas(schema) || CheckDependentSchemas(stack, context, schema, value)) && (!IsPatternProperties(schema) || CheckPatternProperties(stack, context, schema, value)) && (!IsProperties(schema) || CheckProperties(stack, context, schema, value)) && (!IsPropertyNames(schema) || CheckPropertyNames(stack, context, schema, value)) && (!IsMinProperties(schema) || CheckMinProperties(stack, context, schema, value)) && (!IsMaxProperties(schema) || CheckMaxProperties(stack, context, schema, value))) && (!guard_exports.IsArray(value) || (!IsAdditionalItems(schema) || CheckAdditionalItems(stack, context, schema, value)) && (!IsContains(schema) || CheckContains(stack, context, schema, value)) && (!IsItems(schema) || CheckItems(stack, context, schema, value)) && (!IsMaxContains(schema) || CheckMaxContains(stack, context, schema, value)) && (!IsMaxItems(schema) || CheckMaxItems(stack, context, schema, value)) && (!IsMinContains(schema) || CheckMinContains(stack, context, schema, value)) && (!IsMinItems(schema) || CheckMinItems(stack, context, schema, value)) && (!IsPrefixItems(schema) || CheckPrefixItems(stack, context, schema, value)) && (!IsUniqueItems(schema) || CheckUniqueItems(stack, context, schema, value))) && (!guard_exports.IsString(value) || (!IsMaxLength3(schema) || CheckMaxLength(stack, context, schema, value)) && (!IsMinLength3(schema) || CheckMinLength(stack, context, schema, value)) && (!IsFormat(schema) || CheckFormat(stack, context, schema, value)) && (!IsPattern(schema) || CheckPattern(stack, context, schema, value))) && (!(guard_exports.IsNumber(value) || guard_exports.IsBigInt(value)) || (!IsExclusiveMaximum(schema) || CheckExclusiveMaximum(stack, context, schema, value)) && (!IsExclusiveMinimum(schema) || CheckExclusiveMinimum(stack, context, schema, value)) && (!IsMaximum(schema) || CheckMaximum(stack, context, schema, value)) && (!IsMinimum(schema) || CheckMinimum(stack, context, schema, value)) && (!IsMultipleOf2(schema) || CheckMultipleOf(stack, context, schema, value))) && (!IsRef(schema) || CheckRef(stack, context, schema, value)) && (!IsRecursiveRef(schema) || CheckRecursiveRef(stack, context, schema, value)) && (!IsDynamicRef(schema) || CheckDynamicRef(stack, context, schema, value)) && (!IsConst(schema) || CheckConst(stack, context, schema, value)) && (!IsEnum(schema) || CheckEnum(stack, context, schema, value)) && (!IsIf(schema) || CheckIf(stack, context, schema, value)) && (!IsNot(schema) || CheckNot(stack, context, schema, value)) && (!IsAllOf(schema) || CheckAllOf(stack, context, schema, value)) && (!IsAnyOf(schema) || CheckAnyOf(stack, context, schema, value)) && (!IsOneOf(schema) || CheckOneOf(stack, context, schema, value)) && (!IsUnevaluatedItems(schema) || (!guard_exports.IsArray(value) || CheckUnevaluatedItems(stack, context, schema, value))) && (!IsUnevaluatedProperties(schema) || (!guard_exports.IsObject(value) || CheckUnevaluatedProperties(stack, context, schema, value))) && (!IsRefine(schema) || CheckRefine(stack, context, schema, value));
  stack.Pop(schema);
  return result;
}
function ErrorSchemaPushStack(stack, context, schemaPath, instancePath, schema, value) {
  return context.Push() && ErrorSchema(stack, context, schemaPath, instancePath, schema, value) && context.Pop();
}
function ErrorSchema(stack, context, schemaPath, instancePath, schema, value) {
  if (context.AtCapacity())
    return false;
  stack.Push(schema);
  const result = IsSchemaBoolean(schema) ? ErrorSchemaBoolean(stack, context, schemaPath, instancePath, schema, value) : !!(+(!IsType(schema) || ErrorType(stack, context, schemaPath, instancePath, schema, value)) & +(!(guard_exports.IsObject(value) && !guard_exports.IsArray(value)) || !!(+(!IsRequired(schema) || ErrorRequired(stack, context, schemaPath, instancePath, schema, value)) & +(!IsAdditionalProperties(schema) || ErrorAdditionalProperties(stack, context, schemaPath, instancePath, schema, value)) & +(!IsDependencies(schema) || ErrorDependencies(stack, context, schemaPath, instancePath, schema, value)) & +(!IsDependentRequired(schema) || ErrorDependentRequired(stack, context, schemaPath, instancePath, schema, value)) & +(!IsDependentSchemas(schema) || ErrorDependentSchemas(stack, context, schemaPath, instancePath, schema, value)) & +(!IsPatternProperties(schema) || ErrorPatternProperties(stack, context, schemaPath, instancePath, schema, value)) & +(!IsProperties(schema) || ErrorProperties(stack, context, schemaPath, instancePath, schema, value)) & +(!IsPropertyNames(schema) || ErrorPropertyNames(stack, context, schemaPath, instancePath, schema, value)) & +(!IsMinProperties(schema) || ErrorMinProperties(stack, context, schemaPath, instancePath, schema, value)) & +(!IsMaxProperties(schema) || ErrorMaxProperties(stack, context, schemaPath, instancePath, schema, value)))) & +(!guard_exports.IsArray(value) || !!(+(!IsAdditionalItems(schema) || ErrorAdditionalItems(stack, context, schemaPath, instancePath, schema, value)) & +(!IsContains(schema) || ErrorContains(stack, context, schemaPath, instancePath, schema, value)) & +(!IsItems(schema) || ErrorItems(stack, context, schemaPath, instancePath, schema, value)) & +(!IsMaxContains(schema) || ErrorMaxContains(stack, context, schemaPath, instancePath, schema, value)) & +(!IsMaxItems(schema) || ErrorMaxItems(stack, context, schemaPath, instancePath, schema, value)) & +(!IsMinContains(schema) || ErrorMinContains(stack, context, schemaPath, instancePath, schema, value)) & +(!IsMinItems(schema) || ErrorMinItems(stack, context, schemaPath, instancePath, schema, value)) & +(!IsPrefixItems(schema) || ErrorPrefixItems(stack, context, schemaPath, instancePath, schema, value)) & +(!IsUniqueItems(schema) || ErrorUniqueItems(stack, context, schemaPath, instancePath, schema, value)))) & +(!guard_exports.IsString(value) || !!(+(!IsMaxLength3(schema) || ErrorMaxLength(stack, context, schemaPath, instancePath, schema, value)) & +(!IsMinLength3(schema) || ErrorMinLength(stack, context, schemaPath, instancePath, schema, value)) & +(!IsFormat(schema) || ErrorFormat(stack, context, schemaPath, instancePath, schema, value)) & +(!IsPattern(schema) || ErrorPattern(stack, context, schemaPath, instancePath, schema, value)))) & +(!(guard_exports.IsNumber(value) || guard_exports.IsBigInt(value)) || !!(+(!IsExclusiveMaximum(schema) || ErrorExclusiveMaximum(stack, context, schemaPath, instancePath, schema, value)) & +(!IsExclusiveMinimum(schema) || ErrorExclusiveMinimum(stack, context, schemaPath, instancePath, schema, value)) & +(!IsMaximum(schema) || ErrorMaximum(stack, context, schemaPath, instancePath, schema, value)) & +(!IsMinimum(schema) || ErrorMinimum(stack, context, schemaPath, instancePath, schema, value)) & +(!IsMultipleOf2(schema) || ErrorMultipleOf(stack, context, schemaPath, instancePath, schema, value)))) & +(!IsRef(schema) || ErrorRef(stack, context, schemaPath, instancePath, schema, value)) & +(!IsRecursiveRef(schema) || ErrorRecursiveRef(stack, context, schemaPath, instancePath, schema, value)) & +(!IsDynamicRef(schema) || ErrorDynamicRef(stack, context, schemaPath, instancePath, schema, value)) & +(!IsConst(schema) || ErrorConst(stack, context, schemaPath, instancePath, schema, value)) & +(!IsEnum(schema) || ErrorEnum(stack, context, schemaPath, instancePath, schema, value)) & +(!IsIf(schema) || ErrorIf(stack, context, schemaPath, instancePath, schema, value)) & +(!IsNot(schema) || ErrorNot(stack, context, schemaPath, instancePath, schema, value)) & +(!IsAllOf(schema) || ErrorAllOf(stack, context, schemaPath, instancePath, schema, value)) & +(!IsAnyOf(schema) || ErrorAnyOf(stack, context, schemaPath, instancePath, schema, value)) & +(!IsOneOf(schema) || ErrorOneOf(stack, context, schemaPath, instancePath, schema, value)) & +(!IsUnevaluatedItems(schema) || (!guard_exports.IsArray(value) || ErrorUnevaluatedItems(stack, context, schemaPath, instancePath, schema, value))) & +(!IsUnevaluatedProperties(schema) || (!guard_exports.IsObject(value) || ErrorUnevaluatedProperties(stack, context, schemaPath, instancePath, schema, value)))) && (!IsRefine(schema) || ErrorRefine(stack, context, schemaPath, instancePath, schema, value));
  stack.Pop(schema);
  return result;
}

// ../pi/node_modules/typebox/build/schema/resolve/resolve.mjs
var resolve_exports = {};
__export(resolve_exports, {
  Base: () => Base,
  DefaultBase: () => DefaultBase,
  DynamicRef: () => DynamicRef,
  Ref: () => Ref,
  ResolveDynamicRef: () => ResolveDynamicRef,
  ResolveRecursiveRef: () => ResolveRecursiveRef,
  ResolveRef: () => ResolveRef,
  Resource: () => Resource
});

// ../pi/node_modules/typebox/build/schema/pointer/pointer.mjs
var pointer_exports = {};
__export(pointer_exports, {
  Delete: () => Delete,
  Get: () => Get3,
  Has: () => Has2,
  Indices: () => Indices,
  Set: () => Set4
});
function AssertNotRoot(indices) {
  if (indices.length === 0)
    throw Error("Cannot set root");
}
function AssertCanSet(value) {
  if (!guard_exports.IsObject(value))
    throw Error("Cannot set value");
}
function AssertIndex(index) {
  if (guard_exports.IsUnsafePropertyKey(index))
    throw Error("Pointer contains unsafe property key");
}
function AssertIndices(indices) {
  for (const index of indices)
    AssertIndex(index);
}
function IsNumericIndex(index) {
  return /^(0|[1-9]\d*)$/.test(index);
}
function TakeIndexRight(indices) {
  return [
    indices.slice(0, indices.length - 1),
    indices.slice(indices.length - 1)[0]
  ];
}
function HasIndex(index, value) {
  return guard_exports.IsObject(value) && guard_exports.HasPropertyKey(value, index);
}
function GetIndex(index, value) {
  return guard_exports.IsObject(value) && !guard_exports.IsUnsafePropertyKey(index) ? value[index] : void 0;
}
function GetIndices(indices, value) {
  return indices.reduce((value2, index) => GetIndex(index, value2), value);
}
function Indices(pointer) {
  if (guard_exports.IsEqual(pointer.length, 0))
    return [];
  const indices = pointer.split("/").map((index) => index.replace(/~1/g, "/").replace(/~0/g, "~"));
  return indices.length > 0 && indices[0] === "" ? indices.slice(1) : indices;
}
function Has2(value, pointer) {
  let current = value;
  return Indices(pointer).every((index) => {
    if (!HasIndex(index, current))
      return false;
    current = current[index];
    return true;
  });
}
function Get3(value, pointer) {
  const indices = Indices(pointer);
  return GetIndices(indices, value);
}
function Set4(value, pointer, next) {
  const indices = Indices(pointer);
  AssertNotRoot(indices);
  AssertIndices(indices);
  const [head2, index] = TakeIndexRight(indices);
  const parent = GetIndices(head2, value);
  AssertCanSet(parent);
  parent[index] = next;
  return value;
}
function Delete(value, pointer) {
  const indices = Indices(pointer);
  AssertNotRoot(indices);
  AssertIndices(indices);
  const [head2, index] = TakeIndexRight(indices);
  const parent = GetIndices(head2, value);
  AssertCanSet(parent);
  if (guard_exports.IsArray(parent) && IsNumericIndex(index)) {
    parent.splice(+index, 1);
  } else {
    delete parent[index];
  }
  return value;
}

// ../pi/node_modules/typebox/build/schema/resolve/resolve.mjs
var DefaultBase = "https://json-schema.org";
function FindDynamicAnchor(schema, name2) {
  if (guard_exports.IsObject(schema) && IsDynamicAnchor(schema) && guard_exports.IsEqual(schema.$dynamicAnchor, name2)) {
    return schema;
  }
  if (guard_exports.IsObject(schema)) {
    for (const key of guard_exports.Keys(schema)) {
      const result = FindDynamicAnchor(schema[key], name2);
      if (result)
        return result;
    }
  }
  return void 0;
}
function FindBase(schema, base, target) {
  if (guard_exports.IsEqual(schema, target))
    return base.href;
  const nextBase = IsSchemaObject(schema) && IsId(schema) ? new URL(schema.$id, base.href) : base;
  if (guard_exports.IsArray(schema)) {
    for (const item of schema) {
      const result = FindBase(item, nextBase, target);
      if (!guard_exports.IsUndefined(result))
        return result;
    }
  } else if (guard_exports.IsObject(schema)) {
    for (const key of guard_exports.Keys(schema)) {
      const result = FindBase(schema[key], nextBase, target);
      if (!guard_exports.IsUndefined(result))
        return result;
    }
  }
  return void 0;
}
function MatchId(schema, base, ref) {
  if (guard_exports.IsEqual(schema.$id, ref.hash))
    return schema;
  const absoluteRef = new URL(ref.href, base.href);
  if (guard_exports.IsEqual(base.pathname, absoluteRef.pathname))
    return ref.hash.startsWith("#") ? MatchHash(schema, ref) : schema;
  return void 0;
}
function MatchAnchor(schema, base, ref) {
  const absoluteAnchor = new URL(`#${schema.$anchor}`, base.href);
  const absoluteRef = new URL(ref.href, base.href);
  return guard_exports.IsEqual(absoluteAnchor.href, absoluteRef.href) ? schema : void 0;
}
function MatchDynamicAnchor(schema, base, ref) {
  const absoluteAnchor = new URL(`#${schema.$dynamicAnchor}`, base.href);
  const absoluteRef = new URL(ref.href, base.href);
  const isMatch = guard_exports.IsEqual(absoluteAnchor.href, absoluteRef.href);
  return isMatch ? schema : void 0;
}
function MatchHash(schema, ref) {
  if (ref.href.endsWith("#"))
    return schema;
  if (!ref.hash.startsWith("#"))
    return void 0;
  const fragment = decodeURIComponent(ref.hash.slice(1));
  if (!fragment.startsWith("/"))
    return void 0;
  const result = pointer_exports.Get(schema, fragment);
  return result;
}
function Match2(schema, base, ref) {
  if (IsId(schema)) {
    const result = MatchId(schema, base, ref);
    if (!guard_exports.IsUndefined(result))
      return result;
  }
  if (IsAnchor(schema)) {
    const result = MatchAnchor(schema, base, ref);
    if (!guard_exports.IsUndefined(result))
      return result;
  }
  if (IsDynamicAnchor(schema)) {
    const result = MatchDynamicAnchor(schema, base, ref);
    if (!guard_exports.IsUndefined(result))
      return result;
  }
  return MatchHash(schema, ref);
}
function FromArray2(schema, base, ref) {
  return schema.reduce((result, item) => {
    const match2 = FromValue2(item, base, ref);
    return !guard_exports.IsUndefined(match2) ? match2 : result;
  }, void 0);
}
function SkipProperty(key) {
  return guard_exports.IsEqual(key, "const") || guard_exports.IsEqual(key, "enum");
}
function FromObject2(schema, base, ref) {
  return guard_exports.Keys(schema).reduce((result, key) => {
    if (SkipProperty(key))
      return result;
    const match2 = FromValue2(schema[key], base, ref);
    return !guard_exports.IsUndefined(match2) ? match2 : result;
  }, void 0);
}
function FromValue2(schema, base, ref) {
  const nextBase = IsSchemaObject(schema) && IsId(schema) ? new URL(schema.$id, base.href) : base;
  if (IsSchemaObject(schema)) {
    const result = Match2(schema, nextBase, ref);
    if (!guard_exports.IsUndefined(result))
      return result;
  }
  if (guard_exports.IsArray(schema))
    return FromArray2(schema, nextBase, ref);
  if (guard_exports.IsObject(schema))
    return FromObject2(schema, nextBase, ref);
  return void 0;
}
function Base(schema, base, target) {
  return FindBase(schema, new URL(base || ".", DefaultBase), target);
}
function Resource(context, schema, base, ref) {
  const result = Ref(context, schema, base, ref, false);
  return IsSchemaObject(result) && IsId(result) ? result : void 0;
}
function CanonicalHref(url) {
  return url.href.split("#")[0];
}
function RefContext(context, ref) {
  return guard_exports.HasPropertyKey(context, ref) ? context[ref] : void 0;
}
function RefLocal(schema, base, ref) {
  return FromValue2(schema, base, ref);
}
function RefRemote(context, base, ref) {
  const canonicalHref = CanonicalHref(ref);
  if (guard_exports.IsEqual(canonicalHref, CanonicalHref(base)))
    return void 0;
  if (!guard_exports.HasPropertyKey(context, canonicalHref))
    return void 0;
  const remoteSchema = context[canonicalHref];
  const remoteBase = IsSchemaObject(remoteSchema) && IsId(remoteSchema) ? new URL(remoteSchema.$id, canonicalHref) : new URL(canonicalHref);
  const result = guard_exports.IsEqual(ref.hash, "") ? remoteSchema : FromValue2(remoteSchema, remoteBase, ref);
  return result;
}
function LegacyRetrievedResource(root, lexicalSchema, referenceBase, ref, schema) {
  if (!ref.$ref.startsWith("#"))
    return void 0;
  if (guard_exports.HasPropertyKey(root, "$schema"))
    return void 0;
  const targetBase = Base(lexicalSchema, referenceBase, schema);
  if (guard_exports.IsUndefined(targetBase) || guard_exports.IsEqual(targetBase, referenceBase))
    return void 0;
  return { target: schema, base: targetBase, root: lexicalSchema };
}
function RemoteRetrievedResource(context, canonical2, schema) {
  const remoteRoot = context[canonical2];
  if (!IsSchemaObject(remoteRoot))
    return void 0;
  return { target: schema, base: canonical2, root: remoteRoot };
}
function FindRetrievedResource(stackframe, ref, schema, canonical2, isRemote) {
  const remote = isRemote ? RemoteRetrievedResource(stackframe.context, canonical2, schema) : void 0;
  if (!guard_exports.IsUndefined(remote))
    return remote;
  return LegacyRetrievedResource(stackframe.root, stackframe.lexicalSchema, stackframe.referenceBase, ref, schema);
}
function FindResolvedResource(context, root, referenceBase, canonical2, schema, ids) {
  if (IsId(schema))
    return void 0;
  const resource = Resource(context, root, referenceBase, canonical2);
  if (!resource || ids.includes(resource))
    return void 0;
  return { target: schema, resource };
}
function Ref(remotes, schema, base, ref, applySchemaId = true) {
  const initialBase = new URL(base || ".", DefaultBase);
  const resolvedBase = applySchemaId && IsId(schema) ? new URL(schema.$id, initialBase) : initialBase;
  const initialRef = new URL(ref, resolvedBase.href);
  return RefContext(remotes, ref) ?? RefLocal(schema, resolvedBase, initialRef) ?? RefRemote(remotes, resolvedBase, initialRef);
}
function DynamicRef(context, root, base, schema, dynamicRef, dynamicAnchors) {
  const initialBase = new URL(base || ".", DefaultBase);
  const fragmentRoot = dynamicRef.$dynamicRef.startsWith("#") ? schema : root;
  const fragmentTarget = Ref(context, fragmentRoot, base, dynamicRef.$dynamicRef, false);
  if (guard_exports.IsUndefined(fragmentTarget)) {
    const fragment2 = new URL(dynamicRef.$dynamicRef, initialBase).hash;
    if (!fragment2.startsWith("#/") && fragment2.startsWith("#")) {
      const name2 = decodeURIComponent(fragment2.slice(1));
      const anchorTarget2 = dynamicAnchors.find((anchor) => guard_exports.IsEqual(anchor.$dynamicAnchor, name2)) ?? FindDynamicAnchor(root, name2);
      return anchorTarget2;
    }
    return void 0;
  }
  if (!IsSchemaObject(fragmentTarget) || !IsDynamicAnchor(fragmentTarget))
    return fragmentTarget;
  const fragment = new URL(dynamicRef.$dynamicRef, initialBase).hash;
  if (fragment.startsWith("#/"))
    return fragmentTarget;
  const anchorTarget = dynamicAnchors.find((anchor) => guard_exports.IsEqual(anchor.$dynamicAnchor, fragmentTarget.$dynamicAnchor));
  return anchorTarget ?? fragmentTarget;
}
function ResolveRef(stackframe, ref) {
  const source = stackframe.inRetrievedFrame ? stackframe.lexicalSchema : stackframe.root;
  const refRoot = ref.$ref.startsWith("#") ? stackframe.lexicalSchema : source;
  const schema = Ref(stackframe.context, refRoot, stackframe.referenceBase, ref.$ref, false);
  if (!schema || !IsSchemaObject(schema))
    return { schema };
  const canonical2 = new URL(ref.$ref, stackframe.referenceBase).href.split("#")[0];
  const isRemote = !guard_exports.IsEqual(canonical2, stackframe.resourceBase);
  const retrievedResource = FindRetrievedResource(stackframe, ref, schema, canonical2, isRemote);
  const resolvedResource = isRemote ? FindResolvedResource(stackframe.context, stackframe.root, stackframe.referenceBase, canonical2, schema, stackframe.ids) : void 0;
  return { schema, retrievedResource, resolvedResource };
}
function ResolveRecursiveRef(stackframe, recursiveRef) {
  const refRoot = IsRecursiveAnchorTrue(stackframe.lexicalSchema) ? stackframe.recursiveAnchors[0] : stackframe.lexicalSchema;
  return Ref(stackframe.context, refRoot, stackframe.lexicalBase, recursiveRef.$recursiveRef, false);
}
function ResolveDynamicRef(stackframe, dynamicRef) {
  return DynamicRef(stackframe.context, stackframe.root, stackframe.lexicalBase, stackframe.lexicalSchema, dynamicRef, stackframe.dynamicAnchors);
}

// ../pi/node_modules/typebox/build/schema/engine/_stack.mjs
var __classPrivateFieldGet = function(receiver, state, kind, f) {
  if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a getter");
  if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot read private member from an object whose class did not declare it");
  return kind === "m" ? f : kind === "a" ? f.call(receiver) : f ? f.value : state.get(receiver);
};
var _Stack_instances;
var _Stack_StackFrame;
var _Stack_ApplyRefResult;
var _Stack_BuildBase;
var _Stack_ResourceBaseURL;
var _Stack_ReferenceBaseURL;
var _Stack_LexicalSchema;
var _Stack_RegisterResourceAnchorArray;
var _Stack_UnregisterResourceAnchorArray;
var _Stack_RegisterResourceAnchors;
var _Stack_UnregisterResourceAnchors;
var _Stack_RegisterResource;
var _Stack_UnregisterResource;
var _Stack_EnterResolvedResource;
var _Stack_ExitResolvedResource;
var Stack = class {
  constructor(context, schema) {
    _Stack_instances.add(this);
    this.context = context;
    this.schema = schema;
    this.ids = [];
    this.resourceIds = [];
    this.anchors = [];
    this.recursiveAnchors = [];
    this.dynamicAnchors = [];
    this.retrievedResources = /* @__PURE__ */ new Map();
    this.retrievedFrames = [];
    this.resolvedResources = /* @__PURE__ */ new Map();
    this.pendingResource = true;
  }
  // ----------------------------------------------------------------
  // LexicalBaseURL
  // ----------------------------------------------------------------
  LexicalBaseURL() {
    return __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_BuildBase).call(this, this.ids);
  }
  // ----------------------------------------------------------------
  // Push
  // ----------------------------------------------------------------
  Push(schema) {
    if (!IsSchemaObject(schema))
      return;
    if (IsId(schema))
      __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_RegisterResource).call(this, schema);
    if (IsAnchor(schema))
      this.anchors.push(schema);
    if (IsRecursiveAnchorTrue(schema))
      this.recursiveAnchors.push(schema);
    if (IsDynamicAnchor(schema))
      this.dynamicAnchors.push(schema);
    const retrievedResource = this.retrievedResources.get(schema);
    if (retrievedResource) {
      this.retrievedFrames.push({
        schema: retrievedResource.root,
        base: retrievedResource.base,
        idDepth: this.ids.length,
        resourceDepth: this.resourceIds.length
      });
    }
  }
  // ----------------------------------------------------------------
  // Pop
  // ----------------------------------------------------------------
  Pop(schema) {
    if (!IsSchemaObject(schema))
      return;
    if (IsId(schema))
      __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_UnregisterResource).call(this, schema);
    if (IsAnchor(schema))
      this.anchors.pop();
    if (IsRecursiveAnchorTrue(schema))
      this.recursiveAnchors.pop();
    if (IsDynamicAnchor(schema))
      this.dynamicAnchors.pop();
    if (this.retrievedResources.has(schema))
      this.retrievedFrames.pop();
    __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_ExitResolvedResource).call(this, schema);
  }
  // ----------------------------------------------------------------
  // Ref
  // ----------------------------------------------------------------
  Ref(ref) {
    const result = resolve_exports.ResolveRef(__classPrivateFieldGet(this, _Stack_instances, "m", _Stack_StackFrame).call(this), ref);
    __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_ApplyRefResult).call(this, result);
    return result.schema;
  }
  // ----------------------------------------------------------------
  // RecursiveRef
  // ----------------------------------------------------------------
  RecursiveRef(recursiveRef) {
    const result = resolve_exports.ResolveRecursiveRef(__classPrivateFieldGet(this, _Stack_instances, "m", _Stack_StackFrame).call(this), recursiveRef);
    if (result)
      this.pendingResource = true;
    return result;
  }
  // ----------------------------------------------------------------
  // DynamicRef
  // ----------------------------------------------------------------
  DynamicRef(dynamicRef) {
    const result = resolve_exports.ResolveDynamicRef(__classPrivateFieldGet(this, _Stack_instances, "m", _Stack_StackFrame).call(this), dynamicRef);
    if (result)
      this.pendingResource = true;
    return result;
  }
};
_Stack_instances = /* @__PURE__ */ new WeakSet(), _Stack_StackFrame = function _Stack_StackFrame2() {
  return {
    context: this.context,
    root: this.schema,
    ids: this.ids,
    lexicalSchema: __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_LexicalSchema).call(this),
    lexicalBase: this.LexicalBaseURL(),
    referenceBase: __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_ReferenceBaseURL).call(this),
    resourceBase: __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_ResourceBaseURL).call(this),
    recursiveAnchors: this.recursiveAnchors,
    dynamicAnchors: this.dynamicAnchors,
    inRetrievedFrame: this.retrievedFrames.length > 0
  };
}, _Stack_ApplyRefResult = function _Stack_ApplyRefResult2(result) {
  if (!guard_exports.IsUndefined(result.schema))
    this.pendingResource = true;
  if (!guard_exports.IsUndefined(result.resolvedResource)) {
    __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_EnterResolvedResource).call(this, result.resolvedResource.target, result.resolvedResource.resource);
  }
  if (!guard_exports.IsUndefined(result.retrievedResource)) {
    this.retrievedResources.set(result.retrievedResource.target, {
      base: result.retrievedResource.base,
      root: result.retrievedResource.root
    });
  }
}, _Stack_BuildBase = function _Stack_BuildBase2(stack) {
  const frame = this.retrievedFrames[this.retrievedFrames.length - 1];
  const base = frame ? new URL(frame.base) : new URL(resolve_exports.DefaultBase);
  const scoped = frame ? stack.slice(frame.idDepth) : stack;
  return scoped.reduce((result, schema) => new URL(schema.$id, result), base).href;
}, _Stack_ResourceBaseURL = function _Stack_ResourceBaseURL2() {
  const frame = this.retrievedFrames[this.retrievedFrames.length - 1];
  if (!frame)
    return __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_BuildBase).call(this, this.resourceIds);
  return this.resourceIds.slice(frame.resourceDepth).reduce((result, schema) => new URL(schema.$id, result), new URL(frame.base)).href;
}, _Stack_ReferenceBaseURL = function _Stack_ReferenceBaseURL2() {
  if (this.retrievedFrames.length > 0)
    return __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_ResourceBaseURL).call(this);
  const lexical = this.ids[this.ids.length - 1];
  if (lexical && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(lexical.$id))
    return this.LexicalBaseURL();
  return __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_ResourceBaseURL).call(this);
}, _Stack_LexicalSchema = function _Stack_LexicalSchema2() {
  const frame = this.retrievedFrames[this.retrievedFrames.length - 1];
  if (frame)
    return this.ids.length > frame.idDepth ? this.ids[this.ids.length - 1] : frame.schema;
  return this.ids.length > 0 ? this.ids[this.ids.length - 1] : this.schema;
}, _Stack_RegisterResourceAnchorArray = function _Stack_RegisterResourceAnchorArray2(schema) {
  schema.forEach((schema2) => __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_RegisterResourceAnchors).call(this, schema2, false));
}, _Stack_UnregisterResourceAnchorArray = function _Stack_UnregisterResourceAnchorArray2(schema) {
  schema.forEach((schema2) => __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_UnregisterResourceAnchors).call(this, schema2, false));
}, _Stack_RegisterResourceAnchors = function _Stack_RegisterResourceAnchors2(schema, isRoot = true) {
  if (IsSchemaBoolean(schema))
    return;
  if (guard_exports.IsArray(schema))
    return __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_RegisterResourceAnchorArray).call(this, schema);
  if (!IsSchemaObject(schema))
    return;
  const current = schema;
  if (!isRoot && IsId(current))
    return;
  if (!isRoot && IsDynamicAnchor(current))
    this.dynamicAnchors.push(current);
  for (const key of guard_exports.Keys(current))
    __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_RegisterResourceAnchors2).call(this, current[key], false);
}, _Stack_UnregisterResourceAnchors = function _Stack_UnregisterResourceAnchors2(schema, isRoot = true) {
  if (IsSchemaBoolean(schema))
    return;
  if (guard_exports.IsArray(schema))
    return __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_UnregisterResourceAnchorArray).call(this, schema);
  if (!IsSchemaObject(schema))
    return;
  const current = schema;
  if (!isRoot && IsId(current))
    return;
  if (!isRoot && IsDynamicAnchor(current))
    this.dynamicAnchors.pop();
  for (const key of guard_exports.Keys(current))
    __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_UnregisterResourceAnchors2).call(this, current[key], false);
}, _Stack_RegisterResource = function _Stack_RegisterResource2(schema) {
  this.ids.push(schema);
  const isResource = this.pendingResource;
  this.pendingResource = false;
  if (isResource)
    this.resourceIds.push(schema);
  __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_RegisterResourceAnchors).call(this, schema, true);
}, _Stack_UnregisterResource = function _Stack_UnregisterResource2(schema) {
  this.ids.pop();
  const isResource = this.resourceIds.length > 0 && guard_exports.IsEqual(this.resourceIds[this.resourceIds.length - 1], schema);
  if (isResource)
    this.resourceIds.pop();
  __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_UnregisterResourceAnchors).call(this, schema, true);
}, _Stack_EnterResolvedResource = function _Stack_EnterResolvedResource2(target, resource) {
  __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_RegisterResource).call(this, resource);
  this.resolvedResources.set(target, resource);
}, _Stack_ExitResolvedResource = function _Stack_ExitResolvedResource2(target) {
  if (!this.resolvedResources.has(target))
    return;
  const resource = this.resolvedResources.get(target);
  __classPrivateFieldGet(this, _Stack_instances, "m", _Stack_UnregisterResource).call(this, resource);
  this.resolvedResources.delete(target);
};

// ../pi/node_modules/typebox/build/system/locale/en_US.mjs
function en_US(error) {
  switch (error.keyword) {
    case "additionalProperties":
      return "must not have additional properties";
    case "anyOf":
      return "must match a schema in anyOf";
    case "boolean":
      return "schema is false";
    case "const":
      return "must be equal to constant";
    case "contains":
      return "must contain at least 1 valid item";
    case "dependencies":
      return `must have properties ${error.params.dependencies.join(", ")} when property ${error.params.property} is present`;
    case "dependentRequired":
      return `must have properties ${error.params.dependencies.join(", ")} when property ${error.params.property} is present`;
    case "enum":
      return "must be equal to one of the allowed values";
    case "exclusiveMaximum":
      return `must be ${error.params.comparison} ${error.params.limit}`;
    case "exclusiveMinimum":
      return `must be ${error.params.comparison} ${error.params.limit}`;
    case "format":
      return `must match format "${error.params.format}"`;
    case "if":
      return `must match "${error.params.failingKeyword}" schema`;
    case "maxItems":
      return `must not have more than ${error.params.limit} items`;
    case "maxLength":
      return `must not have more than ${error.params.limit} characters`;
    case "maxProperties":
      return `must not have more than ${error.params.limit} properties`;
    case "maximum":
      return `must be ${error.params.comparison} ${error.params.limit}`;
    case "minItems":
      return `must not have fewer than ${error.params.limit} items`;
    case "minLength":
      return `must not have fewer than ${error.params.limit} characters`;
    case "minProperties":
      return `must not have fewer than ${error.params.limit} properties`;
    case "minimum":
      return `must be ${error.params.comparison} ${error.params.limit}`;
    case "multipleOf":
      return `must be multiple of ${error.params.multipleOf}`;
    case "not":
      return "must not be valid";
    case "oneOf":
      return "must match exactly one schema in oneOf";
    case "pattern":
      return `must match pattern "${error.params.pattern}"`;
    case "propertyNames":
      return `property names ${error.params.propertyNames.join(", ")} are invalid`;
    case "required":
      return `must have required properties ${error.params.requiredProperties.join(", ")}`;
    case "type":
      return typeof error.params.type === "string" ? `must be ${error.params.type}` : `must be either ${error.params.type.join(" or ")}`;
    case "unevaluatedItems":
      return "must not have unevaluated items";
    case "unevaluatedProperties":
      return "must not have unevaluated properties";
    case "uniqueItems":
      return `must not have duplicate items`;
    case "~refine":
      return error.params.message;
    // deno-coverage-ignore - unreachable
    default:
      return "an unknown validation error occurred";
  }
}

// ../pi/node_modules/typebox/build/system/locale/_config.mjs
var locale = en_US;
function Get4() {
  return locale;
}

// ../pi/node_modules/typebox/build/system/memory/memory.mjs
var memory_exports = {};
__export(memory_exports, {
  Assign: () => Assign,
  Clone: () => Clone,
  Create: () => Create,
  Discard: () => Discard,
  Metrics: () => Metrics,
  Update: () => Update
});

// ../pi/node_modules/typebox/build/system/memory/metrics.mjs
var Metrics = {
  assign: 0,
  create: 0,
  clone: 0,
  discard: 0,
  update: 0
};

// ../pi/node_modules/typebox/build/system/memory/freeze.mjs
function Freeze(value) {
  return settings_exports.Get().immutableTypes ? Object.freeze(value) : value;
}

// ../pi/node_modules/typebox/build/system/memory/assign.mjs
function Assign(left, right) {
  Metrics.assign += 1;
  return Freeze({ ...left, ...right });
}

// ../pi/node_modules/typebox/build/system/memory/clone.mjs
function FromClassInstance(value) {
  return value;
}
function IsSchemaObject2(value) {
  return guard_exports.HasPropertyKey(value, "~kind") || guard_exports.HasPropertyKey(value, "~unsafe");
}
function FromSchemaObject(value) {
  const result = {};
  for (const key of guard_exports.Keys(value)) {
    if (guard_exports.IsUnsafePropertyKey(key))
      continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    descriptor.value = FromValue3(descriptor.value);
    if (guard_exports.IsEqual(descriptor.enumerable, true)) {
      result[key] = descriptor.value;
    } else {
      Object.defineProperty(result, key, descriptor);
    }
  }
  return result;
}
function FromPlainObject(value) {
  const result = {};
  for (const key of guard_exports.Keys(value)) {
    if (guard_exports.IsUnsafePropertyKey(key))
      continue;
    result[key] = FromValue3(value[key]);
  }
  for (const key of guard_exports.Symbols(value)) {
    result[key] = FromValue3(value[key]);
  }
  return result;
}
function FromObject3(value) {
  return guard_exports.IsClassInstance(value) ? FromClassInstance(value) : IsSchemaObject2(value) ? FromSchemaObject(value) : FromPlainObject(value);
}
function FromArray3(value) {
  return value.map((element) => FromValue3(element));
}
function FromTypedArray(value) {
  return value.slice();
}
function FromRegExp2(value) {
  return new RegExp(value.source, value.flags);
}
function FromMap(value) {
  return new Map(FromValue3([...value.entries()]));
}
function FromSet(value) {
  return new Set(FromValue3([...value.values()]));
}
function FromValue3(value) {
  return globals_exports.IsTypeArray(value) ? FromTypedArray(value) : globals_exports.IsRegExp(value) ? FromRegExp2(value) : globals_exports.IsMap(value) ? FromMap(value) : globals_exports.IsSet(value) ? FromSet(value) : guard_exports.IsArray(value) ? FromArray3(value) : guard_exports.IsObject(value) ? FromObject3(value) : value;
}
function Clone(value) {
  Metrics.clone += 1;
  return FromValue3(value);
}

// ../pi/node_modules/typebox/build/system/memory/create.mjs
function MergeHidden(left, right) {
  for (const key of Object.keys(right)) {
    Object.defineProperty(left, key, {
      configurable: true,
      writable: true,
      enumerable: false,
      value: right[key]
    });
  }
  return left;
}
function Merge(left, right) {
  return { ...left, ...right };
}
function Create(hidden, enumerable, options = {}) {
  Metrics.create += 1;
  const withOptions = Merge(enumerable, options);
  const withHidden = settings_exports.Get().enumerableKind ? Merge(withOptions, hidden) : MergeHidden(withOptions, hidden);
  return Freeze(withHidden);
}

// ../pi/node_modules/typebox/build/system/memory/discard.mjs
function Discard(value, propertyKeys) {
  Metrics.discard += 1;
  const result = {};
  for (const key of guard_exports.Keys(value)) {
    if (propertyKeys.includes(key))
      continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    descriptor.value = Clone(descriptor.value);
    Object.defineProperty(result, key, descriptor);
  }
  return Freeze(result);
}

// ../pi/node_modules/typebox/build/system/memory/update.mjs
function Update(current, hidden, enumerable) {
  Metrics.update += 1;
  const settings2 = settings_exports.Get();
  const result = Clone(current);
  for (const key of Object.keys(hidden)) {
    Object.defineProperty(result, key, {
      configurable: true,
      writable: true,
      enumerable: settings2.enumerableKind,
      value: hidden[key]
    });
  }
  for (const key of Object.keys(enumerable)) {
    Object.defineProperty(result, key, {
      configurable: true,
      enumerable: true,
      writable: true,
      value: enumerable[key]
    });
  }
  return Freeze(result);
}

// ../pi/node_modules/typebox/build/schema/errors.mjs
function Errors(...args2) {
  const [context, schema, value] = arguments_exports.Match(args2, {
    3: (context2, schema2, value2) => [context2, schema2, value2],
    2: (schema2, value2) => [{}, schema2, value2]
  });
  const stack = new Stack(context, schema);
  const errorContext = new ErrorContext();
  const result = ErrorSchema(stack, errorContext, "#", "", schema, value);
  const errors = errorContext.GetErrors();
  const locale2 = Get4();
  const localized = errors.map((error) => ({ ...error, message: locale2(error) }));
  return [result, localized];
}

// ../pi/node_modules/typebox/build/schema/check.mjs
function Check(...args2) {
  const [context, schema, value] = arguments_exports.Match(args2, {
    3: (context2, schema2, value2) => [context2, schema2, value2],
    2: (schema2, value2) => [{}, schema2, value2]
  });
  const stack = new Stack(context, schema);
  const checkContext = new CheckContext();
  return CheckSchema(stack, checkContext, schema, value);
}

// ../pi/node_modules/typebox/build/value/check/check.mjs
function Check2(...args2) {
  const [context, type, value] = arguments_exports.Match(args2, {
    3: (context2, type2, value2) => [context2, type2, value2],
    2: (type2, value2) => [{}, type2, value2]
  });
  return Check(context, type, value);
}

// ../pi/node_modules/typebox/build/value/errors/errors.mjs
function Errors2(...args2) {
  const [context, type, value] = arguments_exports.Match(args2, {
    3: (context2, type2, value2) => [context2, type2, value2],
    2: (type2, value2) => [{}, type2, value2]
  });
  const [_, errors] = Errors(context, type, value);
  return errors;
}

// ../pi/node_modules/typebox/build/value/assert/assert.mjs
var AssertError = class extends Error {
  constructor(source, value, errors) {
    super(source);
    Object.defineProperty(this, "cause", {
      value: { source, errors, value },
      writable: false,
      configurable: false,
      enumerable: false
    });
  }
};
function Assert(...args2) {
  const [context, type, value] = arguments_exports.Match(args2, {
    3: (context2, type2, value2) => [context2, type2, value2],
    2: (type2, value2) => [{}, type2, value2]
  });
  const check = Check2(context, type, value);
  if (!check)
    throw new AssertError("Assert", value, Errors2(context, type, value));
}

// ../pi/node_modules/typebox/build/type/types/schema.mjs
function IsKind(value, kind) {
  return guard_exports.IsObject(value) && guard_exports.HasPropertyKey(value, "~kind") && guard_exports.IsEqual(value["~kind"], kind);
}
function IsSchema2(value) {
  return guard_exports.IsObject(value);
}

// ../pi/node_modules/typebox/build/type/types/deferred.mjs
function Deferred(action, parameters, options) {
  return memory_exports.Create({ "~kind": "Deferred" }, { type: "deferred", action, parameters, options }, {});
}
function IsDeferred(value) {
  return IsKind(value, "Deferred");
}

// ../pi/node_modules/typebox/build/type/engine/readonly/instantiate_add.mjs
function AddReadonlyOperation(type) {
  return memory_exports.Update(type, { "~readonly": true }, {});
}
function AddReadonlyAction(type, options) {
  const result = memory_exports.Update(AddReadonlyOperation(type), {}, options);
  return result;
}
function AddReadonlyInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return AddReadonlyAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/engine/optional/instantiate_add.mjs
function AddOptionalOperation(type) {
  return memory_exports.Update(type, { "~optional": true }, {});
}
function AddOptionalAction(type, options) {
  const result = memory_exports.Update(AddOptionalOperation(type), {}, options);
  return result;
}
function AddOptionalInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return AddOptionalAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/types/array.mjs
function _Array_(items, options) {
  return memory_exports.Create({ "~kind": "Array" }, { type: "array", items }, options);
}
function IsArray2(value) {
  return IsKind(value, "Array");
}
function ArrayOptions(type) {
  return memory_exports.Discard(type, ["~kind", "type", "items"]);
}

// ../pi/node_modules/typebox/build/type/types/constructor.mjs
function Constructor(parameters, instanceType, options = {}) {
  return memory_exports.Create({ "~kind": "Constructor" }, { type: "constructor", parameters, instanceType }, options);
}
function IsConstructor2(value) {
  return IsKind(value, "Constructor");
}
function ConstructorOptions(type) {
  return memory_exports.Discard(type, ["~kind", "type", "parameters", "instanceType"]);
}

// ../pi/node_modules/typebox/build/type/types/function.mjs
function _Function_(parameters, returnType, options = {}) {
  return memory_exports.Create({ ["~kind"]: "Function" }, { type: "function", parameters, returnType }, options);
}
function IsFunction2(value) {
  return IsKind(value, "Function");
}
function FunctionOptions(type) {
  return memory_exports.Discard(type, ["~kind", "type", "parameters", "returnType"]);
}

// ../pi/node_modules/typebox/build/type/types/ref.mjs
function Ref2(ref, options) {
  return memory_exports.Create({ ["~kind"]: "Ref" }, { $ref: ref }, options);
}
function IsRef2(value) {
  return IsKind(value, "Ref");
}

// ../pi/node_modules/typebox/build/type/types/generic.mjs
function Generic(parameters, expression) {
  return memory_exports.Create({ "~kind": "Generic" }, { type: "generic", parameters, expression });
}
function IsGeneric(value) {
  return IsKind(value, "Generic");
}

// ../pi/node_modules/typebox/build/type/types/any.mjs
function Any(options) {
  return memory_exports.Create({ ["~kind"]: "Any" }, {}, options);
}
function IsAny(value) {
  return IsKind(value, "Any");
}

// ../pi/node_modules/typebox/build/type/types/never.mjs
var NeverPattern = "(?!)";
function Never(options) {
  return memory_exports.Create({ "~kind": "Never" }, { not: {} }, options);
}
function IsNever(value) {
  return IsKind(value, "Never");
}

// ../pi/node_modules/typebox/build/type/action/_add_optional.mjs
function AddOptionalDeferred(type, options = {}) {
  return Deferred("AddOptional", [type], options);
}
function AddOptional(type, options = {}) {
  return AddOptionalAction(type, options);
}

// ../pi/node_modules/typebox/build/type/types/_optional.mjs
function Optional(type) {
  return AddOptional(type);
}
function IsOptional(value) {
  return IsSchema2(value) && guard_exports.HasPropertyKey(value, "~optional");
}

// ../pi/node_modules/typebox/build/type/types/properties.mjs
function RequiredArray(properties) {
  return guard_exports.Keys(properties).filter((key) => !IsOptional(properties[key]));
}
function PropertyKeys(properties) {
  return guard_exports.Keys(properties);
}
function PropertyValues(properties) {
  return guard_exports.Values(properties);
}

// ../pi/node_modules/typebox/build/type/types/object.mjs
function _Object_(properties, options = {}) {
  const requiredKeys = RequiredArray(properties);
  const required = requiredKeys.length > 0 ? { required: requiredKeys } : {};
  return memory_exports.Create({ "~kind": "Object" }, { type: "object", ...required, properties }, options);
}
function IsObject2(value) {
  return IsKind(value, "Object");
}
function ObjectOptions(type) {
  return memory_exports.Discard(type, ["~kind", "type", "properties", "required"]);
}

// ../pi/node_modules/typebox/build/type/types/unknown.mjs
function Unknown(options) {
  return memory_exports.Create({ ["~kind"]: "Unknown" }, {}, options);
}
function IsUnknown(value) {
  return IsKind(value, "Unknown");
}

// ../pi/node_modules/typebox/build/type/types/cyclic.mjs
function Cyclic($defs, $ref, options) {
  const defs = guard_exports.Keys($defs).reduce((result, key) => {
    return { ...result, [key]: memory_exports.Update($defs[key], {}, { $id: key }) };
  }, {});
  return memory_exports.Create({ ["~kind"]: "Cyclic" }, { $defs: defs, $ref }, options);
}
function IsCyclic(value) {
  return IsKind(value, "Cyclic");
}

// ../pi/node_modules/typebox/build/type/types/unsafe.mjs
function Unsafe(schema) {
  return memory_exports.Update(schema, { ["~unsafe"]: null }, {});
}
function IsUnsafe(value) {
  return guard_exports.IsObjectNotArray(value) && guard_exports.HasPropertyKey(value, "~unsafe") && guard_exports.IsNull(value["~unsafe"]);
}

// ../pi/node_modules/typebox/build/type/types/infer.mjs
function Infer(...args2) {
  const [name2, extends_] = arguments_exports.Match(args2, {
    2: (name3, extends_2) => [name3, extends_2, extends_2],
    1: (name3) => [name3, Unknown(), Unknown()]
  });
  return memory_exports.Create({ ["~kind"]: "Infer" }, { type: "infer", name: name2, extends: extends_ }, {});
}
function IsInfer(value) {
  return IsKind(value, "Infer");
}

// ../pi/node_modules/typebox/build/type/types/dependent.mjs
function Dependent(if_, then_, else_, options = {}) {
  return memory_exports.Create({ "~kind": "Dependent" }, { if: if_, then: then_, else: else_ }, options);
}
function IsDependent(value) {
  return IsKind(value, "Dependent");
}
function DependentOptions(type) {
  return memory_exports.Discard(type, ["~kind", "if", "then", "else"]);
}

// ../pi/node_modules/typebox/build/type/engine/enum/typescript_enum_to_enum_values.mjs
function IsTypeScriptEnumLike(value) {
  return guard_exports.IsObjectNotArray(value);
}
function TypeScriptEnumToEnumValues(type) {
  const keys = guard_exports.Keys(type).filter((key) => isNaN(key));
  return keys.reduce((result, key) => [...result, type[key]], []);
}

// ../pi/node_modules/typebox/build/type/types/enum.mjs
function IsEnumValue(value) {
  return guard_exports.IsString(value) || guard_exports.IsNumber(value);
}
function Enum(value, options) {
  const values = IsTypeScriptEnumLike(value) ? TypeScriptEnumToEnumValues(value) : value;
  return memory_exports.Create({ "~kind": "Enum" }, { enum: values }, options);
}
function IsEnum2(value) {
  return IsKind(value, "Enum");
}

// ../pi/node_modules/typebox/build/type/types/intersect.mjs
function Intersect(types, options = {}) {
  return memory_exports.Create({ "~kind": "Intersect" }, { allOf: types }, options);
}
function IsIntersect(value) {
  return IsKind(value, "Intersect");
}
function IntersectOptions(type) {
  return memory_exports.Discard(type, ["~kind", "allOf"]);
}

// ../pi/node_modules/typebox/build/type/types/_codec.mjs
var EncodeBuilder = class {
  constructor(type, decode) {
    this.type = type;
    this.decode = decode;
  }
  Encode(callback) {
    const type = this.type;
    const decode = IsCodec(type) ? (value) => this.decode(type["~codec"].decode(value)) : this.decode;
    const encode = IsCodec(type) ? (value) => type["~codec"].encode(callback(value)) : callback;
    const codec = { decode, encode };
    return memory_exports.Update(this.type, { "~codec": codec }, {});
  }
};
var DecodeBuilder = class {
  constructor(type) {
    this.type = type;
  }
  Decode(callback) {
    return new EncodeBuilder(this.type, callback);
  }
};
function Codec(type) {
  return new DecodeBuilder(type);
}
function Decode2(type, callback) {
  return Codec(type).Decode(callback).Encode(() => {
    throw Error("Encode not implemented");
  });
}
function Encode2(type, callback) {
  return Codec(type).Decode(() => {
    throw Error("Decode not implemented");
  }).Encode(callback);
}
function IsCodec(value) {
  return IsSchema2(value) && guard_exports.HasPropertyKey(value, "~codec") && guard_exports.IsObject(value["~codec"]) && guard_exports.HasPropertyKey(value["~codec"], "encode") && guard_exports.HasPropertyKey(value["~codec"], "decode");
}

// ../pi/node_modules/typebox/build/type/types/_immutable.mjs
function Immutable(type) {
  return AddImmutable(type);
}
function IsImmutable(value) {
  return IsSchema2(value) && guard_exports.HasPropertyKey(value, "~immutable");
}

// ../pi/node_modules/typebox/build/type/action/_add_readonly.mjs
function AddReadonlyDeferred(type, options = {}) {
  return Deferred("AddReadonly", [type], options);
}
function AddReadonly(type, options = {}) {
  return AddReadonlyAction(type, options);
}

// ../pi/node_modules/typebox/build/type/types/_readonly.mjs
function Readonly(type) {
  return AddReadonly(type);
}
function IsReadonly(value) {
  return IsSchema2(value) && guard_exports.HasPropertyKey(value, "~readonly");
}

// ../pi/node_modules/typebox/build/type/types/_refine.mjs
function RefineAdd(type, refinement) {
  const refinements = IsRefine2(type) ? [...type["~refine"], refinement] : [refinement];
  return memory_exports.Update(type, { "~refine": refinements }, {});
}
function Refine(...args2) {
  const [type, check, error] = arguments_exports.Match(args2, {
    3: (type2, check2, error2) => [type2, check2, error2],
    2: (type2, check2) => [type2, check2, () => "Refine Error"]
  });
  return RefineAdd(type, { check, error });
}
function IsRefinement(value) {
  return guard_exports.IsObjectNotArray(value) && guard_exports.HasPropertyKey(value, "check") && guard_exports.HasPropertyKey(value, "error") && guard_exports.IsFunction(value.check) && guard_exports.IsFunction(value.error);
}
function IsRefine2(value) {
  return IsSchema2(value) && guard_exports.HasPropertyKey(value, "~refine") && guard_exports.IsArray(value["~refine"]) && guard_exports.Every(value["~refine"], 0, (value2) => IsRefinement(value2));
}

// ../pi/node_modules/typebox/build/type/types/bigint.mjs
var BigIntPattern = "-?(?:0|[1-9][0-9]*)n";
function BigInt2(options) {
  return memory_exports.Create({ "~kind": "BigInt" }, { type: "bigint" }, options);
}
function IsBigInt2(value) {
  return IsKind(value, "BigInt");
}

// ../pi/node_modules/typebox/build/type/types/boolean.mjs
function Boolean2(options) {
  return memory_exports.Create({ "~kind": "Boolean" }, { type: "boolean" }, options);
}
function IsBoolean3(value) {
  return IsKind(value, "Boolean");
}

// ../pi/node_modules/typebox/build/type/types/identifier.mjs
function Identifier(name2) {
  return memory_exports.Create({ "~kind": "Identifier" }, { name: name2 });
}
function IsIdentifier(value) {
  return IsKind(value, "Identifier");
}

// ../pi/node_modules/typebox/build/type/types/integer.mjs
var IntegerPattern = "-?(?:0|[1-9][0-9]*)";
function Integer(options) {
  return memory_exports.Create({ "~kind": "Integer" }, { type: "integer" }, options);
}
function IsInteger2(value) {
  return IsKind(value, "Integer");
}

// ../pi/node_modules/typebox/build/type/types/literal.mjs
var InvalidLiteralValue = class extends Error {
  constructor(value) {
    super(`Invalid Literal value`);
    Object.defineProperty(this, "cause", {
      value: { value },
      writable: false,
      configurable: false,
      enumerable: false
    });
  }
};
function LiteralTypeName(value) {
  return guard_exports.IsBigInt(value) ? "bigint" : guard_exports.IsBoolean(value) ? "boolean" : guard_exports.IsNumber(value) ? "number" : guard_exports.IsString(value) ? "string" : (() => {
    throw new InvalidLiteralValue(value);
  })();
}
function Literal(value, options) {
  return memory_exports.Create({ "~kind": "Literal" }, { type: LiteralTypeName(value), const: value }, options);
}
function IsLiteralValue(value) {
  return guard_exports.IsBigInt(value) || guard_exports.IsBoolean(value) || guard_exports.IsNumber(value) || guard_exports.IsString(value);
}
function IsLiteralBigInt(value) {
  return IsLiteral(value) && guard_exports.IsBigInt(value.const);
}
function IsLiteralBoolean(value) {
  return IsLiteral(value) && guard_exports.IsBoolean(value.const);
}
function IsLiteralNumber(value) {
  return IsLiteral(value) && guard_exports.IsNumber(value.const);
}
function IsLiteralString(value) {
  return IsLiteral(value) && guard_exports.IsString(value.const);
}
function IsLiteral(value) {
  return IsKind(value, "Literal");
}

// ../pi/node_modules/typebox/build/type/types/null.mjs
function Null(options) {
  return memory_exports.Create({ "~kind": "Null" }, { type: "null" }, options);
}
function IsNull2(value) {
  return IsKind(value, "Null");
}

// ../pi/node_modules/typebox/build/type/types/number.mjs
var NumberPattern = "-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?";
function Number2(options) {
  return memory_exports.Create({ "~kind": "Number" }, { type: "number" }, options);
}
function IsNumber3(value) {
  return IsKind(value, "Number");
}

// ../pi/node_modules/typebox/build/type/types/symbol.mjs
function Symbol2(options) {
  return memory_exports.Create({ "~kind": "Symbol" }, { type: "symbol" }, options);
}
function IsSymbol2(value) {
  return IsKind(value, "Symbol");
}

// ../pi/node_modules/typebox/build/type/types/parameter.mjs
function Parameter(...args2) {
  const [name2, extends_, equals] = arguments_exports.Match(args2, {
    3: (name3, extends_2, equals2) => [name3, extends_2, equals2],
    2: (name3, extends_2) => [name3, extends_2, extends_2],
    1: (name3) => [name3, Unknown(), Unknown()]
  });
  return memory_exports.Create({ "~kind": "Parameter" }, { name: name2, extends: extends_, equals }, {});
}
function IsParameter(value) {
  return IsKind(value, "Parameter");
}

// ../pi/node_modules/typebox/build/type/types/string.mjs
var StringPattern = ".*";
function String2(options) {
  return memory_exports.Create({ "~kind": "String" }, { type: "string" }, options);
}
function IsString3(value) {
  return IsKind(value, "String");
}

// ../pi/node_modules/typebox/build/type/types/union.mjs
function Union(anyOf, options = {}) {
  return memory_exports.Create({ "~kind": "Union" }, { anyOf }, options);
}
function IsUnion(value) {
  return IsKind(value, "Union");
}
function UnionOptions(type) {
  return memory_exports.Discard(type, ["~kind", "anyOf"]);
}

// ../pi/node_modules/typebox/build/type/engine/patterns/pattern.mjs
function ParsePatternIntoTypes(pattern) {
  const parsed = Pattern(pattern);
  const result = guard_exports.IsEqual(parsed.length, 2) ? parsed[0] : [];
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/template_literal/is_finite.mjs
function FromLiteral(_value) {
  return true;
}
function FromTypesReduce(types) {
  return guard_exports.ShiftLeft(types, (left, right) => FromType(left) ? FromTypesReduce(right) : false, () => true);
}
function FromTypes(types) {
  const result = guard_exports.IsEqual(types.length, 0) ? false : FromTypesReduce(types);
  return result;
}
function FromType(type) {
  return IsUnion(type) ? FromTypes(type.anyOf) : IsLiteral(type) ? FromLiteral(type.const) : false;
}
function IsTemplateLiteralFinite(types) {
  const result = FromTypes(types);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/template_literal/create.mjs
function TemplateLiteralCreate(pattern) {
  return memory_exports.Create({ ["~kind"]: "TemplateLiteral" }, { type: "string", pattern }, {});
}

// ../pi/node_modules/typebox/build/type/engine/template_literal/decode.mjs
function FromLiteralPush(variants, value, result = []) {
  return guard_exports.ShiftLeft(variants, (left, right) => FromLiteralPush(right, value, [...result, `${left}${value}`]), () => result);
}
function FromLiteral2(variants, value) {
  return guard_exports.IsEqual(variants.length, 0) ? [`${value}`] : FromLiteralPush(variants, value);
}
function FromUnion(variants, types, result = []) {
  return guard_exports.ShiftLeft(types, (left, right) => FromUnion(variants, right, [...result, ...FromType2(variants, left)]), () => result);
}
function FromType2(variants, type) {
  const result = IsUnion(type) ? FromUnion(variants, type.anyOf) : IsLiteral(type) ? FromLiteral2(variants, type.const) : Unreachable();
  return result;
}
function DecodeFromSpan(variants, types) {
  return guard_exports.ShiftLeft(types, (left, right) => DecodeFromSpan(FromType2(variants, left), right), () => variants);
}
function VariantsToLiterals(variants) {
  return variants.map((variant) => Literal(variant));
}
function DecodeTypesAsUnion(types) {
  const variants = DecodeFromSpan([], types);
  const literals = VariantsToLiterals(variants);
  const result = Union(literals);
  return result;
}
function DecodeTypes(types) {
  return guard_exports.IsEqual(types.length, 0) ? Unreachable() : (
    // Literal('') :
    guard_exports.IsEqual(types.length, 1) && IsLiteral(types[0]) ? types[0] : DecodeTypesAsUnion(types)
  );
}
function TemplateLiteralDecodeUnsafe(pattern) {
  const types = ParsePatternIntoTypes(pattern);
  const result = guard_exports.IsEqual(types.length, 0) ? String2() : IsTemplateLiteralFinite(types) ? DecodeTypes(types) : TemplateLiteralCreate(pattern);
  return result;
}
function TemplateLiteralDecode(pattern) {
  const decoded = TemplateLiteralDecodeUnsafe(pattern);
  const result = IsTemplateLiteral(decoded) ? String2() : decoded;
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/record/record_create.mjs
function CreateRecord(key, value) {
  const type = "object";
  const patternProperties = { [key]: value };
  return memory_exports.Create({ ["~kind"]: "Record" }, { type, patternProperties });
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key_any.mjs
function FromAnyKey(value) {
  return CreateRecord(StringKey, value);
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key_boolean.mjs
function FromBooleanKey(value) {
  return _Object_({ true: value, false: value });
}

// ../pi/node_modules/typebox/build/type/types/tuple.mjs
function Tuple(types, options = {}) {
  const [items, minItems, additionalItems] = [types, types.length, false];
  return memory_exports.Create({ ["~kind"]: "Tuple" }, { type: "array", additionalItems, items, minItems }, options);
}
function IsTuple(value) {
  return IsKind(value, "Tuple");
}
function TupleOptions(type) {
  return memory_exports.Discard(type, ["~kind", "type", "items", "minItems", "additionalItems"]);
}

// ../pi/node_modules/typebox/build/type/engine/readonly/instantiate_remove.mjs
function RemoveReadonlyOperation(type) {
  return memory_exports.Discard(type, ["~readonly"]);
}
function RemoveReadonlyAction(type, options) {
  const result = memory_exports.Update(RemoveReadonlyOperation(type), {}, options);
  return result;
}
function RemoveReadonlyInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return RemoveReadonlyAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/_remove_readonly.mjs
function RemoveReadonlyDeferred(type, options = {}) {
  return Deferred("RemoveReadonly", [type], options);
}
function RemoveReadonly(type, options = {}) {
  return RemoveReadonlyAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/optional/instantiate_remove.mjs
function RemoveOptionalOperation(type) {
  return memory_exports.Discard(type, ["~optional"]);
}
function RemoveOptionalAction(type, options) {
  const result = memory_exports.Update(RemoveOptionalOperation(type), {}, options);
  return result;
}
function RemoveOptionalInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return RemoveOptionalAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/_remove_optional.mjs
function RemoveOptionalDeferred(type, options = {}) {
  return Deferred("RemoveOptional", [type], options);
}
function RemoveOptional(type, options = {}) {
  return RemoveOptionalAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/tuple/to_object.mjs
function TupleElementsToProperties(types) {
  const result = types.reduceRight((result2, right, index) => {
    return { [index]: right, ...result2 };
  }, {});
  return result;
}
function TupleToObject(type) {
  const properties = TupleElementsToProperties(type.items);
  const result = _Object_(properties);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/evaluate/composite.mjs
function CanComposite(type) {
  return IsObject2(type) || IsTuple(type);
}
function IsReadonlyProperty(left, right) {
  return IsReadonly(left) ? IsReadonly(right) ? true : false : false;
}
function IsOptionalProperty(left, right) {
  return IsOptional(left) ? IsOptional(right) ? true : false : false;
}
function CompositeProperty(left, right) {
  const isReadonly = IsReadonlyProperty(left, right);
  const isOptional = IsOptionalProperty(left, right);
  const evaluated = EvaluateIntersect([left, right]);
  const property = RemoveReadonly(RemoveOptional(evaluated));
  return isReadonly && isOptional ? AddReadonly(AddOptional(property)) : isReadonly && !isOptional ? AddReadonly(property) : !isReadonly && isOptional ? AddOptional(property) : property;
}
function CompositePropertyKey(left, right, key) {
  return key in left ? key in right ? CompositeProperty(left[key], right[key]) : left[key] : key in right ? right[key] : Never();
}
function CompositeProperties(left, right) {
  const keys = /* @__PURE__ */ new Set([...guard_exports.Keys(left), ...guard_exports.Keys(right)]);
  const result = [...keys].reduce((result2, key) => {
    return { ...result2, [key]: CompositePropertyKey(left, right, key) };
  }, {});
  return result;
}
function GetProperties(type) {
  const result = IsObject2(type) ? type.properties : IsTuple(type) ? TupleElementsToProperties(type.items) : {};
  return result;
}
function Composite(left, right) {
  const leftProperties = GetProperties(left);
  const rightProperties = GetProperties(right);
  const properties = CompositeProperties(leftProperties, rightProperties);
  const result = _Object_(properties);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/evaluate/narrow.mjs
function NarrowCompareRule(left, right) {
  const result = Compare(left, right);
  return guard_exports.IsEqual(result, CompareResultLeftInside) ? left : guard_exports.IsEqual(result, CompareResultRightInside) ? right : guard_exports.IsEqual(result, CompareResultEqual) ? right : Never();
}
function NarrowCompositeRule(left, right) {
  const canCompositeLeft = CanComposite(left);
  const canCompositeRight = CanComposite(right);
  return canCompositeLeft && canCompositeRight ? Composite(left, right) : canCompositeLeft && !canCompositeRight ? left : !canCompositeLeft && canCompositeRight ? right : NarrowCompareRule(left, right);
}
function Narrow(left, right) {
  return IsNever(left) ? left : IsAny(left) ? left : IsUnknown(left) ? right : IsNever(right) ? right : IsAny(right) ? right : IsUnknown(right) ? left : NarrowCompositeRule(left, right);
}

// ../pi/node_modules/typebox/build/type/engine/evaluate/distribute.mjs
function ShouldEvaluate(left, right) {
  const result = IsUnion(left) || IsUnion(right);
  return result;
}
function DistributeOperation(left, right) {
  const evaluatedLeft = EvaluateType(left);
  const evaluatedRight = EvaluateType(right);
  const shouldEvaluate = ShouldEvaluate(evaluatedLeft, evaluatedRight);
  const result = shouldEvaluate ? EvaluateIntersect([evaluatedLeft, evaluatedRight]) : Narrow(evaluatedLeft, evaluatedRight);
  return result;
}
function DistributeType(type, types, result = []) {
  return guard_exports.ShiftLeft(types, (left, right) => DistributeType(type, right, [...result, DistributeOperation(left, type)]), () => guard_exports.IsEqual(result.length, 0) ? [type] : result);
}
function DistributeUnion(types, distribution, result = []) {
  return guard_exports.ShiftLeft(types, (left, right) => DistributeUnion(right, distribution, [...result, ...Distribute([left], distribution)]), () => result);
}
function Distribute(types, result = []) {
  return guard_exports.ShiftLeft(types, (left, right) => IsUnion(left) ? Distribute(right, DistributeUnion(left.anyOf, result)) : Distribute(right, DistributeType(left, result)), () => result);
}

// ../pi/node_modules/typebox/build/type/engine/exclude/operation.mjs
function ExcludeType(left, right) {
  const check = Extends({}, left, right);
  const result = result_exports.IsExtendsTrueLike(check) ? [] : [left];
  return result;
}
function ExcludeUnion(left, right, result = []) {
  return guard_exports.ShiftLeft(left, (head2, tail) => ExcludeUnion(tail, right, [...result, ...ExcludeType(head2, right)]), () => result);
}
function ExcludeOperation(left, right) {
  const evaluated = EvaluateType(left);
  const canonical2 = IsUnion(evaluated) ? evaluated.anyOf : [evaluated];
  const remaining = ExcludeUnion(canonical2, right);
  const result = EvaluateUnion(remaining);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/evaluate/evaluate.mjs
function EvaluateDependent(if_, then_, else_) {
  const intersected = EvaluateIntersect([if_, then_]);
  const excluded = ExcludeOperation(else_, if_);
  const result = EvaluateUnion([intersected, excluded]);
  return result;
}
function EvaluateEnum(values, result = []) {
  return guard_exports.ShiftLeft(values, (left, right) => EvaluateEnum(right, [...result, Literal(left)]), () => EvaluateUnion(result));
}
function EvaluateIntersect(types) {
  const distribution = Distribute(types);
  const broadend = Broaden(distribution);
  const result = EvaluateUnion(broadend);
  return result;
}
function EvaluateTemplateLiteral(pattern) {
  const evaluated = TemplateLiteralDecode(pattern);
  const result = EvaluateType(evaluated);
  return result;
}
function EvaluateUnion(types) {
  const broadend = Broaden(types);
  const result = EvaluateUnionFast(broadend);
  return result;
}
function EvaluateType(type) {
  const result = IsDependent(type) ? EvaluateDependent(type.if, type.then, type.else) : IsEnum2(type) ? EvaluateEnum(type.enum) : IsIntersect(type) ? EvaluateIntersect(type.allOf) : IsTemplateLiteral(type) ? EvaluateTemplateLiteral(type.pattern) : IsUnion(type) ? EvaluateUnion(type.anyOf) : type;
  return result;
}
function EvaluateUnionFast(types) {
  const result = guard_exports.IsEqual(types.length, 1) ? types[0] : guard_exports.IsEqual(types.length, 0) ? Never() : Union(types);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key_enum.mjs
function FromEnumKey(values, value) {
  const unionKey = EvaluateEnum(values);
  const result = FromKey(unionKey, value);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key_integer.mjs
function FromIntegerKey(_key, value) {
  const result = CreateRecord(IntegerKey, value);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key_intersect.mjs
function FromIntersectKey(types, value) {
  const evaluatedKey = EvaluateIntersect(types);
  const result = FromKey(evaluatedKey, value);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key_literal.mjs
function FromLiteralKey(key, value) {
  return guard_exports.IsString(key) || guard_exports.IsNumber(key) ? _Object_({ [key]: value }) : guard_exports.IsEqual(key, false) ? _Object_({ false: value }) : guard_exports.IsEqual(key, true) ? _Object_({ true: value }) : _Object_({});
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key_number.mjs
function FromNumberKey(_key, value) {
  const result = CreateRecord(NumberKey, value);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key_string.mjs
function FromStringKey(key, value) {
  return guard_exports.HasPropertyKey(key, "pattern") && (guard_exports.IsString(key.pattern) || key.pattern instanceof RegExp) ? CreateRecord(key.pattern.toString(), value) : CreateRecord(StringKey, value);
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key_template_literal.mjs
function FromTemplateKey(pattern, value) {
  const types = ParsePatternIntoTypes(pattern);
  const finite = IsTemplateLiteralFinite(types);
  const result = finite ? FromKey(EvaluateTemplateLiteral(pattern), value) : CreateRecord(pattern, value);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/evaluate/flatten.mjs
function FlattenType(type) {
  const result = IsUnion(type) ? Flatten(type.anyOf) : [type];
  return result;
}
function Flatten(types, result = []) {
  return guard_exports.ShiftLeft(types, (left, right) => Flatten(right, [...result, ...FlattenType(left)]), () => result);
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key_union.mjs
function StringOrNumberCheck(types) {
  return types.some((type) => IsString3(type) || IsNumber3(type) || IsInteger2(type));
}
function TryBuildRecord(types, value) {
  return guard_exports.IsEqual(StringOrNumberCheck(types), true) ? CreateRecord(StringKey, value) : void 0;
}
function CreateProperties(types, value) {
  return types.reduce((result, left) => {
    return IsLiteral(left) && (guard_exports.IsString(left.const) || guard_exports.IsNumber(left.const)) ? { ...result, [left.const]: value } : result;
  }, {});
}
function CreateObject(types, value) {
  const properties = CreateProperties(types, value);
  const result = _Object_(properties);
  return result;
}
function FromUnionKey(types, value) {
  const flattened = Flatten(types);
  const record = TryBuildRecord(flattened, value);
  return IsSchema2(record) ? record : CreateObject(flattened, value);
}

// ../pi/node_modules/typebox/build/type/engine/record/from_key.mjs
function FromKey(key, value) {
  const result = IsAny(key) ? FromAnyKey(value) : IsBoolean3(key) ? FromBooleanKey(value) : IsEnum2(key) ? FromEnumKey(key.enum, value) : IsInteger2(key) ? FromIntegerKey(key, value) : IsIntersect(key) ? FromIntersectKey(key.allOf, value) : IsLiteral(key) ? FromLiteralKey(key.const, value) : IsNumber3(key) ? FromNumberKey(key, value) : IsUnion(key) ? FromUnionKey(key.anyOf, value) : IsString3(key) ? FromStringKey(key, value) : IsTemplateLiteral(key) ? FromTemplateKey(key.pattern, value) : _Object_({});
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/record/instantiate.mjs
function RecordAction(key, value, options) {
  const result = CanInstantiate([key]) ? memory_exports.Update(FromKey(key, value), {}, options) : RecordDeferred(key, value, options);
  return result;
}
function RecordInstantiate(context, state, key, value, options) {
  const instantiatedKey = InstantiateType(context, state, key);
  const instantiatedValue = InstantiateType(context, state, value);
  return RecordAction(instantiatedKey, instantiatedValue, options);
}

// ../pi/node_modules/typebox/build/type/types/record.mjs
var IntegerKey = `^${IntegerPattern}$`;
var NumberKey = `^${NumberPattern}$`;
var StringKey = `^${StringPattern}$`;
function RecordDeferred(key, value, options = {}) {
  return Deferred("Record", [key, value], options);
}
function Record(key, value, options = {}) {
  return RecordAction(key, value, options);
}
function RecordFromPattern(pattern, value) {
  return CreateRecord(pattern, value);
}
function RecordPatternToType(pattern) {
  const result = guard_exports.IsEqual(pattern, StringKey) ? String2() : guard_exports.IsEqual(pattern, IntegerKey) ? Integer() : guard_exports.IsEqual(pattern, NumberKey) ? Number2() : TemplateLiteralDecodeUnsafe(pattern);
  return result;
}
function RecordPattern(type) {
  return guard_exports.Keys(type.patternProperties)[0];
}
function RecordKey(type) {
  const pattern = RecordPattern(type);
  const result = RecordPatternToType(pattern);
  return result;
}
function RecordValue(type) {
  return type.patternProperties[RecordPattern(type)];
}
function IsRecord(value) {
  return IsKind(value, "Record");
}

// ../pi/node_modules/typebox/build/type/types/rest.mjs
function Rest(type) {
  return memory_exports.Create({ "~kind": "Rest" }, { type: "rest", items: type }, {});
}
function IsRest(value) {
  return IsKind(value, "Rest");
}

// ../pi/node_modules/typebox/build/type/types/this.mjs
function This(options) {
  return memory_exports.Create({ ["~kind"]: "This" }, { $ref: "#" }, options);
}
function IsThis(value) {
  return IsKind(value, "This");
}

// ../pi/node_modules/typebox/build/type/types/undefined.mjs
function Undefined(options) {
  return memory_exports.Create({ "~kind": "Undefined" }, { type: "undefined" }, options);
}
function IsUndefined2(value) {
  return IsKind(value, "Undefined");
}

// ../pi/node_modules/typebox/build/type/types/void.mjs
function Void(options) {
  return memory_exports.Create({ "~kind": "Void" }, { type: "void" }, options);
}
function IsVoid(value) {
  return IsKind(value, "Void");
}

// ../pi/node_modules/typebox/build/type/script/mapping.mjs
function IntrinsicOrCall(ref, parameters) {
  return guard_exports.IsEqual(ref, "Array") ? _Array_(parameters[0]) : guard_exports.IsEqual(ref, "Capitalize") ? CapitalizeDeferred(parameters[0]) : guard_exports.IsEqual(ref, "ConstructorParameters") ? ConstructorParametersDeferred(parameters[0]) : guard_exports.IsEqual(ref, "Evaluate") ? EvaluateDeferred(parameters[0]) : guard_exports.IsEqual(ref, "Exclude") ? ExcludeDeferred(parameters[0], parameters[1]) : guard_exports.IsEqual(ref, "Extract") ? ExtractDeferred(parameters[0], parameters[1]) : guard_exports.IsEqual(ref, "Index") ? IndexDeferred(parameters[0], parameters[1]) : guard_exports.IsEqual(ref, "InstanceType") ? InstanceTypeDeferred(parameters[0]) : guard_exports.IsEqual(ref, "Lowercase") ? LowercaseDeferred(parameters[0]) : guard_exports.IsEqual(ref, "NonNullable") ? NonNullableDeferred(parameters[0]) : guard_exports.IsEqual(ref, "Omit") ? OmitDeferred(parameters[0], parameters[1]) : guard_exports.IsEqual(ref, "Parameters") ? ParametersDeferred(parameters[0]) : guard_exports.IsEqual(ref, "Partial") ? PartialDeferred(parameters[0]) : guard_exports.IsEqual(ref, "Pick") ? PickDeferred(parameters[0], parameters[1]) : guard_exports.IsEqual(ref, "Readonly") ? ReadonlyObjectDeferred(parameters[0]) : guard_exports.IsEqual(ref, "KeyOf") ? KeyOfDeferred(parameters[0]) : guard_exports.IsEqual(ref, "Record") ? RecordDeferred(parameters[0], parameters[1]) : guard_exports.IsEqual(ref, "Required") ? RequiredDeferred(parameters[0]) : guard_exports.IsEqual(ref, "ReturnType") ? ReturnTypeDeferred(parameters[0]) : guard_exports.IsEqual(ref, "Uncapitalize") ? UncapitalizeDeferred(parameters[0]) : guard_exports.IsEqual(ref, "Uppercase") ? UppercaseDeferred(parameters[0]) : CallConstruct(Ref2(ref), parameters);
}
function Unreachable2() {
  throw Error("Unreachable");
}
function DelimitedDecode(input, result = []) {
  return guard_exports.ShiftLeft(input, (left, right) => DelimitedDecode(right, [...result, left[1]]), () => result);
}
function Delimited(input) {
  return guard_exports.IsEqual(input.length, 3) ? [input[0], ...DelimitedDecode(input[1])] : [];
}
function GenericParameterExtendsEqualsMapping(input) {
  return Parameter(input[0], input[2], input[4]);
}
function GenericParameterExtendsMapping(input) {
  return Parameter(input[0], input[2], input[2]);
}
function GenericParameterEqualsMapping(input) {
  return Parameter(input[0], Unknown(), input[2]);
}
function GenericParameterIdentifierMapping(input) {
  return Parameter(input, Unknown(), Unknown());
}
function GenericParameterMapping(input) {
  return input;
}
function GenericParameterListMapping(input) {
  return Delimited(input);
}
function GenericParametersMapping(input) {
  return input[1];
}
function GenericCallArgumentListMapping(input) {
  return Delimited(input);
}
function GenericCallArgumentsMapping(input) {
  return input[1];
}
function GenericCallMapping(input) {
  return IntrinsicOrCall(input[0], input[1]);
}
function OptionalSemiColonMapping(input) {
  return null;
}
function KeywordStringMapping(input) {
  return String2();
}
function KeywordNumberMapping(input) {
  return Number2();
}
function KeywordBooleanMapping(input) {
  return Boolean2();
}
function KeywordUndefinedMapping(input) {
  return Undefined();
}
function KeywordNullMapping(input) {
  return Null();
}
function KeywordIntegerMapping(input) {
  return Integer();
}
function KeywordBigIntMapping(input) {
  return BigInt2();
}
function KeywordUnknownMapping(input) {
  return Unknown();
}
function KeywordAnyMapping(input) {
  return Any();
}
function KeywordObjectMapping(input) {
  return _Object_({});
}
function KeywordNeverMapping(input) {
  return Never();
}
function KeywordSymbolMapping(input) {
  return Symbol2();
}
function KeywordVoidMapping(input) {
  return Void();
}
function KeywordThisMapping(input) {
  return This();
}
function LiteralBigIntMapping(input) {
  return Literal(BigInt(input));
}
function LiteralBooleanMapping(input) {
  return Literal(guard_exports.IsEqual(input, "true"));
}
function LiteralNumberMapping(input) {
  return Literal(parseFloat(input));
}
function LiteralStringMapping(input) {
  return Literal(input);
}
function TemplateInterpolateMapping(input) {
  return input[1];
}
function TemplateSpanMapping(input) {
  return Literal(input);
}
function TemplateBodyMapping(input) {
  return guard_exports.IsEqual(input.length, 3) ? [input[0], input[1], ...input[2]] : [input[0]];
}
function TemplateLiteralTypesMapping(input) {
  return input[1];
}
function TemplateLiteralMapping(input) {
  return TemplateLiteralDeferred(input);
}
function DependentMapping(input) {
  return guard_exports.IsEqual(input.length, 6) ? Dependent(input[1], input[3], input[5]) : Dependent(input[1], input[3], Unknown());
}
function KeyOfMapping(input) {
  return input.length > 0;
}
function IndexArrayMapping(input) {
  return input.reduce((result, current) => {
    return guard_exports.IsEqual(current.length, 3) ? [...result, [current[1]]] : [...result, []];
  }, []);
}
function ExtendsMapping(input) {
  return guard_exports.IsEqual(input.length, 6) ? [input[1], input[3], input[5]] : [];
}
function BaseMapping(input) {
  return guard_exports.IsArray(input) && guard_exports.IsEqual(input.length, 3) ? input[1] : input;
}
function WithMapping(input) {
  return guard_exports.IsEqual(input.length, 2) ? input[1] : [];
}
function FactorIndexArray(Type2, indexArray) {
  return indexArray.reduce((result, left) => {
    const _left = left;
    return guard_exports.IsEqual(_left.length, 1) ? IndexDeferred(result, _left[0]) : guard_exports.IsEqual(_left.length, 0) ? _Array_(result) : Unreachable2();
  }, Type2);
}
function FactorExtends(type, extend) {
  return guard_exports.IsEqual(extend.length, 3) ? ConditionalDeferred(type, extend[0], extend[1], extend[2]) : type;
}
function FactorWith(type, withClause) {
  return guard_exports.IsArray(withClause) && guard_exports.IsEqual(withClause.length, 0) ? type : WithDeferred(type, withClause);
}
function FactorMapping(input) {
  const [keyOf, type, indexArray, extend, withClause] = input;
  return FactorWith(keyOf ? FactorExtends(KeyOfDeferred(FactorIndexArray(type, indexArray)), extend) : FactorExtends(FactorIndexArray(type, indexArray), extend), withClause);
}
function ExprBinaryMapping(left, rest) {
  return guard_exports.IsEqual(rest.length, 3) ? (() => {
    const [operator, right, next] = rest;
    const Schema = ExprBinaryMapping(right, next);
    if (guard_exports.IsEqual(operator, "&")) {
      return IsIntersect(Schema) ? Intersect([left, ...Schema.allOf]) : Intersect([left, Schema]);
    }
    if (guard_exports.IsEqual(operator, "|")) {
      return IsUnion(Schema) ? Union([left, ...Schema.anyOf]) : Union([left, Schema]);
    }
    Unreachable2();
  })() : left;
}
function ExprTermTailMapping(input) {
  return input;
}
function ExprTermMapping(input) {
  const [left, rest] = input;
  return ExprBinaryMapping(left, rest);
}
function ExprTailMapping(input) {
  return input;
}
function ExprMapping(input) {
  const [left, rest] = input;
  return ExprBinaryMapping(left, rest);
}
function ExprReadonlyMapping(input) {
  return AddImmutableDeferred(input[1]);
}
function ExprPipeMapping(input) {
  return input[1];
}
function GenericTypeMapping(input) {
  return Generic(input[0], input[2]);
}
function InferTypeMapping(input) {
  return guard_exports.IsEqual(input.length, 4) ? Infer(input[1], input[3]) : guard_exports.IsEqual(input.length, 2) ? Infer(input[1], Unknown()) : Unreachable2();
}
function TypeMapping(input) {
  return input;
}
function PropertyKeyNumberMapping(input) {
  return `${input}`;
}
function PropertyKeyIdentMapping(input) {
  return input;
}
function PropertyKeyQuotedMapping(input) {
  return input;
}
function PropertyKeyIndexMapping(input) {
  return IsInteger2(input[3]) ? IntegerKey : IsNumber3(input[3]) ? NumberKey : IsSymbol2(input[3]) ? StringKey : IsString3(input[3]) ? StringKey : Unreachable2();
}
function PropertyKeyMapping(input) {
  return input;
}
function ReadonlyMapping(input) {
  return input.length > 0;
}
function OptionalMapping(input) {
  return input.length > 0;
}
function PropertyMapping(input) {
  const [isReadonly, key, isOptional, _colon, type] = input;
  return {
    [key]: isReadonly && isOptional ? AddReadonlyDeferred(AddOptionalDeferred(type)) : isReadonly && !isOptional ? AddReadonlyDeferred(type) : !isReadonly && isOptional ? AddOptionalDeferred(type) : type
  };
}
function PropertyDelimiterMapping(input) {
  return input;
}
function PropertyListMapping(input) {
  return Delimited(input);
}
function PropertiesReduce(propertyList) {
  return propertyList.reduce((result, left) => {
    const isPatternProperties = guard_exports.HasPropertyKey(left, IntegerKey) || guard_exports.HasPropertyKey(left, NumberKey) || guard_exports.HasPropertyKey(left, StringKey);
    return isPatternProperties ? [result[0], memory_exports.Assign(result[1], left)] : [memory_exports.Assign(result[0], left), result[1]];
  }, [{}, {}]);
}
function PropertiesMapping(input) {
  return PropertiesReduce(input[1]);
}
function _Object_Mapping(input) {
  const [properties, patternProperties] = input;
  const options = guard_exports.IsEqual(guard_exports.Keys(patternProperties).length, 0) ? {} : { patternProperties };
  return _Object_(properties, options);
}
function ElementNamedMapping(input) {
  return guard_exports.IsEqual(input.length, 5) ? AddReadonlyDeferred(AddOptionalDeferred(input[4])) : guard_exports.IsEqual(input.length, 3) ? input[2] : guard_exports.IsEqual(input.length, 4) ? guard_exports.IsEqual(input[2], "readonly") ? AddReadonlyDeferred(input[3]) : AddOptionalDeferred(input[3]) : Unreachable2();
}
function ElementBaseMapping(input) {
  if (!guard_exports.IsArray(input) || !guard_exports.IsEqual(input.length, 3))
    return input;
  const [isReadonly, type, isOptional] = input;
  return isReadonly && isOptional ? AddReadonlyDeferred(AddOptionalDeferred(type)) : isReadonly && !isOptional ? AddReadonlyDeferred(type) : !isReadonly && isOptional ? AddOptionalDeferred(type) : type;
}
function ElementMapping(input) {
  return guard_exports.IsEqual(input.length, 2) ? Rest(input[1]) : guard_exports.IsEqual(input.length, 1) ? input[0] : Unreachable2();
}
function ElementListMapping(input) {
  return Delimited(input);
}
function _Tuple_Mapping(input) {
  return Tuple(input[1]);
}
function ParameterReadonlyOptionalMapping(input) {
  return AddReadonlyDeferred(AddOptionalDeferred(input[4]));
}
function ParameterReadonlyMapping(input) {
  return AddReadonlyDeferred(input[3]);
}
function ParameterOptionalMapping(input) {
  return AddOptionalDeferred(input[3]);
}
function ParameterTypeMapping(input) {
  return input[2];
}
function ParameterBaseMapping(input) {
  return input;
}
function ParameterMapping(input) {
  return guard_exports.IsEqual(input.length, 2) ? Rest(input[1]) : guard_exports.IsEqual(input.length, 1) ? input[0] : Unreachable2();
}
function ParameterListMapping(input) {
  return Delimited(input);
}
function _Function_Mapping(input) {
  return _Function_(input[1], input[4]);
}
function _Constructor_Mapping(input) {
  return Constructor(input[2], input[5]);
}
function ApplyReadonly(state, type) {
  return guard_exports.IsEqual(state, "remove") ? RemoveReadonlyDeferred(type) : guard_exports.IsEqual(state, "add") ? AddReadonlyDeferred(type) : type;
}
function MappedReadonlyMapping(input) {
  return guard_exports.IsEqual(input.length, 2) && guard_exports.IsEqual(input[0], "-") ? "remove" : guard_exports.IsEqual(input.length, 2) && guard_exports.IsEqual(input[0], "+") ? "add" : guard_exports.IsEqual(input.length, 1) ? "add" : "none";
}
function ApplyOptional(state, type) {
  return guard_exports.IsEqual(state, "remove") ? RemoveOptionalDeferred(type) : guard_exports.IsEqual(state, "add") ? AddOptionalDeferred(type) : type;
}
function MappedOptionalMapping(input) {
  return guard_exports.IsEqual(input.length, 2) && guard_exports.IsEqual(input[0], "-") ? "remove" : guard_exports.IsEqual(input.length, 2) && guard_exports.IsEqual(input[0], "+") ? "add" : guard_exports.IsEqual(input.length, 1) ? "add" : "none";
}
function MappedAsMapping(input) {
  return guard_exports.IsEqual(input.length, 2) ? [input[1]] : [];
}
function _Mapped_Mapping(input) {
  return guard_exports.IsArray(input[6]) && guard_exports.IsEqual(input[6].length, 1) ? MappedDeferred(Identifier(input[3]), input[5], input[6][0], ApplyReadonly(input[1], ApplyOptional(input[8], input[10]))) : MappedDeferred(Identifier(input[3]), input[5], Ref2(input[3]), ApplyReadonly(input[1], ApplyOptional(input[8], input[10])));
}
function ReferenceMapping(input) {
  return Ref2(input);
}
function WithBigIntMapping(input) {
  return BigInt(input);
}
function WithNumberMapping(input) {
  return parseFloat(input);
}
function WithBooleanMapping(input) {
  return guard_exports.IsEqual(input, "true");
}
function WithStringMapping(input) {
  return input;
}
function WithNullMapping(input) {
  return null;
}
function WithUndefinedMapping(input) {
  return void 0;
}
function WithPropertyMapping(input) {
  return { [input[0]]: input[2] };
}
function WithPropertyListMapping(input) {
  return Delimited(input);
}
function WithObjectMappingReduce(propertyList) {
  return propertyList.reduce((result, left) => {
    return memory_exports.Assign(result, left);
  }, {});
}
function WithObjectMapping(input) {
  return WithObjectMappingReduce(input[1]);
}
function WithElementListMapping(input) {
  return Delimited(input);
}
function WithArrayMapping(input) {
  return input[1];
}
function WithValueMapping(input) {
  return input;
}
function PatternBigIntMapping(input) {
  return BigInt2();
}
function PatternStringMapping(input) {
  return String2();
}
function PatternNumberMapping(input) {
  return Number2();
}
function PatternIntegerMapping(input) {
  return Integer();
}
function PatternNeverMapping(input) {
  return Never();
}
function PatternTextMapping(input) {
  return Literal(input);
}
function PatternBaseMapping(input) {
  return input;
}
function PatternGroupMapping(input) {
  return Union(input[1]);
}
function PatternUnionMapping(input) {
  return input.length === 3 ? [...input[0], ...input[2]] : input.length === 1 ? [...input[0]] : [];
}
function PatternTermMapping(input) {
  return [input[0], ...input[1]];
}
function PatternBodyMapping(input) {
  return input;
}
function PatternMapping(input) {
  return input[1];
}
function InterfaceDeclarationHeritageListMapping(input) {
  return Delimited(input);
}
function InterfaceDeclarationHeritageMapping(input) {
  return guard_exports.IsEqual(input.length, 2) ? input[1] : [];
}
function InterfaceDeclarationGenericMapping(input) {
  const parameters = input[2];
  const heritage = input[3];
  const [properties, patternProperties] = input[4];
  const options = guard_exports.IsEqual(guard_exports.Keys(patternProperties).length, 0) ? {} : { patternProperties };
  return { [input[1]]: Generic(parameters, InterfaceDeferred(heritage, properties, options)) };
}
function InterfaceDeclarationMapping(input) {
  const heritage = input[2];
  const [properties, patternProperties] = input[3];
  const options = guard_exports.IsEqual(guard_exports.Keys(patternProperties).length, 0) ? {} : { patternProperties };
  return { [input[1]]: InterfaceDeferred(heritage, properties, options) };
}
function TypeAliasDeclarationGenericMapping(input) {
  return { [input[1]]: Generic(input[2], input[4]) };
}
function TypeAliasDeclarationMapping(input) {
  return { [input[1]]: input[3] };
}
function ExportKeywordMapping(input) {
  return null;
}
function ModuleDeclarationDelimiterMapping(input) {
  return input;
}
function ModuleDeclarationListMapping(input) {
  return Delimited(input);
}
function ModuleDeclarationMapping(input) {
  return input[1];
}
function ModuleMapping(input) {
  const [moduleDeclaration, moduleDeclarationList] = [input[0], input[1]];
  return ModuleDeferred(memory_exports.Assign(moduleDeclaration, PropertiesReduce(moduleDeclarationList)[0]));
}
function ScriptMapping(input) {
  return input;
}

// ../pi/node_modules/typebox/build/type/script/token/internal/match.mjs
function IsMatch(value) {
  return IsEqual(value.length, 2);
}
function Match3(input, ok, fail) {
  return IsMatch(input) ? ok(input[0], input[1]) : fail();
}

// ../pi/node_modules/typebox/build/type/script/token/internal/take.mjs
function TakeVariant(variant, input) {
  return IsEqual(input.indexOf(variant), 0) ? [variant, input.slice(variant.length)] : [];
}
function Take(variants, input) {
  for (let i2 = 0; i2 < variants.length; i2++) {
    const result = TakeVariant(variants[i2], input);
    if (IsMatch(result))
      return result;
  }
  return [];
}

// ../pi/node_modules/typebox/build/type/script/token/internal/char.mjs
function Range(start3, end) {
  return Array.from({ length: end - start3 + 1 }, (_, i2) => String.fromCharCode(start3 + i2));
}
var Alpha = [
  ...Range(97, 122),
  // Lowercase
  ...Range(65, 90)
  // Uppercase
];
var Zero = "0";
var NonZero = Range(49, 57);
var Digit = [Zero, ...NonZero];
var WhiteSpace = " ";
var NewLine = "\n";
var UnderScore = "_";
var Dot = ".";
var DollarSign = "$";
var Hyphen = "-";

// ../pi/node_modules/typebox/build/type/script/token/internal/trim.mjs
var LineComment = "//";
var OpenComment = "/*";
var CloseComment = "*/";
function DiscardMultilineComment(input) {
  const index = input.indexOf(CloseComment);
  const result = IsEqual(index, -1) ? "" : input.slice(index + 2);
  return result;
}
function DiscardLineComment(input) {
  const index = input.indexOf(NewLine);
  const result = IsEqual(index, -1) ? "" : input.slice(index);
  return result;
}
function TrimStartUntilNewline(input) {
  return input.replace(/^[ \t\r\f\v]+/, "");
}
function TrimWhitespace(input) {
  const trimmed = TrimStartUntilNewline(input);
  return trimmed.startsWith(OpenComment) ? TrimWhitespace(DiscardMultilineComment(trimmed.slice(2))) : trimmed.startsWith(LineComment) ? TrimWhitespace(DiscardLineComment(trimmed.slice(2))) : trimmed;
}
function Trim(input) {
  const trimmed = input.trimStart();
  return trimmed.startsWith(OpenComment) ? Trim(DiscardMultilineComment(trimmed.slice(2))) : trimmed.startsWith(LineComment) ? Trim(DiscardLineComment(trimmed.slice(2))) : trimmed;
}

// ../pi/node_modules/typebox/build/type/script/token/internal/optional.mjs
function Optional2(value, input) {
  return Match3(Take([value], input), (Optional4, Rest2) => [Optional4, Rest2], () => ["", input]);
}

// ../pi/node_modules/typebox/build/type/script/token/internal/many.mjs
function IsDiscard(discard, input) {
  return discard.includes(input);
}
function Many(allowed2, discard, input, result = "") {
  return Match3(Take(allowed2, input), (Char, Rest2) => IsDiscard(discard, Char) ? Many(allowed2, discard, Rest2, result) : Many(allowed2, discard, Rest2, `${result}${Char}`), () => [result, input]);
}

// ../pi/node_modules/typebox/build/type/script/token/unsigned_integer.mjs
function TakeNonZero(input) {
  return Take(NonZero, input);
}
var AllowedDigits = [...Digit, UnderScore];
function TakeDigits(input) {
  return Many(AllowedDigits, [UnderScore], input);
}
function TakeUnsignedInteger(input) {
  return Match3(Take([Zero], input), (Zero2, ZeroRest) => [Zero2, ZeroRest], () => Match3(
    TakeNonZero(input),
    (NonZero2, NonZeroRest) => Match3(TakeDigits(NonZeroRest), (Digits, DigitsRest) => [`${NonZero2}${Digits}`, DigitsRest], () => []),
    // fail: did not match Digits
    () => []
  ));
}
function UnsignedInteger(input) {
  return TakeUnsignedInteger(Trim(input));
}

// ../pi/node_modules/typebox/build/type/script/token/integer.mjs
function TakeSign(input) {
  return Optional2(Hyphen, input);
}
function TakeSignedInteger(input) {
  return Match3(
    TakeSign(input),
    (Sign, SignRest) => Match3(UnsignedInteger(SignRest), (UnsignedInteger2, UnsignedIntegerRest) => [`${Sign}${UnsignedInteger2}`, UnsignedIntegerRest], () => []),
    // fail: did not match unsigned integer
    () => []
  );
}
function Integer2(input) {
  return TakeSignedInteger(Trim(input));
}

// ../pi/node_modules/typebox/build/type/script/token/bigint.mjs
function TakeBigInt(input) {
  return Match3(
    Integer2(input),
    (Integer3, IntegerRest) => Match3(Take(["n"], IntegerRest), (_N, NRest) => [`${Integer3}`, NRest], () => []),
    // fail: did not match 'n'
    () => []
  );
}
function BigInt3(input) {
  return TakeBigInt(input);
}

// ../pi/node_modules/typebox/build/type/script/token/const.mjs
function TakeConst(const_, input) {
  return Take([const_], input);
}
function Const(const_, input) {
  return IsEqual(const_, "") ? ["", input] : const_.startsWith(NewLine) ? TakeConst(const_, TrimWhitespace(input)) : const_.startsWith(WhiteSpace) ? TakeConst(const_, input) : TakeConst(const_, Trim(input));
}

// ../pi/node_modules/typebox/build/type/script/token/ident.mjs
var Initial = [...Alpha, UnderScore, DollarSign];
function TakeInitial(input) {
  return Take(Initial, input);
}
var Remaining = [...Initial, ...Digit];
function TakeRemaining(input, result = "") {
  return Match3(Take(Remaining, input), (Remaining2, RemainingRest) => TakeRemaining(RemainingRest, `${result}${Remaining2}`), () => [result, input]);
}
function TakeIdent(input) {
  return Match3(
    TakeInitial(input),
    (Initial2, InitialRest) => Match3(TakeRemaining(InitialRest), (Remaining2, RemainingRest) => [`${Initial2}${Remaining2}`, RemainingRest], () => []),
    // fail: did not match Remaining
    () => []
  );
}
function Ident(input) {
  return TakeIdent(Trim(input));
}

// ../pi/node_modules/typebox/build/type/script/token/unsigned_number.mjs
var AllowedDigits2 = [...Digit, UnderScore];
function IsLeadingDot(input) {
  return IsMatch(Take([Dot], input));
}
function TakeFractional(input) {
  return Match3(Many(AllowedDigits2, [UnderScore], input), (Digits, DigitsRest) => IsEqual(Digits, "") ? [] : [Digits, DigitsRest], () => []);
}
function LeadingDot(input) {
  return Match3(
    Take([Dot], input),
    (Dot2, DotRest) => Match3(TakeFractional(DotRest), (Fractional, FractionalRest) => [`0${Dot2}${Fractional}`, FractionalRest], () => []),
    // fail: did not match Fractional
    () => []
  );
}
function LeadingInteger(input) {
  return Match3(
    UnsignedInteger(input),
    (Integer3, IntegerRest) => Match3(
      Take([Dot], IntegerRest),
      (Dot2, DotRest) => Match3(TakeFractional(DotRest), (Fractional, FractionalRest) => [`${Integer3}${Dot2}${Fractional}`, FractionalRest], () => [`${Integer3}`, DotRest]),
      // fail: did not match Fractional, use Integer
      () => [`${Integer3}`, IntegerRest]
    ),
    // fail: did not match Dot, use Integer
    () => []
  );
}
function TakeUnsignedNumber(input) {
  return IsLeadingDot(input) ? LeadingDot(input) : LeadingInteger(input);
}
function UnsignedNumber(input) {
  return TakeUnsignedNumber(Trim(input));
}

// ../pi/node_modules/typebox/build/type/script/token/number.mjs
function TakeSign2(input) {
  return Optional2(Hyphen, input);
}
function TakeSignedNumber(input) {
  return Match3(
    TakeSign2(input),
    (Sign, SignRest) => Match3(UnsignedNumber(SignRest), (UnsignedInteger2, UnsignedIntegerRest) => [`${Sign}${UnsignedInteger2}`, UnsignedIntegerRest], () => []),
    // fail: did not match unsigned integer
    () => []
  );
}
function Number3(input) {
  return TakeSignedNumber(Trim(input));
}

// ../pi/node_modules/typebox/build/type/script/token/until.mjs
function TakeOne(input) {
  const result = IsEqual(input, "") ? [] : [input.slice(0, 1), input.slice(1)];
  return result;
}
function IsInputMatchSentinal(end, input) {
  return ShiftLeft(end, (left, right) => input.startsWith(left) ? true : IsInputMatchSentinal(right, input), () => false);
}
function Until(end, input, result = "") {
  return Match3(
    TakeOne(input),
    (One, Rest2) => IsInputMatchSentinal(end, input) ? [result, input] : Until(end, Rest2, `${result}${One}`),
    () => []
  );
}

// ../pi/node_modules/typebox/build/type/script/token/span.mjs
function MultiLine(start3, end, input) {
  return Match3(
    Take([start3], input),
    (_, Rest2) => Match3(
      Until([end], Rest2),
      (Until2, UntilRest) => Match3(Take([end], UntilRest), (_2, Rest3) => [`${Until2}`, Rest3], () => []),
      // fail: did not match End
      () => []
    ),
    // fail: did not match Until
    () => []
  );
}
function SingleLine(start3, end, input) {
  return Match3(
    Take([start3], input),
    (_, Rest2) => Match3(
      Until([NewLine, end], Rest2),
      (Until2, UntilRest) => Match3(Take([end], UntilRest), (_2, EndRest) => [`${Until2}`, EndRest], () => []),
      // fail: did not match End
      () => []
    ),
    // fail: did not match Until
    () => []
  );
}
function Span(start3, end, multiLine, input) {
  return multiLine ? MultiLine(start3, end, Trim(input)) : SingleLine(start3, end, Trim(input));
}

// ../pi/node_modules/typebox/build/type/script/token/string.mjs
function TakeInitial2(quotes, input) {
  return Take(quotes, input);
}
function TakeSpan(quote, input) {
  return Span(quote, quote, false, input);
}
function TakeString(quotes, input) {
  return Match3(TakeInitial2(quotes, input), (Initial2, InitialRest) => TakeSpan(Initial2, `${Initial2}${InitialRest}`), () => []);
}
function String3(quotes, input) {
  return TakeString(quotes, Trim(input));
}

// ../pi/node_modules/typebox/build/type/script/token/until_1.mjs
function Until_1(end, input) {
  return Match3(Until(end, input), (Until2, UntilRest) => IsEqual(Until2, "") ? [] : [Until2, UntilRest], () => []);
}

// ../pi/node_modules/typebox/build/type/script/parser.mjs
var If = (result, left, right = () => []) => result.length === 2 ? left(result) : right();
var GenericParameterExtendsEquals = (input) => If(If(Ident(input), ([_0, input2]) => If(Const("extends", input2), ([_1, input3]) => If(Type(input3), ([_2, input4]) => If(Const("=", input4), ([_3, input5]) => If(Type(input5), ([_4, input6]) => [[_0, _1, _2, _3, _4], input6]))))), ([_0, input2]) => [GenericParameterExtendsEqualsMapping(_0), input2]);
var GenericParameterExtends = (input) => If(If(Ident(input), ([_0, input2]) => If(Const("extends", input2), ([_1, input3]) => If(Type(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [GenericParameterExtendsMapping(_0), input2]);
var GenericParameterEquals = (input) => If(If(Ident(input), ([_0, input2]) => If(Const("=", input2), ([_1, input3]) => If(Type(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [GenericParameterEqualsMapping(_0), input2]);
var GenericParameterIdentifier = (input) => If(Ident(input), ([_0, input2]) => [GenericParameterIdentifierMapping(_0), input2]);
var GenericParameter = (input) => If(If(GenericParameterExtendsEquals(input), ([_0, input2]) => [_0, input2], () => If(GenericParameterExtends(input), ([_0, input2]) => [_0, input2], () => If(GenericParameterEquals(input), ([_0, input2]) => [_0, input2], () => If(GenericParameterIdentifier(input), ([_0, input2]) => [_0, input2], () => [])))), ([_0, input2]) => [GenericParameterMapping(_0), input2]);
var GenericParameterList_0 = (input, result = []) => If(If(Const(",", input), ([_0, input2]) => If(GenericParameter(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => GenericParameterList_0(input2, [...result, _0]), () => [result, input]);
var GenericParameterList = (input) => If(If(If(GenericParameter(input), ([_0, input2]) => If(GenericParameterList_0(input2), ([_1, input3]) => If(If(Const(",", input3), ([_02, input4]) => [[_02], input4], () => [[], input3]), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [GenericParameterListMapping(_0), input2]);
var GenericParameters = (input) => If(If(Const("<", input), ([_0, input2]) => If(GenericParameterList(input2), ([_1, input3]) => If(Const(">", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [GenericParametersMapping(_0), input2]);
var GenericCallArgumentList_0 = (input, result = []) => If(If(Const(",", input), ([_0, input2]) => If(Type(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => GenericCallArgumentList_0(input2, [...result, _0]), () => [result, input]);
var GenericCallArgumentList = (input) => If(If(If(Type(input), ([_0, input2]) => If(GenericCallArgumentList_0(input2), ([_1, input3]) => If(If(Const(",", input3), ([_02, input4]) => [[_02], input4], () => [[], input3]), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [GenericCallArgumentListMapping(_0), input2]);
var GenericCallArguments = (input) => If(If(Const("<", input), ([_0, input2]) => If(GenericCallArgumentList(input2), ([_1, input3]) => If(Const(">", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [GenericCallArgumentsMapping(_0), input2]);
var GenericCall = (input) => If(If(Ident(input), ([_0, input2]) => If(GenericCallArguments(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [GenericCallMapping(_0), input2]);
var OptionalSemiColon = (input) => If(If(If(Const(";", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [OptionalSemiColonMapping(_0), input2]);
var KeywordString = (input) => If(Const("string", input), ([_0, input2]) => [KeywordStringMapping(_0), input2]);
var KeywordNumber = (input) => If(Const("number", input), ([_0, input2]) => [KeywordNumberMapping(_0), input2]);
var KeywordBoolean = (input) => If(Const("boolean", input), ([_0, input2]) => [KeywordBooleanMapping(_0), input2]);
var KeywordUndefined = (input) => If(Const("undefined", input), ([_0, input2]) => [KeywordUndefinedMapping(_0), input2]);
var KeywordNull = (input) => If(Const("null", input), ([_0, input2]) => [KeywordNullMapping(_0), input2]);
var KeywordInteger = (input) => If(Const("integer", input), ([_0, input2]) => [KeywordIntegerMapping(_0), input2]);
var KeywordBigInt = (input) => If(Const("bigint", input), ([_0, input2]) => [KeywordBigIntMapping(_0), input2]);
var KeywordUnknown = (input) => If(Const("unknown", input), ([_0, input2]) => [KeywordUnknownMapping(_0), input2]);
var KeywordAny = (input) => If(Const("any", input), ([_0, input2]) => [KeywordAnyMapping(_0), input2]);
var KeywordObject = (input) => If(Const("object", input), ([_0, input2]) => [KeywordObjectMapping(_0), input2]);
var KeywordNever = (input) => If(Const("never", input), ([_0, input2]) => [KeywordNeverMapping(_0), input2]);
var KeywordSymbol = (input) => If(Const("symbol", input), ([_0, input2]) => [KeywordSymbolMapping(_0), input2]);
var KeywordVoid = (input) => If(Const("void", input), ([_0, input2]) => [KeywordVoidMapping(_0), input2]);
var KeywordThis = (input) => If(Const("this", input), ([_0, input2]) => [KeywordThisMapping(_0), input2]);
var TemplateInterpolate = (input) => If(If(Const("${", input), ([_0, input2]) => If(Type(input2), ([_1, input3]) => If(Const("}", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [TemplateInterpolateMapping(_0), input2]);
var TemplateSpan = (input) => If(Until(["${", "`"], input), ([_0, input2]) => [TemplateSpanMapping(_0), input2]);
var TemplateBody = (input) => If(If(If(TemplateSpan(input), ([_0, input2]) => If(TemplateInterpolate(input2), ([_1, input3]) => If(TemplateBody(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If(If(TemplateSpan(input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If(If(TemplateSpan(input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => []))), ([_0, input2]) => [TemplateBodyMapping(_0), input2]);
var TemplateLiteralTypes = (input) => If(If(Const("`", input), ([_0, input2]) => If(TemplateBody(input2), ([_1, input3]) => If(Const("`", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [TemplateLiteralTypesMapping(_0), input2]);
var TemplateLiteral = (input) => If(TemplateLiteralTypes(input), ([_0, input2]) => [TemplateLiteralMapping(_0), input2]);
var Dependent2 = (input) => If(If(If(Const("if", input), ([_0, input2]) => If(Type(input2), ([_1, input3]) => If(Const("then", input3), ([_2, input4]) => If(Type(input4), ([_3, input5]) => If(Const("else", input5), ([_4, input6]) => If(Type(input6), ([_5, input7]) => [[_0, _1, _2, _3, _4, _5], input7])))))), ([_0, input2]) => [_0, input2], () => If(If(Const("if", input), ([_0, input2]) => If(Type(input2), ([_1, input3]) => If(Const("then", input3), ([_2, input4]) => If(Type(input4), ([_3, input5]) => [[_0, _1, _2, _3], input5])))), ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [DependentMapping(_0), input2]);
var LiteralBigInt = (input) => If(BigInt3(input), ([_0, input2]) => [LiteralBigIntMapping(_0), input2]);
var LiteralBoolean = (input) => If(If(Const("true", input), ([_0, input2]) => [_0, input2], () => If(Const("false", input), ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [LiteralBooleanMapping(_0), input2]);
var LiteralNumber = (input) => If(Number3(input), ([_0, input2]) => [LiteralNumberMapping(_0), input2]);
var LiteralString = (input) => If(String3(["'", '"'], input), ([_0, input2]) => [LiteralStringMapping(_0), input2]);
var KeyOf = (input) => If(If(If(Const("keyof", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [KeyOfMapping(_0), input2]);
var IndexArray_0 = (input, result = []) => If(If(If(Const("[", input), ([_0, input2]) => If(Type(input2), ([_1, input3]) => If(Const("]", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If(If(Const("[", input), ([_0, input2]) => If(Const("]", input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => IndexArray_0(input2, [...result, _0]), () => [result, input]);
var IndexArray = (input) => If(IndexArray_0(input), ([_0, input2]) => [IndexArrayMapping(_0), input2]);
var Extends2 = (input) => If(If(If(Const("extends", input), ([_0, input2]) => If(Type(input2), ([_1, input3]) => If(Const("?", input3), ([_2, input4]) => If(Type(input4), ([_3, input5]) => If(Const(":", input5), ([_4, input6]) => If(Type(input6), ([_5, input7]) => [[_0, _1, _2, _3, _4, _5], input7])))))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ExtendsMapping(_0), input2]);
var Base2 = (input) => If(If(If(Const("(", input), ([_0, input2]) => If(Type(input2), ([_1, input3]) => If(Const(")", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If(KeywordString(input), ([_0, input2]) => [_0, input2], () => If(KeywordNumber(input), ([_0, input2]) => [_0, input2], () => If(KeywordBoolean(input), ([_0, input2]) => [_0, input2], () => If(KeywordUndefined(input), ([_0, input2]) => [_0, input2], () => If(KeywordNull(input), ([_0, input2]) => [_0, input2], () => If(KeywordInteger(input), ([_0, input2]) => [_0, input2], () => If(KeywordBigInt(input), ([_0, input2]) => [_0, input2], () => If(KeywordUnknown(input), ([_0, input2]) => [_0, input2], () => If(KeywordAny(input), ([_0, input2]) => [_0, input2], () => If(KeywordObject(input), ([_0, input2]) => [_0, input2], () => If(KeywordNever(input), ([_0, input2]) => [_0, input2], () => If(KeywordSymbol(input), ([_0, input2]) => [_0, input2], () => If(KeywordVoid(input), ([_0, input2]) => [_0, input2], () => If(KeywordThis(input), ([_0, input2]) => [_0, input2], () => If(LiteralBigInt(input), ([_0, input2]) => [_0, input2], () => If(LiteralBoolean(input), ([_0, input2]) => [_0, input2], () => If(LiteralNumber(input), ([_0, input2]) => [_0, input2], () => If(LiteralString(input), ([_0, input2]) => [_0, input2], () => If(TemplateLiteral(input), ([_0, input2]) => [_0, input2], () => If(Dependent2(input), ([_0, input2]) => [_0, input2], () => If(_Object_2(input), ([_0, input2]) => [_0, input2], () => If(_Tuple_(input), ([_0, input2]) => [_0, input2], () => If(_Constructor_(input), ([_0, input2]) => [_0, input2], () => If(_Function_2(input), ([_0, input2]) => [_0, input2], () => If(_Mapped_(input), ([_0, input2]) => [_0, input2], () => If(GenericCall(input), ([_0, input2]) => [_0, input2], () => If(Reference(input), ([_0, input2]) => [_0, input2], () => [])))))))))))))))))))))))))))), ([_0, input2]) => [BaseMapping(_0), input2]);
var With = (input) => If(If(If(Const("with", input), ([_0, input2]) => If(WithObject(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [WithMapping(_0), input2]);
var Factor = (input) => If(If(KeyOf(input), ([_0, input2]) => If(Base2(input2), ([_1, input3]) => If(IndexArray(input3), ([_2, input4]) => If(Extends2(input4), ([_3, input5]) => If(With(input5), ([_4, input6]) => [[_0, _1, _2, _3, _4], input6]))))), ([_0, input2]) => [FactorMapping(_0), input2]);
var ExprTermTail = (input) => If(If(If(Const("&", input), ([_0, input2]) => If(Factor(input2), ([_1, input3]) => If(ExprTermTail(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ExprTermTailMapping(_0), input2]);
var ExprTerm = (input) => If(If(Factor(input), ([_0, input2]) => If(ExprTermTail(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [ExprTermMapping(_0), input2]);
var ExprTail = (input) => If(If(If(Const("|", input), ([_0, input2]) => If(ExprTerm(input2), ([_1, input3]) => If(ExprTail(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ExprTailMapping(_0), input2]);
var Expr = (input) => If(If(ExprTerm(input), ([_0, input2]) => If(ExprTail(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [ExprMapping(_0), input2]);
var ExprReadonly = (input) => If(If(Const("readonly", input), ([_0, input2]) => If(Expr(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [ExprReadonlyMapping(_0), input2]);
var ExprPipe = (input) => If(If(Const("|", input), ([_0, input2]) => If(Expr(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [ExprPipeMapping(_0), input2]);
var GenericType = (input) => If(If(GenericParameters(input), ([_0, input2]) => If(Const("=", input2), ([_1, input3]) => If(Type(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [GenericTypeMapping(_0), input2]);
var InferType = (input) => If(If(If(Const("infer", input), ([_0, input2]) => If(Ident(input2), ([_1, input3]) => If(Const("extends", input3), ([_2, input4]) => If(Expr(input4), ([_3, input5]) => [[_0, _1, _2, _3], input5])))), ([_0, input2]) => [_0, input2], () => If(If(Const("infer", input), ([_0, input2]) => If(Ident(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [InferTypeMapping(_0), input2]);
var Type = (input) => If(If(InferType(input), ([_0, input2]) => [_0, input2], () => If(ExprPipe(input), ([_0, input2]) => [_0, input2], () => If(ExprReadonly(input), ([_0, input2]) => [_0, input2], () => If(Expr(input), ([_0, input2]) => [_0, input2], () => [])))), ([_0, input2]) => [TypeMapping(_0), input2]);
var PropertyKeyNumber = (input) => If(Number3(input), ([_0, input2]) => [PropertyKeyNumberMapping(_0), input2]);
var PropertyKeyIdent = (input) => If(Ident(input), ([_0, input2]) => [PropertyKeyIdentMapping(_0), input2]);
var PropertyKeyQuoted = (input) => If(String3(["'", '"'], input), ([_0, input2]) => [PropertyKeyQuotedMapping(_0), input2]);
var PropertyKeyIndex = (input) => If(If(Const("[", input), ([_0, input2]) => If(Ident(input2), ([_1, input3]) => If(Const(":", input3), ([_2, input4]) => If(If(KeywordInteger(input4), ([_02, input5]) => [_02, input5], () => If(KeywordNumber(input4), ([_02, input5]) => [_02, input5], () => If(KeywordString(input4), ([_02, input5]) => [_02, input5], () => If(KeywordSymbol(input4), ([_02, input5]) => [_02, input5], () => [])))), ([_3, input5]) => If(Const("]", input5), ([_4, input6]) => [[_0, _1, _2, _3, _4], input6]))))), ([_0, input2]) => [PropertyKeyIndexMapping(_0), input2]);
var PropertyKey = (input) => If(If(PropertyKeyNumber(input), ([_0, input2]) => [_0, input2], () => If(PropertyKeyIdent(input), ([_0, input2]) => [_0, input2], () => If(PropertyKeyQuoted(input), ([_0, input2]) => [_0, input2], () => If(PropertyKeyIndex(input), ([_0, input2]) => [_0, input2], () => [])))), ([_0, input2]) => [PropertyKeyMapping(_0), input2]);
var Readonly2 = (input) => If(If(If(Const("readonly", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ReadonlyMapping(_0), input2]);
var Optional3 = (input) => If(If(If(Const("?", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [OptionalMapping(_0), input2]);
var Property = (input) => If(If(Readonly2(input), ([_0, input2]) => If(PropertyKey(input2), ([_1, input3]) => If(Optional3(input3), ([_2, input4]) => If(Const(":", input4), ([_3, input5]) => If(Type(input5), ([_4, input6]) => [[_0, _1, _2, _3, _4], input6]))))), ([_0, input2]) => [PropertyMapping(_0), input2]);
var PropertyDelimiter = (input) => If(If(If(Const(",", input), ([_0, input2]) => If(Const("\n", input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If(If(Const(";", input), ([_0, input2]) => If(Const("\n", input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If(If(Const(",", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If(If(Const(";", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If(If(Const("\n", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => []))))), ([_0, input2]) => [PropertyDelimiterMapping(_0), input2]);
var PropertyList_0 = (input, result = []) => If(If(PropertyDelimiter(input), ([_0, input2]) => If(Property(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => PropertyList_0(input2, [...result, _0]), () => [result, input]);
var PropertyList = (input) => If(If(If(Property(input), ([_0, input2]) => If(PropertyList_0(input2), ([_1, input3]) => If(If(PropertyDelimiter(input3), ([_02, input4]) => [[_02], input4], () => [[], input3]), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [PropertyListMapping(_0), input2]);
var Properties = (input) => If(If(Const("{", input), ([_0, input2]) => If(PropertyList(input2), ([_1, input3]) => If(Const("}", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [PropertiesMapping(_0), input2]);
var _Object_2 = (input) => If(Properties(input), ([_0, input2]) => [_Object_Mapping(_0), input2]);
var ElementNamed = (input) => If(If(If(Ident(input), ([_0, input2]) => If(Const("?", input2), ([_1, input3]) => If(Const(":", input3), ([_2, input4]) => If(Const("readonly", input4), ([_3, input5]) => If(Type(input5), ([_4, input6]) => [[_0, _1, _2, _3, _4], input6]))))), ([_0, input2]) => [_0, input2], () => If(If(Ident(input), ([_0, input2]) => If(Const(":", input2), ([_1, input3]) => If(Const("readonly", input3), ([_2, input4]) => If(Type(input4), ([_3, input5]) => [[_0, _1, _2, _3], input5])))), ([_0, input2]) => [_0, input2], () => If(If(Ident(input), ([_0, input2]) => If(Const("?", input2), ([_1, input3]) => If(Const(":", input3), ([_2, input4]) => If(Type(input4), ([_3, input5]) => [[_0, _1, _2, _3], input5])))), ([_0, input2]) => [_0, input2], () => If(If(Ident(input), ([_0, input2]) => If(Const(":", input2), ([_1, input3]) => If(Type(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => [])))), ([_0, input2]) => [ElementNamedMapping(_0), input2]);
var ElementBase = (input) => If(If(ElementNamed(input), ([_0, input2]) => [_0, input2], () => If(If(Readonly2(input), ([_0, input2]) => If(Type(input2), ([_1, input3]) => If(Optional3(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ElementBaseMapping(_0), input2]);
var Element = (input) => If(If(If(Const("...", input), ([_0, input2]) => If(ElementBase(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If(If(ElementBase(input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ElementMapping(_0), input2]);
var ElementList_0 = (input, result = []) => If(If(Const(",", input), ([_0, input2]) => If(Element(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => ElementList_0(input2, [...result, _0]), () => [result, input]);
var ElementList = (input) => If(If(If(Element(input), ([_0, input2]) => If(ElementList_0(input2), ([_1, input3]) => If(If(Const(",", input3), ([_02, input4]) => [[_02], input4], () => [[], input3]), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ElementListMapping(_0), input2]);
var _Tuple_ = (input) => If(If(Const("[", input), ([_0, input2]) => If(ElementList(input2), ([_1, input3]) => If(Const("]", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_Tuple_Mapping(_0), input2]);
var ParameterReadonlyOptional = (input) => If(If(Ident(input), ([_0, input2]) => If(Const("?", input2), ([_1, input3]) => If(Const(":", input3), ([_2, input4]) => If(Const("readonly", input4), ([_3, input5]) => If(Type(input5), ([_4, input6]) => [[_0, _1, _2, _3, _4], input6]))))), ([_0, input2]) => [ParameterReadonlyOptionalMapping(_0), input2]);
var ParameterReadonly = (input) => If(If(Ident(input), ([_0, input2]) => If(Const(":", input2), ([_1, input3]) => If(Const("readonly", input3), ([_2, input4]) => If(Type(input4), ([_3, input5]) => [[_0, _1, _2, _3], input5])))), ([_0, input2]) => [ParameterReadonlyMapping(_0), input2]);
var ParameterOptional = (input) => If(If(Ident(input), ([_0, input2]) => If(Const("?", input2), ([_1, input3]) => If(Const(":", input3), ([_2, input4]) => If(Type(input4), ([_3, input5]) => [[_0, _1, _2, _3], input5])))), ([_0, input2]) => [ParameterOptionalMapping(_0), input2]);
var ParameterType = (input) => If(If(Ident(input), ([_0, input2]) => If(Const(":", input2), ([_1, input3]) => If(Type(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [ParameterTypeMapping(_0), input2]);
var ParameterBase = (input) => If(If(ParameterReadonlyOptional(input), ([_0, input2]) => [_0, input2], () => If(ParameterReadonly(input), ([_0, input2]) => [_0, input2], () => If(ParameterOptional(input), ([_0, input2]) => [_0, input2], () => If(ParameterType(input), ([_0, input2]) => [_0, input2], () => [])))), ([_0, input2]) => [ParameterBaseMapping(_0), input2]);
var Parameter2 = (input) => If(If(If(Const("...", input), ([_0, input2]) => If(ParameterBase(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If(If(ParameterBase(input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ParameterMapping(_0), input2]);
var ParameterList_0 = (input, result = []) => If(If(Const(",", input), ([_0, input2]) => If(Parameter2(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => ParameterList_0(input2, [...result, _0]), () => [result, input]);
var ParameterList = (input) => If(If(If(Parameter2(input), ([_0, input2]) => If(ParameterList_0(input2), ([_1, input3]) => If(If(Const(",", input3), ([_02, input4]) => [[_02], input4], () => [[], input3]), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ParameterListMapping(_0), input2]);
var _Function_2 = (input) => If(If(Const("(", input), ([_0, input2]) => If(ParameterList(input2), ([_1, input3]) => If(Const(")", input3), ([_2, input4]) => If(Const("=>", input4), ([_3, input5]) => If(Type(input5), ([_4, input6]) => [[_0, _1, _2, _3, _4], input6]))))), ([_0, input2]) => [_Function_Mapping(_0), input2]);
var _Constructor_ = (input) => If(If(Const("new", input), ([_0, input2]) => If(Const("(", input2), ([_1, input3]) => If(ParameterList(input3), ([_2, input4]) => If(Const(")", input4), ([_3, input5]) => If(Const("=>", input5), ([_4, input6]) => If(Type(input6), ([_5, input7]) => [[_0, _1, _2, _3, _4, _5], input7])))))), ([_0, input2]) => [_Constructor_Mapping(_0), input2]);
var MappedReadonly = (input) => If(If(If(Const("+", input), ([_0, input2]) => If(Const("readonly", input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If(If(Const("-", input), ([_0, input2]) => If(Const("readonly", input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If(If(Const("readonly", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])))), ([_0, input2]) => [MappedReadonlyMapping(_0), input2]);
var MappedOptional = (input) => If(If(If(Const("+", input), ([_0, input2]) => If(Const("?", input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If(If(Const("-", input), ([_0, input2]) => If(Const("?", input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If(If(Const("?", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])))), ([_0, input2]) => [MappedOptionalMapping(_0), input2]);
var MappedAs = (input) => If(If(If(Const("as", input), ([_0, input2]) => If(Type(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [MappedAsMapping(_0), input2]);
var _Mapped_ = (input) => If(If(Const("{", input), ([_0, input2]) => If(MappedReadonly(input2), ([_1, input3]) => If(Const("[", input3), ([_2, input4]) => If(Ident(input4), ([_3, input5]) => If(Const("in", input5), ([_4, input6]) => If(Type(input6), ([_5, input7]) => If(MappedAs(input7), ([_6, input8]) => If(Const("]", input8), ([_7, input9]) => If(MappedOptional(input9), ([_8, input10]) => If(Const(":", input10), ([_9, input11]) => If(Type(input11), ([_10, input12]) => If(OptionalSemiColon(input12), ([_11, input13]) => If(Const("}", input13), ([_12, input14]) => [[_0, _1, _2, _3, _4, _5, _6, _7, _8, _9, _10, _11, _12], input14]))))))))))))), ([_0, input2]) => [_Mapped_Mapping(_0), input2]);
var Reference = (input) => If(Ident(input), ([_0, input2]) => [ReferenceMapping(_0), input2]);
var WithBigInt = (input) => If(BigInt3(input), ([_0, input2]) => [WithBigIntMapping(_0), input2]);
var WithNumber = (input) => If(Number3(input), ([_0, input2]) => [WithNumberMapping(_0), input2]);
var WithBoolean = (input) => If(If(Const("true", input), ([_0, input2]) => [_0, input2], () => If(Const("false", input), ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [WithBooleanMapping(_0), input2]);
var WithString = (input) => If(String3(['"', "'"], input), ([_0, input2]) => [WithStringMapping(_0), input2]);
var WithNull = (input) => If(Const("null", input), ([_0, input2]) => [WithNullMapping(_0), input2]);
var WithUndefined = (input) => If(Const("undefined", input), ([_0, input2]) => [WithUndefinedMapping(_0), input2]);
var WithProperty = (input) => If(If(PropertyKey(input), ([_0, input2]) => If(Const(":", input2), ([_1, input3]) => If(WithValue(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [WithPropertyMapping(_0), input2]);
var WithPropertyList_0 = (input, result = []) => If(If(PropertyDelimiter(input), ([_0, input2]) => If(WithProperty(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => WithPropertyList_0(input2, [...result, _0]), () => [result, input]);
var WithPropertyList = (input) => If(If(If(WithProperty(input), ([_0, input2]) => If(WithPropertyList_0(input2), ([_1, input3]) => If(If(PropertyDelimiter(input3), ([_02, input4]) => [[_02], input4], () => [[], input3]), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [WithPropertyListMapping(_0), input2]);
var WithObject = (input) => If(If(Const("{", input), ([_0, input2]) => If(WithPropertyList(input2), ([_1, input3]) => If(Const("}", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [WithObjectMapping(_0), input2]);
var WithElementList_0 = (input, result = []) => If(If(Const(",", input), ([_0, input2]) => If(WithValue(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => WithElementList_0(input2, [...result, _0]), () => [result, input]);
var WithElementList = (input) => If(If(If(WithValue(input), ([_0, input2]) => If(WithElementList_0(input2), ([_1, input3]) => If(If(Const(",", input3), ([_02, input4]) => [[_02], input4], () => [[], input3]), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [WithElementListMapping(_0), input2]);
var WithArray = (input) => If(If(Const("[", input), ([_0, input2]) => If(WithElementList(input2), ([_1, input3]) => If(Const("]", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [WithArrayMapping(_0), input2]);
var WithValue = (input) => If(If(WithBigInt(input), ([_0, input2]) => [_0, input2], () => If(WithNumber(input), ([_0, input2]) => [_0, input2], () => If(WithBoolean(input), ([_0, input2]) => [_0, input2], () => If(WithString(input), ([_0, input2]) => [_0, input2], () => If(WithNull(input), ([_0, input2]) => [_0, input2], () => If(WithUndefined(input), ([_0, input2]) => [_0, input2], () => If(WithObject(input), ([_0, input2]) => [_0, input2], () => If(WithArray(input), ([_0, input2]) => [_0, input2], () => [])))))))), ([_0, input2]) => [WithValueMapping(_0), input2]);
var PatternBigInt = (input) => If(Const("-?(?:0|[1-9][0-9]*)n", input), ([_0, input2]) => [PatternBigIntMapping(_0), input2]);
var PatternString = (input) => If(Const(".*", input), ([_0, input2]) => [PatternStringMapping(_0), input2]);
var PatternNumber = (input) => If(Const("-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?", input), ([_0, input2]) => [PatternNumberMapping(_0), input2]);
var PatternInteger = (input) => If(Const("-?(?:0|[1-9][0-9]*)", input), ([_0, input2]) => [PatternIntegerMapping(_0), input2]);
var PatternNever = (input) => If(Const("(?!)", input), ([_0, input2]) => [PatternNeverMapping(_0), input2]);
var PatternText = (input) => If(Until_1(["-?(?:0|[1-9][0-9]*)n", ".*", "-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?", "-?(?:0|[1-9][0-9]*)", "(?!)", "(", ")", "$", "|"], input), ([_0, input2]) => [PatternTextMapping(_0), input2]);
var PatternBase = (input) => If(If(PatternBigInt(input), ([_0, input2]) => [_0, input2], () => If(PatternString(input), ([_0, input2]) => [_0, input2], () => If(PatternNumber(input), ([_0, input2]) => [_0, input2], () => If(PatternInteger(input), ([_0, input2]) => [_0, input2], () => If(PatternNever(input), ([_0, input2]) => [_0, input2], () => If(PatternGroup(input), ([_0, input2]) => [_0, input2], () => If(PatternText(input), ([_0, input2]) => [_0, input2], () => []))))))), ([_0, input2]) => [PatternBaseMapping(_0), input2]);
var PatternGroup = (input) => If(If(Const("(", input), ([_0, input2]) => If(PatternBody(input2), ([_1, input3]) => If(Const(")", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [PatternGroupMapping(_0), input2]);
var PatternUnion = (input) => If(If(If(PatternTerm(input), ([_0, input2]) => If(Const("|", input2), ([_1, input3]) => If(PatternUnion(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If(If(PatternTerm(input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => []))), ([_0, input2]) => [PatternUnionMapping(_0), input2]);
var PatternTerm = (input) => If(If(PatternBase(input), ([_0, input2]) => If(PatternBody(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [PatternTermMapping(_0), input2]);
var PatternBody = (input) => If(If(PatternUnion(input), ([_0, input2]) => [_0, input2], () => If(PatternTerm(input), ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [PatternBodyMapping(_0), input2]);
var Pattern = (input) => If(If(Const("^", input), ([_0, input2]) => If(PatternBody(input2), ([_1, input3]) => If(Const("$", input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [PatternMapping(_0), input2]);
var InterfaceDeclarationHeritageList_0 = (input, result = []) => If(If(Const(",", input), ([_0, input2]) => If(Type(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => InterfaceDeclarationHeritageList_0(input2, [...result, _0]), () => [result, input]);
var InterfaceDeclarationHeritageList = (input) => If(If(If(Type(input), ([_0, input2]) => If(InterfaceDeclarationHeritageList_0(input2), ([_1, input3]) => If(If(Const(",", input3), ([_02, input4]) => [[_02], input4], () => [[], input3]), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [InterfaceDeclarationHeritageListMapping(_0), input2]);
var InterfaceDeclarationHeritage = (input) => If(If(If(Const("extends", input), ([_0, input2]) => If(InterfaceDeclarationHeritageList(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [InterfaceDeclarationHeritageMapping(_0), input2]);
var InterfaceDeclarationGeneric = (input) => If(If(Const("interface", input), ([_0, input2]) => If(Ident(input2), ([_1, input3]) => If(GenericParameters(input3), ([_2, input4]) => If(InterfaceDeclarationHeritage(input4), ([_3, input5]) => If(Properties(input5), ([_4, input6]) => [[_0, _1, _2, _3, _4], input6]))))), ([_0, input2]) => [InterfaceDeclarationGenericMapping(_0), input2]);
var InterfaceDeclaration = (input) => If(If(Const("interface", input), ([_0, input2]) => If(Ident(input2), ([_1, input3]) => If(InterfaceDeclarationHeritage(input3), ([_2, input4]) => If(Properties(input4), ([_3, input5]) => [[_0, _1, _2, _3], input5])))), ([_0, input2]) => [InterfaceDeclarationMapping(_0), input2]);
var TypeAliasDeclarationGeneric = (input) => If(If(Const("type", input), ([_0, input2]) => If(Ident(input2), ([_1, input3]) => If(GenericParameters(input3), ([_2, input4]) => If(Const("=", input4), ([_3, input5]) => If(Type(input5), ([_4, input6]) => [[_0, _1, _2, _3, _4], input6]))))), ([_0, input2]) => [TypeAliasDeclarationGenericMapping(_0), input2]);
var TypeAliasDeclaration = (input) => If(If(Const("type", input), ([_0, input2]) => If(Ident(input2), ([_1, input3]) => If(Const("=", input3), ([_2, input4]) => If(Type(input4), ([_3, input5]) => [[_0, _1, _2, _3], input5])))), ([_0, input2]) => [TypeAliasDeclarationMapping(_0), input2]);
var ExportKeyword = (input) => If(If(If(Const("export", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ExportKeywordMapping(_0), input2]);
var ModuleDeclarationDelimiter = (input) => If(If(If(Const(";", input), ([_0, input2]) => If(Const("\n", input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [_0, input2], () => If(If(Const(";", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => If(If(Const("\n", input), ([_0, input2]) => [[_0], input2]), ([_0, input2]) => [_0, input2], () => []))), ([_0, input2]) => [ModuleDeclarationDelimiterMapping(_0), input2]);
var ModuleDeclarationList_0 = (input, result = []) => If(If(ModuleDeclarationDelimiter(input), ([_0, input2]) => If(ModuleDeclaration(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => ModuleDeclarationList_0(input2, [...result, _0]), () => [result, input]);
var ModuleDeclarationList = (input) => If(If(If(ModuleDeclaration(input), ([_0, input2]) => If(ModuleDeclarationList_0(input2), ([_1, input3]) => If(If(ModuleDeclarationDelimiter(input3), ([_02, input4]) => [[_02], input4], () => [[], input3]), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [_0, input2], () => If([[], input], ([_0, input2]) => [_0, input2], () => [])), ([_0, input2]) => [ModuleDeclarationListMapping(_0), input2]);
var ModuleDeclaration = (input) => If(If(ExportKeyword(input), ([_0, input2]) => If(If(InterfaceDeclarationGeneric(input2), ([_02, input3]) => [_02, input3], () => If(InterfaceDeclaration(input2), ([_02, input3]) => [_02, input3], () => If(TypeAliasDeclarationGeneric(input2), ([_02, input3]) => [_02, input3], () => If(TypeAliasDeclaration(input2), ([_02, input3]) => [_02, input3], () => [])))), ([_1, input3]) => If(OptionalSemiColon(input3), ([_2, input4]) => [[_0, _1, _2], input4]))), ([_0, input2]) => [ModuleDeclarationMapping(_0), input2]);
var Module2 = (input) => If(If(ModuleDeclaration(input), ([_0, input2]) => If(ModuleDeclarationList(input2), ([_1, input3]) => [[_0, _1], input3])), ([_0, input2]) => [ModuleMapping(_0), input2]);
var Script = (input) => If(If(Module2(input), ([_0, input2]) => [_0, input2], () => If(GenericType(input), ([_0, input2]) => [_0, input2], () => If(Type(input), ([_0, input2]) => [_0, input2], () => []))), ([_0, input2]) => [ScriptMapping(_0), input2]);

// ../pi/node_modules/typebox/build/type/engine/patterns/template.mjs
function ParseTemplateIntoTypes(template) {
  const parsed = TemplateLiteralTypes(`\`${template}\``);
  const result = guard_exports.IsEqual(parsed.length, 2) ? parsed[0] : Unreachable();
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/template_literal/encode.mjs
function JoinString(input) {
  return input.join("|");
}
function UnwrapTemplateLiteralPattern(pattern) {
  return pattern.slice(1, pattern.length - 1);
}
function EncodeLiteral(value, right, pattern) {
  return EncodeTypes(right, `${pattern}${value}`);
}
function EncodeBigInt(right, pattern) {
  return EncodeTypes(right, `${pattern}${BigIntPattern}`);
}
function EncodeInteger(right, pattern) {
  return EncodeTypes(right, `${pattern}${IntegerPattern}`);
}
function EncodeNumber(right, pattern) {
  return EncodeTypes(right, `${pattern}${NumberPattern}`);
}
function EncodeBoolean(right, pattern) {
  return EncodeType(Union([Literal("false"), Literal("true")]), right, pattern);
}
function EncodeString(right, pattern) {
  return EncodeTypes(right, `${pattern}${StringPattern}`);
}
function EncodeTemplateLiteral(templatePattern, right, pattern) {
  return EncodeTypes(right, `${pattern}${UnwrapTemplateLiteralPattern(templatePattern)}`);
}
function EncodeTemplateLiteralDeferred(types, right, pattern) {
  const templateLiteral = TemplateLiteralAction(types, {});
  const result = EncodeType(templateLiteral, right, pattern);
  return result;
}
function EncodeEnum(values, right, pattern) {
  const evaluated = EvaluateEnum(values);
  return EncodeType(evaluated, right, pattern);
}
function EncodeUnion(types, right, pattern, result = []) {
  return guard_exports.ShiftLeft(types, (head2, tail) => EncodeUnion(tail, right, pattern, [...result, EncodeType(head2, [], "")]), () => EncodeTypes(right, `${pattern}(${JoinString(result)})`));
}
function EncodeType(type, right, pattern) {
  return IsEnum2(type) ? EncodeEnum(type.enum, right, pattern) : IsInteger2(type) ? EncodeInteger(right, pattern) : IsLiteral(type) ? EncodeLiteral(type.const, right, pattern) : IsBigInt2(type) ? EncodeBigInt(right, pattern) : IsBoolean3(type) ? EncodeBoolean(right, pattern) : IsNumber3(type) ? EncodeNumber(right, pattern) : IsString3(type) ? EncodeString(right, pattern) : IsTemplateLiteral(type) ? EncodeTemplateLiteral(type.pattern, right, pattern) : IsTemplateLiteralDeferred(type) ? EncodeTemplateLiteralDeferred(type.parameters[0], right, pattern) : IsUnion(type) ? EncodeUnion(type.anyOf, right, pattern) : NeverPattern;
}
function EncodeTypes(types, pattern) {
  return guard_exports.ShiftLeft(types, (left, right) => EncodeType(left, right, pattern), () => pattern);
}
function EncodePattern(types) {
  const encoded = EncodeTypes(types, "");
  const result = `^${encoded}$`;
  return result;
}
function TemplateLiteralEncode(types) {
  const pattern = EncodePattern(types);
  const result = TemplateLiteralCreate(pattern);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/template_literal/instantiate.mjs
function TemplateLiteralAction(types, options) {
  const result = CanInstantiate(types) ? memory_exports.Update(TemplateLiteralEncode(types), {}, options) : TemplateLiteralDeferred(types, options);
  return result;
}
function TemplateLiteralInstantiate(context, state, types, options) {
  const instantiatedTypes = InstantiateTypes(context, state, types);
  return TemplateLiteralAction(instantiatedTypes, options);
}

// ../pi/node_modules/typebox/build/type/types/template_literal.mjs
function TemplateLiteralDeferred(types, options = {}) {
  return Deferred("TemplateLiteral", [types], options);
}
function IsTemplateLiteralDeferred(value) {
  return IsSchema2(value) && guard_exports.HasPropertyKey(value, "action") && guard_exports.IsEqual(value.action, "TemplateLiteral");
}
function TemplateLiteralFromTypes(types) {
  return TemplateLiteralAction(types, {});
}
function TemplateLiteralFromString(template) {
  const types = ParseTemplateIntoTypes(template);
  return TemplateLiteralFromTypes(types);
}
function TemplateLiteral2(input, options = {}) {
  const type = guard_exports.IsString(input) ? TemplateLiteralFromString(input) : TemplateLiteralFromTypes(input);
  return memory_exports.Update(type, {}, options);
}
function IsTemplateLiteral(value) {
  return IsKind(value, "TemplateLiteral");
}

// ../pi/node_modules/typebox/build/type/extends/result.mjs
var result_exports = {};
__export(result_exports, {
  ExtendsFalse: () => ExtendsFalse,
  ExtendsTrue: () => ExtendsTrue,
  ExtendsUnion: () => ExtendsUnion,
  IsExtendsFalse: () => IsExtendsFalse,
  IsExtendsTrue: () => IsExtendsTrue,
  IsExtendsTrueLike: () => IsExtendsTrueLike,
  IsExtendsUnion: () => IsExtendsUnion,
  Match: () => Match4
});
function ExtendsUnion(inferred) {
  return memory_exports.Create({ ["~kind"]: "ExtendsUnion" }, { inferred });
}
function IsExtendsUnion(value) {
  return guard_exports.IsObject(value) && guard_exports.HasPropertyKey(value, "~kind") && guard_exports.HasPropertyKey(value, "inferred") && guard_exports.IsEqual(value["~kind"], "ExtendsUnion") && guard_exports.IsObject(value.inferred);
}
function ExtendsTrue(inferred) {
  return memory_exports.Create({ ["~kind"]: "ExtendsTrue" }, { inferred });
}
function IsExtendsTrue(value) {
  return guard_exports.IsObject(value) && guard_exports.HasPropertyKey(value, "~kind") && guard_exports.HasPropertyKey(value, "inferred") && guard_exports.IsEqual(value["~kind"], "ExtendsTrue") && guard_exports.IsObject(value.inferred);
}
function ExtendsFalse() {
  return memory_exports.Create({ ["~kind"]: "ExtendsFalse" }, {});
}
function IsExtendsFalse(value) {
  return guard_exports.IsObject(value) && guard_exports.HasPropertyKey(value, "~kind") && guard_exports.IsEqual(value["~kind"], "ExtendsFalse");
}
function IsExtendsTrueLike(value) {
  return IsExtendsUnion(value) || IsExtendsTrue(value);
}
function Match4(result, true_, false_) {
  return IsExtendsTrueLike(result) ? true_(result.inferred) : false_();
}

// ../pi/node_modules/typebox/build/type/extends/extends_right.mjs
function ExtendsRightInfer(inferred, name2, left, right) {
  return Match4(ExtendsLeft(inferred, left, right), (checkInferred) => ExtendsTrue(memory_exports.Assign(memory_exports.Assign(inferred, checkInferred), { [name2]: left })), () => ExtendsFalse());
}
function ExtendsRightAny(inferred, _left) {
  return ExtendsTrue(inferred);
}
function ExtendsRightDependent(inferred, left, if_, then_, else_) {
  return Match4(ExtendsLeft(inferred, left, if_), (inferred2) => Match4(ExtendsLeft(inferred2, left, then_), (inferred3) => ExtendsTrue(inferred3), () => ExtendsFalse()), () => Match4(ExtendsLeft(inferred, left, else_), (inferred2) => ExtendsTrue(inferred2), () => ExtendsFalse()));
}
function ExtendsRightEnum(inferred, left, right) {
  const evaluated = EvaluateEnum(right);
  return ExtendsLeft(inferred, left, evaluated);
}
function ExtendsRightIntersect(inferred, left, right) {
  return guard_exports.ShiftLeft(right, (head2, tail) => Match4(ExtendsLeft(inferred, left, head2), (inferred2) => ExtendsRightIntersect(inferred2, left, tail), () => ExtendsFalse()), () => ExtendsTrue(inferred));
}
function ExtendsRightTemplateLiteral(inferred, left, right) {
  const evaluated = EvaluateTemplateLiteral(right);
  return ExtendsLeft(inferred, left, evaluated);
}
function ExtendsRightUnion(inferred, left, right) {
  return guard_exports.ShiftLeft(right, (head2, tail) => Match4(ExtendsLeft(inferred, left, head2), (inferred2) => ExtendsTrue(inferred2), () => ExtendsRightUnion(inferred, left, tail)), () => ExtendsFalse());
}
function ExtendsRight(inferred, left, right) {
  return IsAny(right) ? ExtendsRightAny(inferred, left) : IsDependent(right) ? ExtendsRightDependent(inferred, left, right.if, right.then, right.else) : IsEnum2(right) ? ExtendsRightEnum(inferred, left, right.enum) : IsInfer(right) ? ExtendsRightInfer(inferred, right.name, left, right.extends) : IsIntersect(right) ? ExtendsRightIntersect(inferred, left, right.allOf) : IsTemplateLiteral(right) ? ExtendsRightTemplateLiteral(inferred, left, right.pattern) : IsUnion(right) ? ExtendsRightUnion(inferred, left, right.anyOf) : IsUnknown(right) ? ExtendsTrue(inferred) : ExtendsFalse();
}

// ../pi/node_modules/typebox/build/type/extends/any.mjs
function ExtendsAny(inferred, left, right) {
  return IsInfer(right) ? ExtendsRight(inferred, left, right) : IsAny(right) ? ExtendsTrue(inferred) : IsUnknown(right) ? ExtendsTrue(inferred) : ExtendsUnion(inferred);
}

// ../pi/node_modules/typebox/build/type/extends/array.mjs
function ExtendsImmutable(left, right) {
  const isImmutableLeft = IsImmutable(left);
  const isImmutableRight = IsImmutable(right);
  return isImmutableLeft && isImmutableRight ? true : !isImmutableLeft && isImmutableRight ? true : isImmutableLeft && !isImmutableRight ? false : true;
}
function ExtendsArray(inferred, arrayLeft, left, right) {
  return IsArray2(right) ? ExtendsImmutable(arrayLeft, right) ? ExtendsLeft(inferred, left, right.items) : ExtendsFalse() : ExtendsRight(inferred, arrayLeft, right);
}

// ../pi/node_modules/typebox/build/type/extends/bigint.mjs
function ExtendsBigInt(inferred, left, right) {
  return IsBigInt2(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/boolean.mjs
function ExtendsBoolean(inferred, left, right) {
  return IsBoolean3(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/parameters.mjs
function ParameterCompare(inferred, left, leftRest, right, rightRest) {
  const checkLeft = IsInfer(right) ? left : right;
  const checkRight = IsInfer(right) ? right : left;
  const isLeftOptional = IsOptional(left);
  const isRightOptional = IsOptional(right);
  return !isLeftOptional && isRightOptional ? ExtendsFalse() : Match4(ExtendsLeft(inferred, checkLeft, checkRight), (inferred2) => ExtendsParameters(inferred2, leftRest, rightRest), () => ExtendsFalse());
}
function ParameterRight(inferred, left, leftRest, rightRest) {
  return guard_exports.ShiftLeft(rightRest, (head2, tail) => ParameterCompare(inferred, left, leftRest, head2, tail), () => IsOptional(left) ? ExtendsTrue(inferred) : ExtendsFalse());
}
function ParametersLeft(inferred, left, rightRest) {
  return guard_exports.ShiftLeft(left, (head2, tail) => ParameterRight(inferred, head2, tail, rightRest), () => ExtendsTrue(inferred));
}
function ExtendsParameters(inferred, left, right) {
  return ParametersLeft(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/return_type.mjs
function ExtendsReturnType(inferred, left, right) {
  return IsVoid(right) ? ExtendsTrue(inferred) : ExtendsLeft(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/constructor.mjs
function ExtendsConstructor(inferred, parameters, returnType, right) {
  return IsAny(right) ? ExtendsTrue(inferred) : IsUnknown(right) ? ExtendsTrue(inferred) : IsConstructor2(right) ? Match4(ExtendsParameters(inferred, parameters, right["parameters"]), (inferred2) => ExtendsReturnType(inferred2, returnType, right["instanceType"]), () => ExtendsFalse()) : ExtendsFalse();
}

// ../pi/node_modules/typebox/build/type/extends/dependent.mjs
function ExtendsDependent(inferred, if_, then_, else_, right) {
  return Match4(ExtendsLeft(inferred, if_, right), () => ExtendsLeft(inferred, then_, right), () => ExtendsLeft(inferred, else_, right));
}

// ../pi/node_modules/typebox/build/type/extends/enum.mjs
function ExtendsEnum(inferred, left, right) {
  const evaluated = EvaluateEnum(left);
  return ExtendsLeft(inferred, evaluated, right);
}

// ../pi/node_modules/typebox/build/type/extends/function.mjs
function ExtendsFunction(inferred, parameters, returnType, right) {
  return IsAny(right) ? ExtendsTrue(inferred) : IsUnknown(right) ? ExtendsTrue(inferred) : IsFunction2(right) ? Match4(ExtendsParameters(inferred, parameters, right["parameters"]), (inferred2) => ExtendsReturnType(inferred2, returnType, right["returnType"]), () => ExtendsFalse()) : ExtendsFalse();
}

// ../pi/node_modules/typebox/build/type/extends/integer.mjs
function ExtendsInteger(inferred, left, right) {
  return IsInteger2(right) ? ExtendsTrue(inferred) : IsNumber3(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/intersect.mjs
function ExtendsIntersect(inferred, left, right) {
  const evaluated = EvaluateIntersect(left);
  return ExtendsLeft(inferred, evaluated, right);
}

// ../pi/node_modules/typebox/build/type/extends/literal.mjs
function ExtendsLiteralValue(inferred, left, right) {
  return left === right ? ExtendsTrue(inferred) : ExtendsFalse();
}
function ExtendsLiteralBigInt(inferred, left, right) {
  return IsLiteral(right) ? ExtendsLiteralValue(inferred, left, right.const) : IsBigInt2(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, Literal(left), right);
}
function ExtendsLiteralBoolean(inferred, left, right) {
  return IsLiteral(right) ? ExtendsLiteralValue(inferred, left, right.const) : IsBoolean3(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, Literal(left), right);
}
function ExtendsLiteralNumber(inferred, left, right) {
  return IsLiteral(right) ? ExtendsLiteralValue(inferred, left, right.const) : IsNumber3(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, Literal(left), right);
}
function ExtendsLiteralString(inferred, left, right) {
  return IsLiteral(right) ? ExtendsLiteralValue(inferred, left, right.const) : IsString3(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, Literal(left), right);
}
function ExtendsLiteral(inferred, left, right) {
  return guard_exports.IsBigInt(left.const) ? ExtendsLiteralBigInt(inferred, left.const, right) : guard_exports.IsBoolean(left.const) ? ExtendsLiteralBoolean(inferred, left.const, right) : guard_exports.IsNumber(left.const) ? ExtendsLiteralNumber(inferred, left.const, right) : guard_exports.IsString(left.const) ? ExtendsLiteralString(inferred, left.const, right) : Unreachable();
}

// ../pi/node_modules/typebox/build/type/extends/never.mjs
function ExtendsNever(inferred, left, right) {
  return IsInfer(right) ? ExtendsRight(inferred, left, right) : ExtendsTrue(inferred);
}

// ../pi/node_modules/typebox/build/type/extends/null.mjs
function ExtendsNull(inferred, left, right) {
  return IsNull2(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/number.mjs
function ExtendsNumber(inferred, left, right) {
  return IsNumber3(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/object.mjs
function ExtendsPropertyOptional(inferred, left, right) {
  return IsOptional(left) ? IsOptional(right) ? ExtendsTrue(inferred) : ExtendsFalse() : ExtendsTrue(inferred);
}
function ExtendsProperty(inferred, left, right) {
  return (
    // Right TInfer<TNever> is TExtendsFalse
    IsInfer(right) && IsNever(right.extends) ? ExtendsFalse() : Match4(ExtendsLeft(inferred, left, right), (inferred2) => ExtendsPropertyOptional(inferred2, left, right), () => ExtendsFalse())
  );
}
function ExtractInferredProperties(keys, properties) {
  return keys.reduce((result, key) => {
    return key in properties ? IsExtendsTrueLike(properties[key]) ? { ...result, ...properties[key].inferred } : Unreachable() : Unreachable();
  }, {});
}
function ExtendsPropertiesComparer(inferred, left, right) {
  const properties = {};
  for (const rightKey of guard_exports.Keys(right)) {
    properties[rightKey] = rightKey in left ? ExtendsProperty({}, left[rightKey], right[rightKey]) : IsOptional(right[rightKey]) ? IsInfer(right[rightKey]) ? ExtendsTrue(memory_exports.Assign(inferred, { [right[rightKey].name]: right[rightKey].extends })) : ExtendsTrue(inferred) : ExtendsFalse();
  }
  const checked = guard_exports.Values(properties).every((result) => IsExtendsTrueLike(result));
  const extracted = checked ? ExtractInferredProperties(guard_exports.Keys(properties), properties) : {};
  return checked ? ExtendsTrue(extracted) : ExtendsFalse();
}
function ExtendsProperties(inferred, left, right) {
  const compared = ExtendsPropertiesComparer(inferred, left, right);
  return IsExtendsTrueLike(compared) ? ExtendsTrue(memory_exports.Assign(inferred, compared.inferred)) : ExtendsFalse();
}
function ExtendsObjectToObject(inferred, left, right) {
  return ExtendsProperties(inferred, left, right);
}
function RecordMergeInferred(left, right) {
  return guard_exports.Keys(right).reduce((result, key) => {
    return {
      ...result,
      [key]: guard_exports.HasPropertyKey(left, key) ? IsUnion(result[key]) ? Union([...result[key].anyOf, right[key]]) : Union([left[key], right[key]]) : right[key]
    };
  }, left);
}
function ExtendsRecordComparer(properties, keys, type, result) {
  return guard_exports.ShiftLeft(keys, (left, right) => Match4(ExtendsLeft({}, properties[left], type), (inferred) => ExtendsRecordComparer(properties, right, type, RecordMergeInferred(result, inferred)), () => ExtendsFalse()), () => ExtendsTrue(result));
}
function ExtendsObjectToRecord(inferred, properties, _pattern, value) {
  const keys = guard_exports.Keys(properties);
  const result = ExtendsRecordComparer(properties, keys, value, inferred);
  return result;
}
function ExtendsObject(inferred, left, right) {
  return IsRecord(right) ? ExtendsObjectToRecord(inferred, left, RecordPattern(right), RecordValue(right)) : IsObject2(right) ? ExtendsObjectToObject(inferred, left, right.properties) : ExtendsRight(inferred, _Object_(left), right);
}

// ../pi/node_modules/typebox/build/type/extends/record.mjs
function FromObject4(inferred, properties) {
  return guard_exports.IsEqual(guard_exports.Keys(properties).length, 0) ? ExtendsTrue(inferred) : ExtendsFalse();
}
function FromRecord(inferred, _leftKey, leftValue, _rightKey, rightValue) {
  return ExtendsLeft(inferred, leftValue, rightValue);
}
function ExtendsRecord(inferred, leftPattern, leftValue, right) {
  return IsRecord(right) ? FromRecord(inferred, RecordPatternToType(leftPattern), leftValue, RecordPatternToType(RecordPattern(right)), RecordValue(right)) : IsObject2(right) ? FromObject4(inferred, right.properties) : IsAny(right) ? ExtendsTrue(inferred) : IsUnknown(right) ? ExtendsTrue(inferred) : ExtendsFalse();
}

// ../pi/node_modules/typebox/build/type/extends/string.mjs
function ExtendsString(inferred, left, right) {
  return IsString3(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/symbol.mjs
function ExtendsSymbol(inferred, left, right) {
  return IsSymbol2(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/template_literal.mjs
function ExtendsTemplateLiteral(inferred, left, right) {
  const evaluated = EvaluateTemplateLiteral(left);
  return ExtendsLeft(inferred, evaluated, right);
}

// ../pi/node_modules/typebox/build/type/extends/inference.mjs
function Inferrable(name2, type) {
  return memory_exports.Create({ "~kind": "Inferrable" }, { name: name2, type }, {});
}
function IsInferable(value) {
  return guard_exports.IsObject(value) && guard_exports.HasPropertyKey(value, "~kind") && guard_exports.HasPropertyKey(value, "name") && guard_exports.HasPropertyKey(value, "type") && guard_exports.IsEqual(value["~kind"], "Inferrable") && guard_exports.IsString(value.name) && guard_exports.IsObject(value.type);
}
function TryRestInferable(type) {
  return IsRest(type) ? IsInfer(type.items) ? IsArray2(type.items.extends) ? Inferrable(type.items.name, type.items.extends.items) : IsUnknown(type.items.extends) ? Inferrable(type.items.name, type.items.extends) : void 0 : Unreachable() : void 0;
}
function TryInferable(type) {
  return IsInfer(type) ? Inferrable(type.name, type.extends) : void 0;
}
function TryInferResults(rest, right, result = []) {
  return guard_exports.ShiftLeft(rest, (head2, tail) => Match4(ExtendsLeft({}, head2, right), () => TryInferResults(tail, right, [...result, head2]), () => void 0), () => result);
}
function InferTupleResult(inferred, name2, left, right) {
  const results = TryInferResults(left, right);
  return guard_exports.IsArray(results) ? ExtendsTrue(memory_exports.Assign(inferred, { [name2]: Tuple(results) })) : ExtendsFalse();
}
function InferUnionResult(inferred, name2, left, right) {
  const results = TryInferResults(left, right);
  return guard_exports.IsArray(results) ? ExtendsTrue(memory_exports.Assign(inferred, { [name2]: Union(results) })) : ExtendsFalse();
}

// ../pi/node_modules/typebox/build/type/extends/tuple.mjs
function Reverse(types) {
  return [...types].reverse();
}
function ApplyReverse(types, reversed) {
  return reversed ? Reverse(types) : types;
}
function Reversed(types) {
  const first = types.length > 0 ? types[0] : void 0;
  const inferrable = IsSchema2(first) ? TryRestInferable(first) : void 0;
  return IsSchema2(inferrable);
}
function ElementsCompare(inferred, reversed, left, leftRest, right, rightRest) {
  return Match4(ExtendsLeft(inferred, left, right), (checkInferred) => Elements(checkInferred, reversed, leftRest, rightRest), () => ExtendsFalse());
}
function ElementsLeft(inferred, reversed, leftRest, right, rightRest) {
  const inferable = TryRestInferable(right);
  return (
    // Rest Inferrable Right Means we delegate to TInferTupleResult to Generate a Result
    IsInferable(inferable) ? InferTupleResult(inferred, inferable["name"], ApplyReverse(leftRest, reversed), inferable["type"]) : guard_exports.ShiftLeft(leftRest, (head2, tail) => ElementsCompare(inferred, reversed, head2, tail, right, rightRest), () => ExtendsFalse())
  );
}
function ElementsRight(inferred, reversed, leftRest, rightRest) {
  return guard_exports.ShiftLeft(rightRest, (head2, tail) => ElementsLeft(inferred, reversed, leftRest, head2, tail), () => guard_exports.IsEqual(leftRest.length, 0) ? ExtendsTrue(inferred) : ExtendsFalse());
}
function Elements(inferred, reversed, leftRest, rightRest) {
  return ElementsRight(inferred, reversed, leftRest, rightRest);
}
function ExtendsTupleToTuple(inferred, left, right) {
  const instantiatedRight = InstantiateElements(inferred, State([], []), right);
  const reversed = Reversed(instantiatedRight);
  return Elements(inferred, reversed, ApplyReverse(left, reversed), ApplyReverse(instantiatedRight, reversed));
}
function ExtendsTupleToArray(inferred, left, right) {
  const inferrable = TryInferable(right);
  return IsInferable(inferrable) ? InferUnionResult(inferred, inferrable["name"], left, inferrable["type"]) : guard_exports.ShiftLeft(left, (head2, tail) => Match4(ExtendsLeft(inferred, head2, right), (inferred2) => ExtendsTupleToArray(inferred2, tail, right), () => ExtendsFalse()), () => ExtendsTrue(inferred));
}
function ExtendsTuple(inferred, left, right) {
  const instantiatedLeft = InstantiateElements(inferred, State([], []), left);
  return IsTuple(right) ? ExtendsTupleToTuple(inferred, instantiatedLeft, right.items) : IsArray2(right) ? ExtendsTupleToArray(inferred, instantiatedLeft, right.items) : ExtendsRight(inferred, Tuple(instantiatedLeft), right);
}

// ../pi/node_modules/typebox/build/type/extends/undefined.mjs
function ExtendsUndefined(inferred, left, right) {
  return IsVoid(right) ? ExtendsTrue(inferred) : IsUndefined2(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/union.mjs
function ExtendsUnionSome(inferred, type, unionTypes) {
  return guard_exports.ShiftLeft(unionTypes, (head2, tail) => Match4(ExtendsLeft(inferred, type, head2), (inferred2) => ExtendsTrue(inferred2), () => ExtendsUnionSome(inferred, type, tail)), () => ExtendsFalse());
}
function ExtendsUnionLeft(inferred, left, right) {
  return guard_exports.ShiftLeft(left, (head2, tail) => Match4(ExtendsUnionSome(inferred, head2, right), (inferred2) => ExtendsUnionLeft(inferred2, tail, right), () => ExtendsFalse()), () => ExtendsTrue(inferred));
}
function ExtendsUnion2(inferred, left, right) {
  const inferrable = TryInferable(right);
  return IsInferable(inferrable) ? InferUnionResult(inferred, inferrable.name, left, inferrable.type) : IsUnion(right) ? ExtendsUnionLeft(inferred, left, right.anyOf) : ExtendsUnionLeft(inferred, left, [right]);
}

// ../pi/node_modules/typebox/build/type/extends/unknown.mjs
function ExtendsUnknown(inferred, left, right) {
  return IsInfer(right) ? ExtendsRight(inferred, left, right) : IsAny(right) ? ExtendsTrue(inferred) : IsUnknown(right) ? ExtendsTrue(inferred) : ExtendsFalse();
}

// ../pi/node_modules/typebox/build/type/extends/void.mjs
function ExtendsVoid(inferred, left, right) {
  return IsVoid(right) ? ExtendsTrue(inferred) : ExtendsRight(inferred, left, right);
}

// ../pi/node_modules/typebox/build/type/extends/extends_left.mjs
function ExtendsLeft(inferred, left, right) {
  return IsAny(left) ? ExtendsAny(inferred, left, right) : IsArray2(left) ? ExtendsArray(inferred, left, left.items, right) : IsBigInt2(left) ? ExtendsBigInt(inferred, left, right) : IsBoolean3(left) ? ExtendsBoolean(inferred, left, right) : IsConstructor2(left) ? ExtendsConstructor(inferred, left.parameters, left.instanceType, right) : IsDependent(left) ? ExtendsDependent(inferred, left.if, left.then, left.else, right) : IsEnum2(left) ? ExtendsEnum(inferred, left.enum, right) : IsFunction2(left) ? ExtendsFunction(inferred, left.parameters, left.returnType, right) : IsInteger2(left) ? ExtendsInteger(inferred, left, right) : IsIntersect(left) ? ExtendsIntersect(inferred, left.allOf, right) : IsLiteral(left) ? ExtendsLiteral(inferred, left, right) : IsNever(left) ? ExtendsNever(inferred, left, right) : IsNull2(left) ? ExtendsNull(inferred, left, right) : IsNumber3(left) ? ExtendsNumber(inferred, left, right) : IsObject2(left) ? ExtendsObject(inferred, left.properties, right) : IsRecord(left) ? ExtendsRecord(inferred, RecordPattern(left), RecordValue(left), right) : IsString3(left) ? ExtendsString(inferred, left, right) : IsSymbol2(left) ? ExtendsSymbol(inferred, left, right) : IsTemplateLiteral(left) ? ExtendsTemplateLiteral(inferred, left.pattern, right) : IsTuple(left) ? ExtendsTuple(inferred, left.items, right) : IsUndefined2(left) ? ExtendsUndefined(inferred, left, right) : IsUnion(left) ? ExtendsUnion2(inferred, left.anyOf, right) : IsUnknown(left) ? ExtendsUnknown(inferred, left, right) : IsVoid(left) ? ExtendsVoid(inferred, left, right) : ExtendsFalse();
}

// ../pi/node_modules/typebox/build/type/engine/interface/instantiate.mjs
function InterfaceOperation(heritage, properties) {
  const result = EvaluateIntersect([...heritage, _Object_(properties)]);
  return result;
}
function InterfaceAction(heritage, properties, options) {
  const result = CanInstantiate(heritage) ? memory_exports.Update(InterfaceOperation(heritage, properties), {}, options) : InterfaceDeferred(heritage, properties, options);
  return result;
}
function InterfaceInstantiate(context, state, heritage, properties, options) {
  const instantiatedHeritage = InstantiateTypes(context, state, heritage);
  const instantiatedProperties = InstantiateProperties(context, state, properties);
  return InterfaceAction(instantiatedHeritage, instantiatedProperties, options);
}

// ../pi/node_modules/typebox/build/type/action/interface.mjs
function InterfaceDeferred(heritage, properties, options = {}) {
  return Deferred("Interface", [heritage, properties], options);
}
function IsInterfaceDeferred(value) {
  return IsSchema2(value) && guard_exports.HasPropertyKey(value, "action") && guard_exports.IsEqual(value.action, "Interface");
}
function Interface(heritage, properties, options = {}) {
  return InterfaceAction(heritage, properties, options);
}

// ../pi/node_modules/typebox/build/type/engine/cyclic/check.mjs
function FromRef(stack, context, ref) {
  return stack.includes(ref) ? true : FromType3([...stack, ref], context, context[ref]);
}
function FromProperties(stack, context, properties) {
  const types = PropertyValues(properties);
  return FromTypes2(stack, context, types);
}
function FromTypes2(stack, context, types) {
  return guard_exports.ShiftLeft(types, (left, right) => FromType3(stack, context, left) ? true : FromTypes2(stack, context, right), () => false);
}
function FromType3(stack, context, type) {
  return IsRef2(type) ? FromRef(stack, context, type.$ref) : IsArray2(type) ? FromType3(stack, context, type.items) : IsConstructor2(type) ? FromTypes2(stack, context, [...type.parameters, type.instanceType]) : IsFunction2(type) ? FromTypes2(stack, context, [...type.parameters, type.returnType]) : IsInterfaceDeferred(type) ? FromProperties(stack, context, type.parameters[1]) : IsIntersect(type) ? FromTypes2(stack, context, type.allOf) : IsObject2(type) ? FromProperties(stack, context, type.properties) : IsUnion(type) ? FromTypes2(stack, context, type.anyOf) : IsTuple(type) ? FromTypes2(stack, context, type.items) : IsRecord(type) ? FromType3(stack, context, RecordValue(type)) : false;
}
function CyclicCheck(stack, context, type) {
  const result = FromType3(stack, context, type);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/cyclic/candidates.mjs
function ResolveCandidateKeys(context, keys) {
  return keys.reduce((result, left) => {
    return CyclicCheck([left], context, context[left]) ? [...result, left] : result;
  }, []);
}
function CyclicCandidates(context) {
  const keys = PropertyKeys(context);
  const result = ResolveCandidateKeys(context, keys);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/cyclic/dependencies.mjs
function FromRef2(context, ref, result) {
  return result.includes(ref) ? result : ref in context ? FromType4(context, context[ref], [...result, ref]) : Unreachable();
}
function FromProperties2(context, properties, result) {
  const types = PropertyValues(properties);
  return FromTypes3(context, types, result);
}
function FromTypes3(context, types, result) {
  return types.reduce((result2, left) => {
    return FromType4(context, left, result2);
  }, result);
}
function FromType4(context, type, result) {
  return IsRef2(type) ? FromRef2(context, type.$ref, result) : IsArray2(type) ? FromType4(context, type.items, result) : IsConstructor2(type) ? FromTypes3(context, [...type.parameters, type.instanceType], result) : IsFunction2(type) ? FromTypes3(context, [...type.parameters, type.returnType], result) : IsInterfaceDeferred(type) ? FromProperties2(context, type.parameters[1], result) : IsIntersect(type) ? FromTypes3(context, type.allOf, result) : IsObject2(type) ? FromProperties2(context, type.properties, result) : IsUnion(type) ? FromTypes3(context, type.anyOf, result) : IsTuple(type) ? FromTypes3(context, type.items, result) : IsRecord(type) ? FromType4(context, RecordValue(type), result) : result;
}
function CyclicDependencies(context, key, type) {
  const result = FromType4(context, type, [key]);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/cyclic/extends.mjs
function FromRef3(_ref) {
  return Any();
}
function FromProperties3(properties) {
  return guard_exports.Keys(properties).reduce((result, key) => {
    return { ...result, [key]: FromType5(properties[key]) };
  }, {});
}
function FromTypes4(types) {
  return types.reduce((result, left) => {
    return [...result, FromType5(left)];
  }, []);
}
function FromType5(type) {
  return IsRef2(type) ? FromRef3(type.$ref) : IsArray2(type) ? _Array_(FromType5(type.items), ArrayOptions(type)) : IsConstructor2(type) ? Constructor(FromTypes4(type.parameters), FromType5(type.instanceType)) : IsFunction2(type) ? _Function_(FromTypes4(type.parameters), FromType5(type.returnType)) : IsIntersect(type) ? Intersect(FromTypes4(type.allOf)) : IsObject2(type) ? _Object_(FromProperties3(type.properties)) : IsRecord(type) ? Record(RecordKey(type), FromType5(RecordValue(type))) : IsUnion(type) ? Union(FromTypes4(type.anyOf)) : IsTuple(type) ? Tuple(FromTypes4(type.items)) : type;
}
function CyclicAnyFromParameters(defs, ref) {
  return ref in defs ? FromType5(defs[ref]) : Unknown();
}
function CyclicExtends(type) {
  return CyclicAnyFromParameters(type.$defs, type.$ref);
}

// ../pi/node_modules/typebox/build/type/engine/cyclic/instantiate.mjs
function CyclicInterface(context, heritage, properties) {
  const instantiatedHeritage = InstantiateTypes(context, State([], []), heritage);
  const instantiatedProperties = InstantiateProperties({}, State([], []), properties);
  const evaluatedInterface = EvaluateIntersect([...instantiatedHeritage, _Object_(instantiatedProperties)]);
  return evaluatedInterface;
}
function CyclicDefinitions(context, dependencies) {
  const keys = guard_exports.Keys(context).filter((key) => dependencies.includes(key));
  return keys.reduce((result, key) => {
    const type = context[key];
    const instantiatedType = IsInterfaceDeferred(type) ? CyclicInterface(context, type.parameters[0], type.parameters[1]) : type;
    return { ...result, [key]: instantiatedType };
  }, {});
}
function InstantiateCyclic(context, ref, type) {
  const dependencies = CyclicDependencies(context, ref, type);
  const definitions = CyclicDefinitions(context, dependencies);
  const result = Cyclic(definitions, ref);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/cyclic/target.mjs
function Resolve(defs, ref) {
  return ref in defs ? IsRef2(defs[ref]) ? Resolve(defs, defs[ref].$ref) : defs[ref] : Never();
}
function CyclicTarget(defs, ref) {
  const result = Resolve(defs, ref);
  return result;
}

// ../pi/node_modules/typebox/build/type/extends/extends.mjs
function Canonical(type) {
  return IsCyclic(type) ? CyclicExtends(type) : IsUnsafe(type) ? Unknown() : type;
}
function Extends(inferred, left, right) {
  const canonicalLeft = Canonical(left);
  const canonicalRight = Canonical(right);
  return ExtendsLeft(inferred, canonicalLeft, canonicalRight);
}

// ../pi/node_modules/typebox/build/type/engine/evaluate/compare.mjs
var CompareResultEqual = 0;
var CompareResultDisjoint = 1;
var CompareResultLeftInside = 2;
var CompareResultRightInside = 3;
function Compare(left, right) {
  const extendsCheck = [Extends({}, left, right), Extends({}, right, left)];
  return result_exports.IsExtendsTrueLike(extendsCheck[0]) && result_exports.IsExtendsTrueLike(extendsCheck[1]) ? CompareResultEqual : result_exports.IsExtendsTrueLike(extendsCheck[0]) && result_exports.IsExtendsFalse(extendsCheck[1]) ? CompareResultLeftInside : result_exports.IsExtendsFalse(extendsCheck[0]) && result_exports.IsExtendsTrueLike(extendsCheck[1]) ? CompareResultRightInside : CompareResultDisjoint;
}

// ../pi/node_modules/typebox/build/type/engine/evaluate/broaden.mjs
function BroadenFilter(type, types, result = [], all = types) {
  return guard_exports.ShiftLeft(types, (left, right) => {
    const compare = Compare(type, left);
    return guard_exports.IsEqual(compare, CompareResultLeftInside) || guard_exports.IsEqual(compare, CompareResultEqual) ? all : guard_exports.IsEqual(compare, CompareResultDisjoint) ? BroadenFilter(type, right, [...result, left], all) : BroadenFilter(type, right, result, all);
  }, () => [...result, type]);
}
function BroadenType(type, types, result) {
  const evaluated = EvaluateType(type);
  return IsAny(evaluated) ? [evaluated] : (
    // terminate (always the most broad)
    IsUnknown(evaluated) ? [evaluated] : (
      // terminate (always the most broad)
      IsNever(evaluated) ? BroadenTypes(types, result) : (
        // ignored: never is dropped
        IsObject2(evaluated) ? BroadenTypes(types, [...result, evaluated]) : (
          // objects are always considered (too expensive to compare)
          BroadenTypes(types, BroadenFilter(evaluated, result))
        )
      )
    )
  );
}
function BroadenTypes(types, result = []) {
  return guard_exports.ShiftLeft(types, (left, right) => BroadenType(left, right, result), () => result);
}
function Broaden(types) {
  const broadened = BroadenTypes(types);
  const flattened = Flatten(broadened);
  return flattened;
}

// ../pi/node_modules/typebox/build/type/engine/evaluate/instantiate.mjs
function EvaluateAction(type, options) {
  const result = memory_exports.Update(EvaluateType(type), {}, options);
  return result;
}
function EvaluateInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return EvaluateAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/engine/call/distribute_arguments.mjs
function CollectDistributionNames(expression, result = []) {
  return (
    // Conditional
    IsDeferred(expression) && guard_exports.IsEqual(expression.action, "Conditional") ? IsRef2(expression.parameters[0]) ? CollectDistributionNames(expression.parameters[2], CollectDistributionNames(expression.parameters[3], [...result, expression.parameters[0]["$ref"]])) : CollectDistributionNames(expression.parameters[2], CollectDistributionNames(expression.parameters[3], result)) : IsDeferred(expression) && guard_exports.IsEqual(expression.action, "Mapped") ? IsDeferred(expression.parameters[1]) && guard_exports.IsEqual(expression.parameters[1].action, "KeyOf") && IsRef2(expression.parameters[1].parameters[0]) ? [...result, expression.parameters[1].parameters[0]["$ref"]] : result : result
  );
}
function BuildDistributionArray(parameters, names) {
  return parameters.reduce((result, left) => [...result, names.includes(left.name)], []);
}
function ZipDistributionArray(arguments_2, distributionArray, result = []) {
  return guard_exports.ShiftLeft(arguments_2, (argumentLeft, argumentRight) => guard_exports.ShiftLeft(distributionArray, (booleanLeft, booleanRight) => ZipDistributionArray(argumentRight, booleanRight, [...result, [booleanLeft, argumentLeft]]), () => result), () => result);
}
function CanonicalArgument(type) {
  return IsTemplateLiteral(type) ? EvaluateTemplateLiteral(type.pattern) : IsEnum2(type) ? EvaluateEnum(type.enum) : type;
}
function Expand(type) {
  const canonicalArgument = CanonicalArgument(type);
  return IsUnion(canonicalArgument) ? [...canonicalArgument.anyOf] : [canonicalArgument];
}
function Append(current, type) {
  return current.reduce((result, left) => [...result, [...left, type]], []);
}
function Cross(current, variants) {
  return variants.reduce((result, left) => {
    return [...result, ...Append(current, left)];
  }, []);
}
function Distribute2(zipped) {
  return zipped.reduce((result, left) => {
    return guard_exports.IsEqual(left[0], true) ? Cross(result, Expand(left[1])) : Cross(result, [left[1]]);
  }, [[]]);
}
function DistributeArguments(parameters, arguments_2, expression) {
  const distributionNames = CollectDistributionNames(expression);
  const distributionArray = BuildDistributionArray(parameters, distributionNames);
  const zippedArguments = ZipDistributionArray(arguments_2, distributionArray);
  return IsDeferred(expression) && guard_exports.IsEqual(expression.action, "Conditional") ? Distribute2(zippedArguments) : IsDeferred(expression) && guard_exports.IsEqual(expression.action, "Mapped") ? Distribute2(zippedArguments) : [arguments_2];
}

// ../pi/node_modules/typebox/build/type/engine/call/resolve_target.mjs
function FromNotResolvable() {
  return ["(not-resolvable)", Never()];
}
function FromNotGeneric() {
  return ["(not-generic)", Never()];
}
function FromGeneric(name2, parameters, expression) {
  return [name2, Generic(parameters, expression)];
}
function FromRef4(context, ref, arguments_2) {
  return ref in context ? FromType6(context, ref, context[ref], arguments_2) : FromNotResolvable();
}
function FromType6(context, name2, target, arguments_2) {
  return IsGeneric(target) ? FromGeneric(name2, target.parameters, target.expression) : IsRef2(target) ? FromRef4(context, target.$ref, arguments_2) : FromNotGeneric();
}
function ResolveTarget(context, target, arguments_2) {
  return FromType6(context, "(anonymous)", target, arguments_2);
}

// ../pi/node_modules/typebox/build/type/engine/call/resolve_arguments.mjs
function AssertArgumentExtends(name2, type, extends_) {
  if (IsInfer(type) || IsCall(type) || result_exports.IsExtendsTrueLike(Extends({}, type, extends_)))
    return;
  const cause2 = { parameter: name2, expect: extends_, actual: type };
  throw new Error(`Argument for parameter ${name2} does not satisfy constraint`, { cause: cause2 });
}
function BindArgument(context, state, name2, extends_, type) {
  const instantiatedArgument = InstantiateType(context, state, type);
  AssertArgumentExtends(name2, instantiatedArgument, extends_);
  return memory_exports.Assign(context, { [name2]: instantiatedArgument });
}
function BindArguments(context, state, parameterLeft, parameterRight, arguments_2) {
  const instantiatedExtends = InstantiateType(context, state, parameterLeft.extends);
  const instantiatedEquals = InstantiateType(context, state, parameterLeft.equals);
  return guard_exports.ShiftLeft(arguments_2, (left, right) => BindParameters(BindArgument(context, state, parameterLeft["name"], instantiatedExtends, left), state, parameterRight, right), () => BindParameters(BindArgument(context, state, parameterLeft["name"], instantiatedExtends, instantiatedEquals), state, parameterRight, []));
}
function BindParameters(context, state, parameters, arguments_2) {
  return guard_exports.ShiftLeft(parameters, (left, right) => BindArguments(context, state, left, right, arguments_2), () => context);
}
function ResolveArgumentsContext(context, state, parameters, arguments_2) {
  return BindParameters(context, state, parameters, arguments_2);
}

// ../pi/node_modules/typebox/build/type/engine/call/instantiate.mjs
var instantiationDepth = 0;
var instantiationCount = 0;
function InstantiationAssert() {
  if (guard_exports.IsLessThan(instantiationCount, settings_exports.Get().maxInstantiationCount))
    return;
  throw Error("Type instantiation is excessively deep and possibly infinite");
}
function InstantiationIncrement() {
  InstantiationAssert();
  instantiationCount++;
  instantiationDepth++;
}
function InstantiationDecrement() {
  instantiationDepth--;
  if (guard_exports.IsEqual(instantiationDepth, 0))
    instantiationCount = 0;
}
function Peek(state) {
  const result = guard_exports.IsGreaterThan(state.callstack.length, 0) ? state.callstack[state.callstack.length - 1] : "";
  return result;
}
function IsTailCall(state, name2) {
  const result = guard_exports.IsEqual(Peek(state), name2);
  return result;
}
function CallDispatch(context, state, target, parameters, expression, arguments_2) {
  InstantiationIncrement();
  try {
    const argumentsContext = ResolveArgumentsContext(context, state, parameters, arguments_2);
    const returnType = InstantiateType(argumentsContext, State([...state["callstack"], target["$ref"]], state["visited"]), expression);
    return InstantiateType(argumentsContext, State([], []), returnType);
  } finally {
    InstantiationDecrement();
  }
}
function CallDistributed(context, state, target, parameters, expression, distributedArguments) {
  return distributedArguments.reduce((result, arguments_2) => {
    const returnType = CallDispatch(context, state, target, parameters, expression, arguments_2);
    return [...result, returnType];
  }, []);
}
function CallImmediate(context, state, target, parameters, expression, arguments_2) {
  const distributedArguments = DistributeArguments(parameters, arguments_2, expression);
  const returnTypes = CallDistributed(context, state, target, parameters, expression, distributedArguments);
  const result = guard_exports.IsEqual(returnTypes.length, 1) ? returnTypes[0] : EvaluateUnion(returnTypes);
  return result;
}
function CallInstantiate(context, state, target, arguments_2) {
  const instantiatedArguments = InstantiateTypes(context, state, arguments_2);
  const resolved = ResolveTarget(context, target, arguments_2);
  const name2 = resolved[0];
  const type = resolved[1];
  const result = IsGeneric(type) ? IsTailCall(state, name2) ? CallConstruct(Ref2(name2), instantiatedArguments) : CallImmediate(context, state, Ref2(name2), type.parameters, type.expression, instantiatedArguments) : CallConstruct(target, instantiatedArguments);
  return result;
}

// ../pi/node_modules/typebox/build/type/types/call.mjs
function CallConstruct(target, arguments_2) {
  return memory_exports.Create({ ["~kind"]: "Call" }, { type: "call", target, arguments: arguments_2 }, {});
}
function Call(target, arguments_2) {
  return CallInstantiate({}, State([], []), target, arguments_2);
}
function IsCall(value) {
  return IsKind(value, "Call");
}

// ../pi/node_modules/typebox/build/type/engine/immutable/instantiate_remove.mjs
function RemoveImmutableOperation(type) {
  return memory_exports.Discard(type, ["~immutable"]);
}
function RemoveImmutableAction(type, options) {
  const result = memory_exports.Update(RemoveImmutableOperation(type), {}, options);
  return result;
}
function RemoveImmutableInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return RemoveImmutableAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/engine/intrinsics/mapping.mjs
function ApplyMapping(mapping, value) {
  return mapping(value);
}

// ../pi/node_modules/typebox/build/type/engine/intrinsics/from_literal.mjs
function FromLiteral3(mapping, value) {
  return guard_exports.IsString(value) ? Literal(ApplyMapping(mapping, value)) : Literal(value);
}

// ../pi/node_modules/typebox/build/type/engine/intrinsics/from_template_literal.mjs
function FromTemplateLiteral(mapping, pattern) {
  const evaluated = EvaluateTemplateLiteral(pattern);
  const result = FromType7(mapping, evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/intrinsics/from_union.mjs
function FromUnion2(mapping, types) {
  const result = types.map((type) => FromType7(mapping, type));
  return Union(result);
}

// ../pi/node_modules/typebox/build/type/engine/intrinsics/from_type.mjs
function FromType7(mapping, type) {
  return IsLiteral(type) ? FromLiteral3(mapping, type.const) : IsTemplateLiteral(type) ? FromTemplateLiteral(mapping, type.pattern) : IsUnion(type) ? FromUnion2(mapping, type.anyOf) : type;
}

// ../pi/node_modules/typebox/build/type/action/capitalize.mjs
function CapitalizeDeferred(type, options = {}) {
  return Deferred("Capitalize", [type], options);
}
function Capitalize(type, options = {}) {
  return CapitalizeAction(type, options);
}

// ../pi/node_modules/typebox/build/type/action/lowercase.mjs
function LowercaseDeferred(type, options = {}) {
  return Deferred("Lowercase", [type], options);
}
function Lowercase(type, options = {}) {
  return LowercaseAction(type, options);
}

// ../pi/node_modules/typebox/build/type/action/uncapitalize.mjs
function UncapitalizeDeferred(type, options = {}) {
  return Deferred("Uncapitalize", [type], options);
}
function Uncapitalize(type, options = {}) {
  return UncapitalizeAction(type, options);
}

// ../pi/node_modules/typebox/build/type/action/uppercase.mjs
function UppercaseDeferred(type, options = {}) {
  return Deferred("Uppercase", [type], options);
}
function Uppercase(type, options = {}) {
  return UppercaseAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/intrinsics/instantiate.mjs
var CapitalizeMapping = (input) => input[0].toUpperCase() + input.slice(1);
var LowercaseMapping = (input) => input.toLowerCase();
var UncapitalizeMapping = (input) => input[0].toLowerCase() + input.slice(1);
var UppercaseMapping = (input) => input.toUpperCase();
function CapitalizeAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(FromType7(CapitalizeMapping, type), {}, options) : CapitalizeDeferred(type, options);
  return result;
}
function LowercaseAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(FromType7(LowercaseMapping, type), {}, options) : LowercaseDeferred(type, options);
  return result;
}
function UncapitalizeAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(FromType7(UncapitalizeMapping, type), {}, options) : UncapitalizeDeferred(type, options);
  return result;
}
function UppercaseAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(FromType7(UppercaseMapping, type), {}, options) : UppercaseDeferred(type, options);
  return result;
}
function CapitalizeInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return CapitalizeAction(instantiatedType, options);
}
function LowercaseInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return LowercaseAction(instantiatedType, options);
}
function UncapitalizeInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return UncapitalizeAction(instantiatedType, options);
}
function UppercaseInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return UppercaseAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/conditional.mjs
function ConditionalDeferred(left, right, true_, false_, options = {}) {
  return Deferred("Conditional", [left, right, true_, false_], options);
}
function Conditional(left, right, true_, false_, options = {}) {
  return ConditionalAction({}, State([], []), left, right, true_, false_, options);
}

// ../pi/node_modules/typebox/build/type/engine/conditional/instantiate.mjs
function ConditionalOperation(context, state, left, right, true_, false_) {
  const extendsResult = Extends(context, left, right);
  return result_exports.IsExtendsUnion(extendsResult) ? Union([InstantiateType(extendsResult.inferred, state, true_), InstantiateType(context, state, false_)]) : result_exports.IsExtendsTrue(extendsResult) ? InstantiateType(extendsResult.inferred, state, true_) : InstantiateType(context, state, false_);
}
function ConditionalAction(context, state, left, right, true_, false_, options) {
  const result = CanInstantiate([left, right]) ? memory_exports.Update(ConditionalOperation(context, state, left, right, true_, false_), {}, options) : ConditionalDeferred(left, right, true_, false_, options);
  return result;
}
function ConditionalInstantiate(context, state, left, right, true_, false_, options) {
  const instantiatedLeft = InstantiateType(context, state, left);
  const instantiatedRight = InstantiateType(context, state, right);
  return ConditionalAction(context, state, instantiatedLeft, instantiatedRight, true_, false_, options);
}

// ../pi/node_modules/typebox/build/type/action/constructor_parameters.mjs
function ConstructorParametersDeferred(type, options = {}) {
  return Deferred("ConstructorParameters", [type], options);
}
function ConstructorParameters(type, options = {}) {
  return ConstructorParametersAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/constructor_parameters/instantiate.mjs
function ConstructorParametersOperation(type) {
  const parameters = IsConstructor2(type) ? type["parameters"] : [];
  const instantiatedParameters = InstantiateElements({}, State([], []), parameters);
  const result = Tuple(instantiatedParameters);
  return result;
}
function ConstructorParametersAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(ConstructorParametersOperation(type), {}, options) : ConstructorParametersDeferred(type, options);
  return result;
}
function ConstructorParametersInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return ConstructorParametersAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/exclude.mjs
function ExcludeDeferred(left, right, options = {}) {
  return Deferred("Exclude", [left, right], options);
}
function Exclude(left, right, options = {}) {
  return ExcludeAction(left, right, options);
}

// ../pi/node_modules/typebox/build/type/engine/exclude/instantiate.mjs
function ExcludeAction(left, right, options) {
  const result = CanInstantiate([left, right]) ? memory_exports.Update(ExcludeOperation(left, right), {}, options) : ExcludeDeferred(left, right, options);
  return result;
}
function ExcludeInstantiate(context, state, left, right, options) {
  const instantiatedLeft = InstantiateType(context, state, left);
  const instantiatedRight = InstantiateType(context, state, right);
  return ExcludeAction(instantiatedLeft, instantiatedRight, options);
}

// ../pi/node_modules/typebox/build/type/action/extract.mjs
function ExtractDeferred(left, right, options = {}) {
  return Deferred("Extract", [left, right], options);
}
function Extract(left, right, options = {}) {
  return ExtractAction(left, right, options);
}

// ../pi/node_modules/typebox/build/type/engine/extract/operation.mjs
function ExtractType(left, right) {
  const check = Extends({}, left, right);
  const result = result_exports.IsExtendsTrueLike(check) ? [left] : [];
  return result;
}
function ExtractUnion(left, right, result = []) {
  return guard_exports.ShiftLeft(left, (head2, tail) => ExtractUnion(tail, right, [...result, ...ExtractType(head2, right)]), () => result);
}
function ExtractOperation(left, right) {
  const evaluated = EvaluateType(left);
  const canonical2 = IsUnion(evaluated) ? evaluated.anyOf : [evaluated];
  const remaining = ExtractUnion(canonical2, right);
  const result = EvaluateUnion(remaining);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/extract/instantiate.mjs
function ExtractAction(left, right, options) {
  const result = CanInstantiate([left, right]) ? memory_exports.Update(ExtractOperation(left, right), {}, options) : ExtractDeferred(left, right, options);
  return result;
}
function ExtractInstantiate(context, state, left, right, options) {
  const instantiatedLeft = InstantiateType(context, state, left);
  const instantiatedRight = InstantiateType(context, state, right);
  return ExtractAction(instantiatedLeft, instantiatedRight, options);
}

// ../pi/node_modules/typebox/build/type/engine/helpers/keys_to_indexer.mjs
function KeysToLiterals(keys) {
  return keys.reduce((result, left) => {
    return IsLiteralValue(left) ? [...result, Literal(left)] : result;
  }, []);
}
function KeysToIndexer(keys) {
  const literals = KeysToLiterals(keys);
  const result = Union(literals);
  return result;
}

// ../pi/node_modules/typebox/build/type/action/indexed.mjs
function IndexDeferred(type, indexer, options = {}) {
  return Deferred("Index", [type, indexer], options);
}
function Index(type, indexer_or_keys, options = {}) {
  const indexer = guard_exports.IsArray(indexer_or_keys) ? KeysToIndexer(indexer_or_keys) : indexer_or_keys;
  return IndexAction(type, indexer, options);
}

// ../pi/node_modules/typebox/build/type/engine/object/from_cyclic.mjs
function FromCyclic(defs, ref) {
  const target = CyclicTarget(defs, ref);
  const result = FromType8(target);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/object/from_dependent.mjs
function FromDependent(if_, then_, else_) {
  const evaluated = EvaluateDependent(if_, then_, else_);
  const result = FromType8(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/object/from_intersect.mjs
function CollapseIntersectProperties(left, right) {
  const leftKeys = guard_exports.Keys(left).filter((key) => !guard_exports.HasPropertyKey(right, key));
  const rightKeys = guard_exports.Keys(right).filter((key) => !guard_exports.HasPropertyKey(left, key));
  const sharedKeys = guard_exports.Keys(left).filter((key) => guard_exports.HasPropertyKey(right, key));
  const leftProperties = leftKeys.reduce((result, key) => ({ ...result, [key]: left[key] }), {});
  const rightProperties = rightKeys.reduce((result, key) => ({ ...result, [key]: right[key] }), {});
  const sharedProperties = sharedKeys.reduce((result, key) => ({ ...result, [key]: EvaluateIntersect([left[key], right[key]]) }), {});
  const unique = memory_exports.Assign(leftProperties, rightProperties);
  const shared = memory_exports.Assign(unique, sharedProperties);
  return shared;
}
function FromIntersect(types) {
  return types.reduce((result, left) => {
    return CollapseIntersectProperties(result, FromType8(left));
  }, {});
}

// ../pi/node_modules/typebox/build/type/engine/object/from_object.mjs
function FromObject5(properties) {
  return properties;
}

// ../pi/node_modules/typebox/build/type/engine/object/from_tuple.mjs
function FromTuple(types) {
  const object = TupleToObject(Tuple(types));
  const result = FromType8(object);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/object/from_union.mjs
function CollapseUnionProperties(left, right) {
  const sharedKeys = guard_exports.Keys(left).filter((key) => key in right);
  const result = sharedKeys.reduce((result2, key) => {
    return { ...result2, [key]: EvaluateUnion([left[key], right[key]]) };
  }, {});
  return result;
}
function ReduceVariants(types, result) {
  return guard_exports.ShiftLeft(types, (left, right) => ReduceVariants(right, CollapseUnionProperties(result, FromType8(left))), () => result);
}
function FromUnion3(types) {
  return guard_exports.ShiftLeft(types, (left, right) => ReduceVariants(right, FromType8(left)), () => Unreachable());
}

// ../pi/node_modules/typebox/build/type/engine/object/from_type.mjs
function FromType8(type) {
  return IsCyclic(type) ? FromCyclic(type.$defs, type.$ref) : IsDependent(type) ? FromDependent(type.if, type.then, type.else) : IsIntersect(type) ? FromIntersect(type.allOf) : IsUnion(type) ? FromUnion3(type.anyOf) : IsTuple(type) ? FromTuple(type.items) : IsObject2(type) ? FromObject5(type.properties) : {};
}

// ../pi/node_modules/typebox/build/type/engine/object/collapse.mjs
function CollapseToObject(type) {
  const properties = FromType8(type);
  const result = _Object_(properties);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/helpers/keys.mjs
var integerKeyPattern = new RegExp("^(?:0|[1-9][0-9]*)$");
function ConvertToIntegerKey(value) {
  const normal = `${value}`;
  return integerKeyPattern.test(normal) ? parseInt(normal) : value;
}

// ../pi/node_modules/typebox/build/type/engine/indexed/from_array.mjs
function NormalizeLiteral(value) {
  return Literal(ConvertToIntegerKey(value));
}
function NormalizeIndexerTypes(types) {
  return types.map((type) => NormalizeIndexer(type));
}
function NormalizeIndexer(type) {
  return IsIntersect(type) ? Intersect(NormalizeIndexerTypes(type.allOf)) : IsUnion(type) ? Union(NormalizeIndexerTypes(type.anyOf)) : IsLiteral(type) ? NormalizeLiteral(type.const) : type;
}
function FromArray4(type, indexer) {
  const normalizedIndexer = NormalizeIndexer(indexer);
  const check = Extends({}, normalizedIndexer, Number2());
  const result = (
    // indexer
    result_exports.IsExtendsTrueLike(check) ? type : IsLiteral(indexer) && guard_exports.IsEqual(indexer.const, "length") ? Number2() : Never()
  );
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/indexable/from_cyclic.mjs
function FromCyclic2(defs, ref) {
  const target = CyclicTarget(defs, ref);
  const result = FromType9(target);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/indexable/from_dependent.mjs
function FromDependent2(if_, then_, else_) {
  const evaluated = EvaluateDependent(if_, then_, else_);
  const result = FromType9(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/indexable/from_enum.mjs
function FromEnum(values) {
  const evaluated = EvaluateEnum(values);
  const result = FromType9(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/indexable/from_intersect.mjs
function FromIntersect2(types) {
  const evaluated = EvaluateIntersect(types);
  const result = FromType9(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/indexable/from_literal.mjs
function FromLiteral4(value) {
  const result = [`${value}`];
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/indexable/from_template_literal.mjs
function FromTemplateLiteral2(pattern) {
  const evaluated = EvaluateTemplateLiteral(pattern);
  const result = FromType9(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/indexable/from_union.mjs
function FromUnion4(types) {
  return types.reduce((result, left) => {
    return [...result, ...FromType9(left)];
  }, []);
}

// ../pi/node_modules/typebox/build/type/engine/indexable/from_type.mjs
function FromType9(type) {
  return IsCyclic(type) ? FromCyclic2(type.$defs, type.$ref) : IsDependent(type) ? FromDependent2(type.if, type.then, type.else) : IsEnum2(type) ? FromEnum(type.enum) : IsIntersect(type) ? FromIntersect2(type.allOf) : IsLiteral(type) ? FromLiteral4(type.const) : IsTemplateLiteral(type) ? FromTemplateLiteral2(type.pattern) : IsUnion(type) ? FromUnion4(type.anyOf) : [];
}

// ../pi/node_modules/typebox/build/type/engine/indexable/to_indexable_keys.mjs
function ToIndexableKeys(type) {
  const result = FromType9(type);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/this/expand_this.mjs
function FromTypes5(properties, types) {
  return types.map((type) => FromType10(properties, type));
}
function FromType10(properties, type) {
  return IsArray2(type) ? _Array_(FromType10(properties, type.items)) : IsConstructor2(type) ? Constructor(FromTypes5(properties, type.parameters), FromType10(properties, type.instanceType)) : IsFunction2(type) ? _Function_(FromTypes5(properties, type.parameters), FromType10(properties, type.returnType)) : IsTuple(type) ? Tuple(FromTypes5(properties, type.items)) : IsUnion(type) ? Union(FromTypes5(properties, type.anyOf)) : IsIntersect(type) ? Intersect(FromTypes5(properties, type.allOf)) : IsThis(type) ? _Object_(properties) : type;
}
function ExpandThis(properties, type) {
  const result = FromType10(properties, type);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/indexed/from_object.mjs
function IndexProperty(properties, key) {
  const selectedType = key in properties ? properties[key] : Never();
  const result = ExpandThis(properties, selectedType);
  return result;
}
function IndexProperties(properties, keys) {
  return keys.reduce((result, left) => {
    return [...result, IndexProperty(properties, left)];
  }, []);
}
function FromIndexer(properties, indexer) {
  const keys = ToIndexableKeys(indexer);
  const variants = IndexProperties(properties, keys);
  const result = EvaluateUnion(variants);
  return result;
}
var NumericKeyPattern = new RegExp(IntegerKey);
function NumericKeys(keys) {
  const result = keys.filter((key) => NumericKeyPattern.test(key));
  return result;
}
function FromIndexerNumber(properties) {
  const keys = PropertyKeys(properties);
  const numericKeys = NumericKeys(keys);
  const variants = IndexProperties(properties, numericKeys);
  const result = EvaluateUnion(variants);
  return result;
}
function FromObject6(properties, indexer) {
  const result = IsNumber3(indexer) ? FromIndexerNumber(properties) : FromIndexer(properties, indexer);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/indexed/array_indexer.mjs
function ConvertLiteral(value) {
  return Literal(ConvertToIntegerKey(value));
}
function ArrayIndexerTypes(types) {
  return types.map((type) => FormatArrayIndexer(type));
}
function FormatArrayIndexer(type) {
  return IsIntersect(type) ? Intersect(ArrayIndexerTypes(type.allOf)) : IsUnion(type) ? Union(ArrayIndexerTypes(type.anyOf)) : IsLiteral(type) ? ConvertLiteral(type.const) : type;
}

// ../pi/node_modules/typebox/build/type/engine/indexed/from_tuple.mjs
function IndexElementsWithIndexer(types, indexer) {
  return types.reduceRight((result, right, index) => {
    const check = Extends({}, Literal(index), indexer);
    return result_exports.IsExtendsTrueLike(check) ? [right, ...result] : result;
  }, []);
}
function FromTupleWithIndexer(types, indexer) {
  const formattedArrayIndexer = FormatArrayIndexer(indexer);
  const elements = IndexElementsWithIndexer(types, formattedArrayIndexer);
  return EvaluateUnionFast(elements);
}
function FromTupleWithoutIndexer(types) {
  return EvaluateUnionFast(types);
}
function FromTuple2(types, indexer) {
  return (
    // length (intrinsic)
    IsLiteral(indexer) && guard_exports.IsEqual(indexer.const, "length") ? Literal(types.length) : IsNumber3(indexer) || IsInteger2(indexer) ? FromTupleWithoutIndexer(types) : FromTupleWithIndexer(types, indexer)
  );
}

// ../pi/node_modules/typebox/build/type/engine/indexed/from_type.mjs
function FromType11(type, indexer) {
  return IsArray2(type) ? FromArray4(type.items, indexer) : IsObject2(type) ? FromObject6(type.properties, indexer) : IsTuple(type) ? FromTuple2(type.items, indexer) : Never();
}

// ../pi/node_modules/typebox/build/type/engine/indexed/instantiate.mjs
function NormalizeType(type) {
  const result = IsCyclic(type) || IsDependent(type) || IsIntersect(type) || IsUnion(type) ? CollapseToObject(type) : type;
  return result;
}
function IndexAction(type, indexer, options) {
  const result = CanInstantiate([type, indexer]) ? memory_exports.Update(FromType11(NormalizeType(type), indexer), {}, options) : IndexDeferred(type, indexer, options);
  return result;
}
function IndexInstantiate(context, state, type, indexer, options) {
  const instantiatedType = InstantiateType(context, state, type);
  const instantiatedIndexer = InstantiateType(context, state, indexer);
  return IndexAction(instantiatedType, instantiatedIndexer, options);
}

// ../pi/node_modules/typebox/build/type/action/instance_type.mjs
function InstanceTypeDeferred(type, options = {}) {
  return Deferred("InstanceType", [type], options);
}
function InstanceType(type, options = {}) {
  return InstanceTypeAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/instance_type/instantiate.mjs
function InstanceTypeOperation(type) {
  return IsConstructor2(type) ? type["instanceType"] : Never();
}
function InstanceTypeAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(InstanceTypeOperation(type), {}, options) : InstanceTypeDeferred(type, options);
  return result;
}
function InstanceTypeInstantiate(context, state, type, options = {}) {
  const instantiatedType = InstantiateType(context, state, type);
  return InstanceTypeAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/keyof.mjs
function KeyOfDeferred(type, options = {}) {
  return Deferred("KeyOf", [type], options);
}
function KeyOf2(type, options = {}) {
  return KeyOfAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/keyof/from_any.mjs
function FromAny() {
  return Union([Number2(), String2(), Symbol2()]);
}

// ../pi/node_modules/typebox/build/type/engine/keyof/from_array.mjs
function FromArray5(_type) {
  return Number2();
}

// ../pi/node_modules/typebox/build/type/engine/keyof/from_object.mjs
function FromPropertyKeys(keys) {
  const result = keys.reduce((result2, left) => {
    return IsLiteralValue(left) ? [...result2, Literal(ConvertToIntegerKey(left))] : Unreachable();
  }, []);
  return result;
}
function FromObject7(properties) {
  const propertyKeys = guard_exports.Keys(properties);
  const variants = FromPropertyKeys(propertyKeys);
  const result = EvaluateUnionFast(variants);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/keyof/from_record.mjs
function FromRecord2(type) {
  return RecordKey(type);
}

// ../pi/node_modules/typebox/build/type/engine/keyof/from_tuple.mjs
function FromTuple3(types) {
  const result = types.map((_, index) => Literal(index));
  return EvaluateUnionFast(result);
}

// ../pi/node_modules/typebox/build/type/engine/keyof/from_type.mjs
function FromType12(type) {
  return IsAny(type) ? FromAny() : IsArray2(type) ? FromArray5(type.items) : IsObject2(type) ? FromObject7(type.properties) : IsRecord(type) ? FromRecord2(type) : IsTuple(type) ? FromTuple3(type.items) : Never();
}

// ../pi/node_modules/typebox/build/type/engine/keyof/instantiate.mjs
function NormalizeType2(type) {
  const result = IsCyclic(type) || IsDependent(type) || IsIntersect(type) || IsUnion(type) ? CollapseToObject(type) : type;
  return result;
}
function KeyOfAction(type, options) {
  return CanInstantiate([type]) ? memory_exports.Update(FromType12(NormalizeType2(type)), {}, options) : KeyOfDeferred(type, options);
}
function KeyOfInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return KeyOfAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/mapped.mjs
function MappedDeferred(identifier, type, as, property, options = {}) {
  return Deferred("Mapped", [identifier, type, as, property], options);
}
function Mapped(identifier, type, as, property, options = {}) {
  return MappedAction({}, State([], []), identifier, type, as, property, options);
}

// ../pi/node_modules/typebox/build/type/engine/mapped/mapped_variants.mjs
function FromTemplateLiteral3(pattern) {
  const evaluated = EvaluateTemplateLiteral(pattern);
  const result = FromType13(evaluated);
  return result;
}
function FromUnion5(types) {
  return types.reduce((result, left) => {
    return [...result, ...FromType13(left)];
  }, []);
}
function FromEnum2(values) {
  const evaluated = EvaluateEnum(values);
  const result = FromType13(evaluated);
  return result;
}
function FromLiteral5(value) {
  const result = guard_exports.IsNumber(value) ? [Literal(`${value}`)] : [Literal(value)];
  return result;
}
function FromType13(type) {
  const result = IsEnum2(type) ? FromEnum2(type.enum) : IsLiteral(type) ? FromLiteral5(type.const) : IsTemplateLiteral(type) ? FromTemplateLiteral3(type.pattern) : IsUnion(type) ? FromUnion5(type.anyOf) : [type];
  return result;
}
function MappedVariants(type) {
  const result = FromType13(type);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/mapped/mapped_operation.mjs
function CanonicalAs(instantiatedAs) {
  const result = IsTemplateLiteral(instantiatedAs) ? EvaluateTemplateLiteral(instantiatedAs.pattern) : instantiatedAs;
  return result;
}
function MappedVariant(context, state, identifier, variant, as, property) {
  const variantContext = memory_exports.Assign(context, { [identifier["name"]]: variant });
  const instantiatedAs = InstantiateType(variantContext, state, as);
  const canonicalAs = CanonicalAs(instantiatedAs);
  const instantiatedProperty = InstantiateType(variantContext, state, property);
  return IsLiteralNumber(canonicalAs) || IsLiteralString(canonicalAs) ? { [canonicalAs.const]: instantiatedProperty } : {};
}
function MappedProperties(context, state, identifier, variants, as, property) {
  return variants.reduce((result, left) => {
    return [...result, MappedVariant(context, state, identifier, left, as, property)];
  }, []);
}
function MappedObjects(properties) {
  return properties.reduce((result, left) => {
    return [...result, _Object_(left)];
  }, []);
}
function MappedOperation(context, state, identifier, type, as, property) {
  const variants = MappedVariants(type);
  const mappedProperties = MappedProperties(context, state, identifier, variants, as, property);
  const mappedObjects = MappedObjects(mappedProperties);
  const result = EvaluateIntersect(mappedObjects);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/mapped/instantiate.mjs
function MappedAction(context, state, identifier, type, as, property, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(MappedOperation(context, state, identifier, type, as, property), {}, options) : MappedDeferred(identifier, type, as, property, options);
  return result;
}
function MappedInstantiate(context, state, identifier, type, as, property, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return MappedAction(context, state, identifier, instantiatedType, as, property, options);
}

// ../pi/node_modules/typebox/build/type/engine/module/instantiate.mjs
function InstantiateCyclics(context, declarations, cyclicKeys) {
  const declarationContext = memory_exports.Assign(context, declarations);
  const declarationKeys = guard_exports.Keys(declarations).filter((key) => cyclicKeys.includes(key));
  return declarationKeys.reduce((result, key) => {
    return { ...result, [key]: InstantiateCyclic(declarationContext, key, declarations[key]) };
  }, {});
}
function InstantiateNonCyclics(context, declarations, cyclicKeys) {
  const declarationContext = memory_exports.Assign(context, declarations);
  const declarationKeys = guard_exports.Keys(declarations).filter((key) => !cyclicKeys.includes(key));
  return declarationKeys.reduce((result, key) => {
    return { ...result, [key]: InstantiateType(declarationContext, State([], []), declarations[key]) };
  }, {});
}
function InstantiateModule(context, declarations, options) {
  const cyclicCandidates = CyclicCandidates(declarations);
  const instantiatedCyclics = InstantiateCyclics(context, declarations, cyclicCandidates);
  const instantiatedNonCyclics = InstantiateNonCyclics(context, declarations, cyclicCandidates);
  const instantiatedModule = { ...instantiatedCyclics, ...instantiatedNonCyclics };
  return memory_exports.Update(instantiatedModule, {}, options);
}
function ModuleInstantiate(context, _state, declarations, options) {
  const instantiatedModule = InstantiateModule(context, declarations, options);
  return instantiatedModule;
}

// ../pi/node_modules/typebox/build/type/action/non_nullable.mjs
function NonNullableDeferred(type, options = {}) {
  return Deferred("NonNullable", [type], options);
}
function NonNullable(type, options = {}) {
  return NonNullableAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/non_nullable/instantiate.mjs
function NonNullableOperation(type) {
  const excluded = Union([Null(), Undefined()]);
  return ExcludeAction(type, excluded, {});
}
function NonNullableAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(NonNullableOperation(type), {}, options) : NonNullableDeferred(type, options);
  return result;
}
function NonNullableInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return NonNullableAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/omit.mjs
function OmitDeferred(type, indexer, options = {}) {
  return Deferred("Omit", [type, indexer], options);
}
function Omit(type, indexer_or_keys, options = {}) {
  const indexer = guard_exports.IsArray(indexer_or_keys) ? KeysToIndexer(indexer_or_keys) : indexer_or_keys;
  return OmitAction(type, indexer, options);
}

// ../pi/node_modules/typebox/build/type/engine/indexable/to_indexable.mjs
function ToIndexable(type) {
  const collapsed = CollapseToObject(type);
  const result = IsObject2(collapsed) ? collapsed.properties : Unreachable();
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/omit/from_type.mjs
function FromKeys(properties, keys) {
  const result = guard_exports.Keys(properties).reduce((result2, key) => {
    return keys.includes(key) ? result2 : { ...result2, [key]: properties[key] };
  }, {});
  return result;
}
function FromType14(type, indexer) {
  const indexable = ToIndexable(type);
  const indexableKeys = ToIndexableKeys(indexer);
  const omitted2 = FromKeys(indexable, indexableKeys);
  const result = _Object_(omitted2);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/omit/instantiate.mjs
function OmitAction(type, indexer, options) {
  const result = CanInstantiate([type, indexer]) ? memory_exports.Update(FromType14(type, indexer), {}, options) : OmitDeferred(type, indexer, options);
  return result;
}
function OmitInstantiate(context, state, type, indexer, options) {
  const instantiatedType = InstantiateType(context, state, type);
  const instantiatedIndexer = InstantiateType(context, state, indexer);
  return OmitAction(instantiatedType, instantiatedIndexer, options);
}

// ../pi/node_modules/typebox/build/type/action/parameters.mjs
function ParametersDeferred(type, options = {}) {
  return Deferred("Parameters", [type], options);
}
function Parameters(type, options = {}) {
  return ParametersAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/parameters/instantiate.mjs
function ParametersOperation(type) {
  const parameters = IsFunction2(type) ? type["parameters"] : [];
  const instantiatedParameters = InstantiateElements({}, State([], []), parameters);
  const result = Tuple(instantiatedParameters);
  return result;
}
function ParametersAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(ParametersOperation(type), {}, options) : ParametersDeferred(type, options);
  return result;
}
function ParametersInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return ParametersAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/partial.mjs
function PartialDeferred(type, options = {}) {
  return Deferred("Partial", [type], options);
}
function Partial(type, options = {}) {
  return PartialAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/partial/from_cyclic.mjs
function FromCyclic3(defs, ref) {
  const target = CyclicTarget(defs, ref);
  const partial = FromType15(target);
  const result = Cyclic(memory_exports.Assign(defs, { [ref]: partial }), ref);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/partial/from_dependent.mjs
function FromDependent3(if_, then_, else_) {
  const evaluated = EvaluateDependent(if_, then_, else_);
  const result = FromType15(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/partial/from_intersect.mjs
function FromIntersect3(types) {
  const evaluated = EvaluateIntersect(types);
  const result = FromType15(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/partial/from_union.mjs
function FromUnion6(types) {
  const result = types.map((type) => FromType15(type));
  return Union(result);
}

// ../pi/node_modules/typebox/build/type/engine/partial/from_object.mjs
function FromObject8(properties) {
  const mapped = guard_exports.Keys(properties).reduce((result2, left) => {
    return { ...result2, [left]: AddOptional(properties[left]) };
  }, {});
  const result = _Object_(mapped);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/partial/from_type.mjs
function FromType15(type) {
  return IsCyclic(type) ? FromCyclic3(type.$defs, type.$ref) : IsDependent(type) ? FromDependent3(type.if, type.then, type.else) : IsIntersect(type) ? FromIntersect3(type.allOf) : IsUnion(type) ? FromUnion6(type.anyOf) : IsObject2(type) ? FromObject8(type.properties) : _Object_({});
}

// ../pi/node_modules/typebox/build/type/engine/partial/instantiate.mjs
function PartialAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(FromType15(type), {}, options) : PartialDeferred(type, options);
  return result;
}
function PartialInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return PartialAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/pick.mjs
function PickDeferred(type, indexer, options = {}) {
  return Deferred("Pick", [type, indexer], options);
}
function Pick(type, indexer_or_keys, options = {}) {
  const indexer = guard_exports.IsArray(indexer_or_keys) ? KeysToIndexer(indexer_or_keys) : indexer_or_keys;
  return PickAction(type, indexer, options);
}

// ../pi/node_modules/typebox/build/type/engine/pick/from_type.mjs
function FromKeys2(properties, keys) {
  const result = guard_exports.Keys(properties).reduce((result2, key) => {
    return keys.includes(key) ? memory_exports.Assign(result2, { [key]: properties[key] }) : result2;
  }, {});
  return result;
}
function FromType16(type, indexer) {
  const indexable = ToIndexable(type);
  const keys = ToIndexableKeys(indexer);
  const applied = FromKeys2(indexable, keys);
  const result = _Object_(applied);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/pick/instantiate.mjs
function PickAction(type, indexer, options) {
  const result = CanInstantiate([type, indexer]) ? memory_exports.Update(FromType16(type, indexer), {}, options) : PickDeferred(type, indexer, options);
  return result;
}
function PickInstantiate(context, state, type, indexer, options) {
  const instantiatedType = InstantiateType(context, state, type);
  const instantiatedIndexer = InstantiateType(context, state, indexer);
  return PickAction(instantiatedType, instantiatedIndexer, options);
}

// ../pi/node_modules/typebox/build/type/action/readonly_object.mjs
function ReadonlyObjectDeferred(type, options = {}) {
  return Deferred("ReadonlyObject", [type], options);
}
function ReadonlyObject(type, options = {}) {
  return ReadonlyObjectAction(type, options);
}
var ReadonlyType = ReadonlyObject;

// ../pi/node_modules/typebox/build/type/engine/readonly_object/from_array.mjs
function FromArray6(type) {
  const result = AddImmutable(_Array_(type));
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/readonly_object/from_cyclic.mjs
function FromCyclic4(defs, ref) {
  const target = CyclicTarget(defs, ref);
  const partial = FromType17(target);
  const result = Cyclic(memory_exports.Assign(defs, { [ref]: partial }), ref);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/readonly_object/from_dependent.mjs
function FromDependent4(if_, then_, else_) {
  const evaluated = EvaluateDependent(if_, then_, else_);
  const result = FromType17(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/readonly_object/from_intersect.mjs
function FromIntersect4(types) {
  const evaluated = EvaluateIntersect(types);
  const result = FromType17(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/readonly_object/from_object.mjs
function FromObject9(properties) {
  const mapped = guard_exports.Keys(properties).reduce((result2, left) => {
    return { ...result2, [left]: AddReadonly(properties[left]) };
  }, {});
  const result = _Object_(mapped);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/readonly_object/from_tuple.mjs
function FromTuple4(types) {
  const result = AddImmutable(Tuple(types));
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/readonly_object/from_union.mjs
function FromUnion7(types) {
  const result = types.map((type) => FromType17(type));
  return Union(result);
}

// ../pi/node_modules/typebox/build/type/engine/readonly_object/from_type.mjs
function FromType17(type) {
  return IsArray2(type) ? FromArray6(type.items) : IsCyclic(type) ? FromCyclic4(type.$defs, type.$ref) : IsDependent(type) ? FromDependent4(type.if, type.then, type.else) : IsIntersect(type) ? FromIntersect4(type.allOf) : IsObject2(type) ? FromObject9(type.properties) : IsTuple(type) ? FromTuple4(type.items) : IsUnion(type) ? FromUnion7(type.anyOf) : type;
}

// ../pi/node_modules/typebox/build/type/engine/readonly_object/instantiate.mjs
function ReadonlyObjectAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(FromType17(type), {}, options) : ReadonlyObjectDeferred(type);
  return result;
}
function ReadonlyObjectInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return ReadonlyObjectAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/engine/ref/instantiate.mjs
function RefInstantiate(context, state, type, ref) {
  return state.visited.includes(ref) ? type : ref in context ? InstantiateType(context, State(state["callstack"], [...state["visited"], ref]), context[ref]) : type;
}

// ../pi/node_modules/typebox/build/type/engine/required/from_cyclic.mjs
function FromCyclic5(defs, ref) {
  const target = CyclicTarget(defs, ref);
  const partial = FromType18(target);
  const result = Cyclic(memory_exports.Assign(defs, { [ref]: partial }), ref);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/required/from_dependent.mjs
function FromDependent5(if_, then_, else_) {
  const evaluated = EvaluateDependent(if_, then_, else_);
  const result = FromType18(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/required/from_intersect.mjs
function FromIntersect5(types) {
  const evaluated = EvaluateIntersect(types);
  const result = FromType18(evaluated);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/required/from_union.mjs
function FromUnion8(types) {
  const result = types.map((type) => FromType18(type));
  return Union(result);
}

// ../pi/node_modules/typebox/build/type/engine/required/from_object.mjs
function FromObject10(properties) {
  const mapped = guard_exports.Keys(properties).reduce((result2, left) => {
    return { ...result2, [left]: RemoveOptional(properties[left]) };
  }, {});
  const result = _Object_(mapped);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/required/from_type.mjs
function FromType18(type) {
  return IsCyclic(type) ? FromCyclic5(type.$defs, type.$ref) : IsDependent(type) ? FromDependent5(type.if, type.then, type.else) : IsIntersect(type) ? FromIntersect5(type.allOf) : IsUnion(type) ? FromUnion8(type.anyOf) : IsObject2(type) ? FromObject10(type.properties) : _Object_({});
}

// ../pi/node_modules/typebox/build/type/action/required.mjs
function RequiredDeferred(type, options = {}) {
  return Deferred("Required", [type], options);
}
function Required(type, options = {}) {
  return RequiredAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/required/instantiate.mjs
function RequiredAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(FromType18(type), {}, options) : RequiredDeferred(type, options);
  return result;
}
function RequiredInstantiate(context, state, type, options) {
  const instaniatedType = InstantiateType(context, state, type);
  return RequiredAction(instaniatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/return_type.mjs
function ReturnTypeDeferred(type, options = {}) {
  return Deferred("ReturnType", [type], options);
}
function ReturnType(type, options = {}) {
  return ReturnTypeAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/return_type/instantiate.mjs
function ReturnTypeOperation(type) {
  return IsFunction2(type) ? type["returnType"] : Never();
}
function ReturnTypeAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(ReturnTypeOperation(type), {}, options) : ReturnTypeDeferred(type, options);
  return result;
}
function ReturnTypeInstantiate(context, state, type, options = {}) {
  const instantiatedType = InstantiateType(context, state, type);
  return ReturnTypeAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/with.mjs
function WithDeferred(type, options) {
  return Deferred("With", [type, options], {});
}
function With2(type, options) {
  return WithAction(type, options);
}

// ../pi/node_modules/typebox/build/type/engine/with/instantiate.mjs
function WithAction(type, options) {
  const result = CanInstantiate([type]) ? memory_exports.Update(type, {}, options) : WithDeferred(type, options);
  return result;
}
function WithInstantiate(context, state, type, options) {
  const instaniatedType = InstantiateType(context, state, type);
  return WithAction(instaniatedType, options);
}

// ../pi/node_modules/typebox/build/type/engine/rest/spread.mjs
function SpreadElement(type) {
  const result = IsRest(type) ? IsTuple(type.items) ? RestSpread(type.items.items) : IsInfer(type.items) ? [type] : IsRef2(type.items) ? [type] : [Never()] : [type];
  return result;
}
function RestSpread(types) {
  const result = types.reduce((result2, left) => {
    return [...result2, ...SpreadElement(left)];
  }, []);
  return result;
}

// ../pi/node_modules/typebox/build/type/engine/instantiate.mjs
function State(callstack, visited2) {
  return { callstack, visited: visited2 };
}
function CanInstantiate(types) {
  return guard_exports.ShiftLeft(types, (left, right) => IsRef2(left) ? false : CanInstantiate(right), () => true);
}
function InstantiateProperties(context, state, properties) {
  return guard_exports.Keys(properties).reduce((result, key) => {
    return { ...result, [key]: InstantiateType(context, state, properties[key]) };
  }, {});
}
function InstantiateElements(context, state, types) {
  const elements = InstantiateTypes(context, state, types);
  const result = RestSpread(elements);
  return result;
}
function InstantiateTypes(context, state, types) {
  return types.map((type) => InstantiateType(context, state, type));
}
function WithModifiers(type, instantiatedType) {
  const withOptional = IsOptional(type) ? AddOptionalAction(instantiatedType, {}) : instantiatedType;
  const withReadonly = IsReadonly(type) ? AddReadonlyAction(withOptional, {}) : withOptional;
  const withImmutable = IsImmutable(type) ? AddImmutableAction(withReadonly, {}) : withReadonly;
  return withImmutable;
}
function InstantiateDeferred(context, state, action, parameters, options) {
  return (
    // Modifiers
    guard_exports.IsEqual(action, "AddImmutable") ? AddImmutableInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "RemoveImmutable") ? RemoveImmutableInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "AddReadonly") ? AddReadonlyInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "RemoveReadonly") ? RemoveReadonlyInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "AddOptional") ? AddOptionalInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "RemoveOptional") ? RemoveOptionalInstantiate(context, state, parameters[0], options) : (
      // Actions
      guard_exports.IsEqual(action, "Capitalize") ? CapitalizeInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Conditional") ? ConditionalInstantiate(context, state, parameters[0], parameters[1], parameters[2], parameters[3], options) : guard_exports.IsEqual(action, "ConstructorParameters") ? ConstructorParametersInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Evaluate") ? EvaluateInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Exclude") ? ExcludeInstantiate(context, state, parameters[0], parameters[1], options) : guard_exports.IsEqual(action, "Extract") ? ExtractInstantiate(context, state, parameters[0], parameters[1], options) : guard_exports.IsEqual(action, "Index") ? IndexInstantiate(context, state, parameters[0], parameters[1], options) : guard_exports.IsEqual(action, "InstanceType") ? InstanceTypeInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Interface") ? InterfaceInstantiate(context, state, parameters[0], parameters[1], options) : guard_exports.IsEqual(action, "KeyOf") ? KeyOfInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Lowercase") ? LowercaseInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Mapped") ? MappedInstantiate(context, state, parameters[0], parameters[1], parameters[2], parameters[3], options) : guard_exports.IsEqual(action, "Module") ? ModuleInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "NonNullable") ? NonNullableInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Pick") ? PickInstantiate(context, state, parameters[0], parameters[1], options) : guard_exports.IsEqual(action, "Parameters") ? ParametersInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Partial") ? PartialInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Omit") ? OmitInstantiate(context, state, parameters[0], parameters[1], options) : guard_exports.IsEqual(action, "ReadonlyObject") ? ReadonlyObjectInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Record") ? RecordInstantiate(context, state, parameters[0], parameters[1], options) : guard_exports.IsEqual(action, "Required") ? RequiredInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "ReturnType") ? ReturnTypeInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "TemplateLiteral") ? TemplateLiteralInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Uncapitalize") ? UncapitalizeInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "Uppercase") ? UppercaseInstantiate(context, state, parameters[0], options) : guard_exports.IsEqual(action, "With") ? WithInstantiate(context, state, parameters[0], parameters[1]) : Deferred(action, parameters, options)
    )
  );
}
function InstantiateImmediate(context, state, type) {
  const instantiatedType = IsRef2(type) ? RefInstantiate(context, state, type, type.$ref) : IsArray2(type) ? _Array_(InstantiateType(context, state, type.items), ArrayOptions(type)) : IsCall(type) ? CallInstantiate(context, state, type.target, type.arguments) : IsConstructor2(type) ? Constructor(InstantiateTypes(context, state, type.parameters), InstantiateType(context, state, type.instanceType), ConstructorOptions(type)) : IsFunction2(type) ? _Function_(InstantiateTypes(context, state, type.parameters), InstantiateType(context, state, type.returnType), FunctionOptions(type)) : IsDependent(type) ? Dependent(InstantiateType(context, state, type.if), InstantiateType(context, state, type.then), InstantiateType(context, state, type.else), DependentOptions(type)) : IsIntersect(type) ? Intersect(InstantiateTypes(context, state, type.allOf), IntersectOptions(type)) : IsObject2(type) ? _Object_(InstantiateProperties(context, state, type.properties), ObjectOptions(type)) : IsRecord(type) ? RecordFromPattern(RecordPattern(type), InstantiateType(context, state, RecordValue(type))) : IsRest(type) ? Rest(InstantiateType(context, state, type.items)) : IsTuple(type) ? Tuple(InstantiateElements(context, state, type.items), TupleOptions(type)) : IsUnion(type) ? Union(InstantiateTypes(context, state, type.anyOf), UnionOptions(type)) : type;
  const withModifiers = WithModifiers(type, instantiatedType);
  return withModifiers;
}
function InstantiateType(context, state, type) {
  const result = IsDeferred(type) ? InstantiateDeferred(context, state, type.action, type.parameters, type.options) : InstantiateImmediate(context, state, type);
  return result;
}
function Instantiate(context, type) {
  return InstantiateType(context, State([], []), type);
}

// ../pi/node_modules/typebox/build/type/engine/immutable/instantiate_add.mjs
function AddImmutableOperation(type) {
  return memory_exports.Update(type, { "~immutable": true }, {});
}
function AddImmutableAction(type, options) {
  const result = memory_exports.Update(AddImmutableOperation(type), {}, options);
  return result;
}
function AddImmutableInstantiate(context, state, type, options) {
  const instantiatedType = InstantiateType(context, state, type);
  return AddImmutableAction(instantiatedType, options);
}

// ../pi/node_modules/typebox/build/type/action/_add_immutable.mjs
function AddImmutableDeferred(type, options = {}) {
  return Deferred("AddImmutable", [type], options);
}
function AddImmutable(type, options = {}) {
  return AddImmutableAction(type, options);
}

// ../pi/node_modules/typebox/build/type/action/evaluate.mjs
function EvaluateDeferred(type, options = {}) {
  return Deferred("Evaluate", [type], options);
}
function Evaluate(type, options = {}) {
  return EvaluateAction(type, options);
}

// ../pi/node_modules/typebox/build/type/action/module.mjs
function ModuleDeferred(declarations, options = {}) {
  return Deferred("Module", [declarations], options);
}
function Module3(declarations, options = {}) {
  return ModuleInstantiate({}, State([], []), declarations, options);
}

// ../pi/node_modules/typebox/build/type/engine/priority/priority.mjs
function Comparer(left, right) {
  const compareResult = Compare(left, right);
  return guard_exports.IsEqual(compareResult, CompareResultRightInside) ? 1 : guard_exports.IsEqual(compareResult, CompareResultDisjoint) ? 1 : 0;
}
function Insert(type, types, result = []) {
  return guard_exports.ShiftLeft(types, (left, right) => guard_exports.IsEqual(Comparer(type, left), 1) ? Insert(type, right, [...result, left]) : [...result, type, ...types], () => [...result, type]);
}
function Sort(types, result = []) {
  return guard_exports.ShiftLeft(types, (left, right) => Sort(right, Insert(left, result)), () => result);
}
function Priority(types) {
  const result = Sort(types);
  return result;
}

// ../pi/node_modules/typebox/build/type/script/script.mjs
function Script2(...args2) {
  const [context, input, options] = arguments_exports.Match(args2, {
    2: (script, options2) => guard_exports.IsString(script) ? [{}, script, options2] : [script, options2, {}],
    3: (context2, script, options2) => [context2, script, options2],
    1: (script) => [{}, script, {}]
  });
  const result = Script(input);
  const parsed = guard_exports.IsArray(result) && guard_exports.IsEqual(result.length, 2) ? InstantiateType(context, State([], []), result[0]) : Never();
  return memory_exports.Update(parsed, {}, options);
}

// ../pi/node_modules/typebox/build/value/clean/from_array.mjs
function FromArray7(context, type, value) {
  if (!guard_exports.IsArray(value))
    return value;
  return value.map((value2) => FromType19(context, type.items, value2));
}

// ../pi/node_modules/typebox/build/value/clean/from_cyclic.mjs
function FromCyclic6(context, type, value) {
  return FromType19({ ...context, ...type.$defs }, Ref2(type.$ref), value);
}

// ../pi/node_modules/typebox/build/value/clean/from_intersect.mjs
function EvaluateIntersection(context, type) {
  const additionalProperties = guard_exports.HasPropertyKey(type, "unevaluatedProperties") ? { additionalProperties: type.unevaluatedProperties } : {};
  const instantiated = Instantiate(context, type);
  const evaluated = Evaluate(instantiated);
  return IsObject2(evaluated) ? With2(evaluated, additionalProperties) : evaluated;
}
function FromIntersect6(context, type, value) {
  const evaluated = EvaluateIntersection(context, type);
  return FromType19(context, evaluated, value);
}

// ../pi/node_modules/typebox/build/value/clean/additional.mjs
function GetAdditionalProperties(type) {
  const additionalProperties = guard_exports.HasPropertyKey(type, "additionalProperties") ? type.additionalProperties : void 0;
  return additionalProperties;
}

// ../pi/node_modules/typebox/build/value/clean/from_object.mjs
function FromObject11(context, type, value) {
  if (!guard_exports.IsObject(value) || guard_exports.IsArray(value))
    return value;
  const additionalProperties = GetAdditionalProperties(type);
  for (const key of guard_exports.Keys(value)) {
    if (guard_exports.HasPropertyKey(type.properties, key)) {
      value[key] = FromType19(context, type.properties[key], value[key]);
      continue;
    }
    const unknownCheck = (
      // 1. additionalProperties: true
      guard_exports.IsBoolean(additionalProperties) && guard_exports.IsEqual(additionalProperties, true) || IsSchema2(additionalProperties) && Check2(context, additionalProperties, value[key])
    );
    if (unknownCheck) {
      value[key] = FromType19(context, additionalProperties, value[key]);
      continue;
    }
    delete value[key];
  }
  return value;
}

// ../pi/node_modules/typebox/build/value/clean/from_record.mjs
function FromRecord3(context, type, value) {
  if (!guard_exports.IsObject(value))
    return value;
  const additionalProperties = GetAdditionalProperties(type);
  const [recordPattern, recordValue] = [new RegExp(RecordPattern(type)), RecordValue(type)];
  for (const key of guard_exports.Keys(value)) {
    if (recordPattern.test(key)) {
      value[key] = FromType19(context, recordValue, value[key]);
      continue;
    }
    const unknownCheck = (
      // 1. additionalProperties: true
      guard_exports.IsBoolean(additionalProperties) && guard_exports.IsEqual(additionalProperties, true) || IsSchema2(additionalProperties) && Check2(context, additionalProperties, value[key])
    );
    if (unknownCheck) {
      value[key] = FromType19(context, additionalProperties, value[key]);
      continue;
    }
    delete value[key];
  }
  return value;
}

// ../pi/node_modules/typebox/build/value/clean/from_ref.mjs
function FromRef5(context, type, value) {
  return guard_exports.HasPropertyKey(context, type.$ref) ? FromType19(context, context[type.$ref], value) : value;
}

// ../pi/node_modules/typebox/build/value/clean/from_tuple.mjs
function FromTuple5(context, schema, value) {
  if (!guard_exports.IsArray(value))
    return value;
  const length = Math.min(value.length, schema.items.length);
  for (let index = 0; index < length; index++) {
    value[index] = FromType19(context, schema.items[index], value[index]);
  }
  return guard_exports.IsGreaterThan(value.length, length) ? value.slice(0, length) : value;
}

// ../pi/node_modules/typebox/build/value/clone/clone.mjs
function Clone2(value) {
  return Clone(value);
}

// ../pi/node_modules/typebox/build/value/clean/from_union.mjs
function FromUnion9(context, type, value) {
  for (const schema of type.anyOf) {
    const clean = FromType19(context, schema, Clone2(value));
    if (Check2(context, schema, clean))
      return clean;
  }
  return value;
}

// ../pi/node_modules/typebox/build/value/clean/from_type.mjs
function FromType19(context, type, value) {
  return IsArray2(type) ? FromArray7(context, type, value) : IsCyclic(type) ? FromCyclic6(context, type, value) : IsIntersect(type) ? FromIntersect6(context, type, value) : IsObject2(type) ? FromObject11(context, type, value) : IsRecord(type) ? FromRecord3(context, type, value) : IsRef2(type) ? FromRef5(context, type, value) : IsTuple(type) ? FromTuple5(context, type, value) : IsUnion(type) ? FromUnion9(context, type, value) : value;
}

// ../pi/node_modules/typebox/build/value/shared/union_priority_sort.mjs
function Modifiers(type, next) {
  for (const key of guard_default.Keys(type)) {
    if (guard_default.HasPropertyKey(next, key))
      continue;
    next[key] = type[key];
  }
  return next;
}
function FromProperties4(properties) {
  const result = {};
  for (const key of guard_default.Keys(properties))
    result[key] = FromType20(properties[key]);
  return result;
}
function FromPriorityTypes(types) {
  return FromTypes6(Priority(types));
}
function FromTypes6(types) {
  return types.map((type) => FromType20(type));
}
function FromType20(type) {
  const next = IsArray2(type) ? _Array_(FromType20(type.items), ArrayOptions(type)) : IsIntersect(type) ? Intersect(FromTypes6(type.allOf)) : IsUnion(type) ? Union(FromPriorityTypes(type.anyOf)) : IsObject2(type) ? _Object_(FromProperties4(type.properties)) : IsRecord(type) ? Record(RecordKey(type), FromType20(RecordValue(type))) : IsTuple(type) ? Tuple(FromTypes6(type.items)) : type;
  return Modifiers(type, next);
}
function UnionPrioritySort(type) {
  const result = FromType20(type);
  return result;
}

// ../pi/node_modules/typebox/build/value/clean/clean.mjs
function Clean(...args2) {
  const [context, type, value] = arguments_exports.Match(args2, {
    3: (context2, type2, value2) => [context2, type2, value2],
    2: (type2, value2) => [{}, type2, value2]
  });
  const sorted = settings_exports.Get().unionPrioritySort ? UnionPrioritySort(type) : type;
  return FromType19(context, sorted, value);
}

// ../pi/node_modules/typebox/build/value/convert/try/try.mjs
var try_exports = {};
__export(try_exports, {
  Fail: () => Fail,
  IsOk: () => IsOk,
  Ok: () => Ok,
  TryArray: () => TryArray,
  TryBigInt: () => TryBigInt,
  TryBoolean: () => TryBoolean,
  TryNull: () => TryNull,
  TryNumber: () => TryNumber,
  TryString: () => TryString,
  TryUndefined: () => TryUndefined
});

// ../pi/node_modules/typebox/build/value/convert/try/try_result.mjs
function IsOk(value) {
  return guard_exports.IsObject(value) && guard_exports.HasPropertyKey(value, "value");
}
function Ok(value) {
  return { value };
}
function Fail() {
  return void 0;
}

// ../pi/node_modules/typebox/build/value/convert/try/try_array.mjs
function TryArray(value) {
  return guard_exports.IsArray(value) ? Ok(value) : Ok([value]);
}

// ../pi/node_modules/typebox/build/value/convert/try/try_bigint.mjs
function FromBoolean2(value) {
  return guard_exports.IsEqual(value, true) ? Ok(BigInt(1)) : Ok(BigInt(0));
}
var bigintPattern = /^-?(0|[1-9]\d*)n$/;
var decimalPattern = /^-?(0|[1-9]\d*)\.\d+$/;
var integerPattern = /^-?(0|[1-9]\d*)$/;
function IsStringBigIntLike(value) {
  return bigintPattern.test(value);
}
function IsStringDecimalLike(value) {
  return decimalPattern.test(value);
}
function IsStringIntegerLike(value) {
  return integerPattern.test(value);
}
function FromString2(value) {
  const lowercase = value.toLowerCase();
  return IsStringBigIntLike(value) ? Ok(BigInt(value.slice(0, value.length - 1))) : IsStringDecimalLike(value) ? Ok(BigInt(value.split(".")[0])) : IsStringIntegerLike(value) ? Ok(BigInt(value)) : guard_exports.IsEqual(lowercase, "false") ? Ok(BigInt(0)) : guard_exports.IsEqual(lowercase, "true") ? Ok(BigInt(1)) : Fail();
}
function TryBigInt(value) {
  return guard_exports.IsBigInt(value) ? Ok(value) : guard_exports.IsBoolean(value) ? FromBoolean2(value) : guard_exports.IsNumber(value) ? Ok(BigInt(Math.trunc(value))) : guard_exports.IsNull(value) ? Ok(BigInt(0)) : guard_exports.IsString(value) ? FromString2(value) : guard_exports.IsUndefined(value) ? Ok(BigInt(0)) : Fail();
}

// ../pi/node_modules/typebox/build/value/convert/try/try_boolean.mjs
function FromBigInt2(value) {
  return guard_exports.IsEqual(value, BigInt(0)) ? Ok(false) : guard_exports.IsEqual(value, BigInt(1)) ? Ok(true) : Fail();
}
function FromNumber2(value) {
  return guard_exports.IsEqual(value, 0) ? Ok(false) : guard_exports.IsEqual(value, 1) ? Ok(true) : Fail();
}
function FromString3(value) {
  return guard_exports.IsEqual(value.toLowerCase(), "false") ? Ok(false) : guard_exports.IsEqual(value.toLowerCase(), "true") ? Ok(true) : guard_exports.IsEqual(value, "0") ? Ok(false) : guard_exports.IsEqual(value, "1") ? Ok(true) : Fail();
}
function TryBoolean(value) {
  return guard_exports.IsBigInt(value) ? FromBigInt2(value) : guard_exports.IsBoolean(value) ? Ok(value) : guard_exports.IsNumber(value) ? FromNumber2(value) : guard_exports.IsNull(value) ? Ok(false) : guard_exports.IsString(value) ? FromString3(value) : guard_exports.IsUndefined(value) ? Ok(false) : Fail();
}

// ../pi/node_modules/typebox/build/value/convert/try/try_null.mjs
function FromBigInt3(value) {
  return guard_exports.IsEqual(value, BigInt(0)) ? Ok(null) : Fail();
}
function FromBoolean3(value) {
  return guard_exports.IsEqual(value, false) ? Ok(null) : Fail();
}
function FromNumber3(value) {
  return guard_exports.IsEqual(value, 0) ? Ok(null) : Fail();
}
function FromString4(value) {
  const lowercase = value.toLowerCase();
  const predicate = guard_exports.IsEqual(lowercase, "undefined") || guard_exports.IsEqual(lowercase, "null") || guard_exports.IsEqual(value, "") || guard_exports.IsEqual(value, "0");
  return predicate ? Ok(null) : Fail();
}
function TryNull(value) {
  return guard_exports.IsBigInt(value) ? FromBigInt3(value) : guard_exports.IsBoolean(value) ? FromBoolean3(value) : guard_exports.IsNumber(value) ? FromNumber3(value) : guard_exports.IsNull(value) ? Ok(null) : guard_exports.IsString(value) ? FromString4(value) : guard_exports.IsUndefined(value) ? Ok(null) : Fail();
}

// ../pi/node_modules/typebox/build/value/convert/try/try_number.mjs
var maxBigInt = BigInt(Number.MAX_SAFE_INTEGER);
var minBigInt = BigInt(Number.MIN_SAFE_INTEGER);
function FromBigInt4(value) {
  return value <= maxBigInt && value >= minBigInt ? Ok(Number(value)) : Fail();
}
function FromBoolean4(value) {
  return Ok(value ? 1 : 0);
}
function FromString5(value) {
  const coerced = +value;
  if (guard_exports.IsNumber(coerced))
    return Ok(coerced);
  const lowercase = value.toLowerCase();
  if (guard_exports.IsEqual(lowercase, "false"))
    return Ok(0);
  if (guard_exports.IsEqual(lowercase, "true"))
    return Ok(1);
  const result = TryBigInt(value);
  if (IsOk(result))
    return result.value <= maxBigInt && result.value >= minBigInt ? Ok(Number(result.value)) : Fail();
  return Fail();
}
function TryNumber(value) {
  return guard_exports.IsBigInt(value) ? FromBigInt4(value) : guard_exports.IsBoolean(value) ? FromBoolean4(value) : guard_exports.IsNumber(value) ? Ok(value) : guard_exports.IsNull(value) ? Ok(0) : guard_exports.IsString(value) ? FromString5(value) : guard_exports.IsUndefined(value) ? Ok(0) : Fail();
}

// ../pi/node_modules/typebox/build/value/convert/try/try_string.mjs
function TryString(value) {
  return guard_exports.IsBigInt(value) ? Ok(value.toString()) : guard_exports.IsBoolean(value) ? Ok(value.toString()) : guard_exports.IsNumber(value) ? Ok(value.toString()) : guard_exports.IsNull(value) ? Ok("null") : guard_exports.IsString(value) ? Ok(value) : guard_exports.IsUndefined(value) ? Ok("") : Fail();
}

// ../pi/node_modules/typebox/build/value/convert/try/try_undefined.mjs
function FromBigInt5(value) {
  return guard_exports.IsEqual(value, BigInt(0)) ? Ok(void 0) : Fail();
}
function FromBoolean5(value) {
  return guard_exports.IsEqual(value, false) ? Ok(void 0) : Fail();
}
function FromNumber4(value) {
  return guard_exports.IsEqual(value, 0) ? Ok(void 0) : Fail();
}
function FromString6(value) {
  const lowercase = value.toLowerCase();
  const predicate = guard_exports.IsEqual(lowercase, "undefined") || guard_exports.IsEqual(lowercase, "null") || guard_exports.IsEqual(value, "") || guard_exports.IsEqual(value, "0");
  return predicate ? Ok(void 0) : Fail();
}
function TryUndefined(value) {
  return guard_exports.IsBigInt(value) ? FromBigInt5(value) : guard_exports.IsBoolean(value) ? FromBoolean5(value) : guard_exports.IsNumber(value) ? FromNumber4(value) : guard_exports.IsNull(value) ? Ok(void 0) : guard_exports.IsString(value) ? FromString6(value) : guard_exports.IsUndefined(value) ? Ok(value) : Fail();
}

// ../pi/node_modules/typebox/build/value/convert/from_array.mjs
function FromArray8(context, type, value) {
  const result = try_exports.TryArray(value);
  return result.value.map((value2) => FromType21(context, type.items, value2));
}

// ../pi/node_modules/typebox/build/value/convert/from_bigint.mjs
function FromBigInt6(_context, _type, value) {
  const result = try_exports.TryBigInt(value);
  return try_exports.IsOk(result) ? result.value : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_boolean.mjs
function FromBoolean6(_context, _type, value) {
  const result = try_exports.TryBoolean(value);
  return try_exports.IsOk(result) ? result.value : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_cyclic.mjs
function FromCyclic7(context, type, value) {
  return FromType21({ ...context, ...type.$defs }, Ref2(type.$ref), value);
}

// ../pi/node_modules/typebox/build/value/convert/from_enum.mjs
function FromEnum3(context, type, value) {
  return FromType21(context, Evaluate(type), value);
}

// ../pi/node_modules/typebox/build/value/convert/from_integer.mjs
function FromInteger(_context, _type, value) {
  const result = try_exports.TryNumber(value);
  return try_exports.IsOk(result) ? Math.trunc(result.value) : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_intersect.mjs
function FromIntersect7(context, type, value) {
  const instantiated = Instantiate(context, type);
  const evaluated = Evaluate(instantiated);
  return FromType21(context, evaluated, value);
}

// ../pi/node_modules/typebox/build/value/convert/from_literal.mjs
function FromLiteralBigInt(_context, type, value) {
  const result = try_exports.TryBigInt(value);
  return try_exports.IsOk(result) && guard_exports.IsEqual(type.const, result.value) ? result.value : value;
}
function FromLiteralBoolean(_context, type, value) {
  const result = try_exports.TryBoolean(value);
  return try_exports.IsOk(result) && guard_exports.IsEqual(type.const, result.value) ? result.value : value;
}
function FromLiteralNumber(_context, type, value) {
  const result = try_exports.TryNumber(value);
  return try_exports.IsOk(result) && guard_exports.IsEqual(type.const, result.value) ? result.value : value;
}
function FromLiteralString(_context, type, value) {
  const result = try_exports.TryString(value);
  return try_exports.IsOk(result) && guard_exports.IsEqual(type.const, result.value) ? result.value : value;
}
function FromLiteral6(context, type, value) {
  if (guard_exports.IsEqual(type.const, value))
    return value;
  return IsLiteralBigInt(type) ? FromLiteralBigInt(context, type, value) : IsLiteralBoolean(type) ? FromLiteralBoolean(context, type, value) : IsLiteralNumber(type) ? FromLiteralNumber(context, type, value) : IsLiteralString(type) ? FromLiteralString(context, type, value) : Unreachable();
}

// ../pi/node_modules/typebox/build/value/convert/from_null.mjs
function FromNull2(_context, _type, value) {
  const result = try_exports.TryNull(value);
  return try_exports.IsOk(result) ? result.value : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_number.mjs
function FromNumber5(_context, _type, value) {
  const result = try_exports.TryNumber(value);
  return try_exports.IsOk(result) ? result.value : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_additional.mjs
function FromAdditionalProperties(context, entries, additionalProperties, value) {
  const keys = guard_exports.Keys(value);
  for (const [regexp, _] of entries) {
    for (const key of keys) {
      if (!regexp.test(key)) {
        value[key] = FromType21(context, additionalProperties, value[key]);
      }
    }
  }
  return value;
}

// ../pi/node_modules/typebox/build/value/shared/optional_undefined.mjs
function IsOptionalUndefined(property, key, value) {
  return IsOptional(property) && guard_exports.IsUndefined(value[key]);
}

// ../pi/node_modules/typebox/build/value/convert/from_object.mjs
function FromProperties5(context, type, value) {
  const entries = guard_exports.EntriesRegExp(type.properties);
  const keys = guard_exports.Keys(value);
  for (const [regexp, property] of entries) {
    for (const key of keys) {
      if (!regexp.test(key) || IsOptionalUndefined(property, key, value))
        continue;
      value[key] = FromType21(context, property, value[key]);
    }
  }
  return guard_exports.HasPropertyKey(type, "additionalProperties") && guard_exports.IsObject(type.additionalProperties) ? FromAdditionalProperties(context, entries, type.additionalProperties, value) : value;
}
function FromObject12(context, type, value) {
  return guard_exports.IsObjectNotArray(value) ? FromProperties5(context, type, value) : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_record.mjs
function FromPatternProperties(context, type, value) {
  const entries = guard_exports.EntriesRegExp(type.patternProperties);
  const keys = guard_exports.Keys(value);
  for (const [regexp, schema] of entries) {
    for (const key of keys) {
      if (regexp.test(key)) {
        value[key] = FromType21(context, schema, value[key]);
      }
    }
  }
  return guard_exports.HasPropertyKey(type, "additionalProperties") && guard_exports.IsObject(type.additionalProperties) ? FromAdditionalProperties(context, entries, type.additionalProperties, value) : value;
}
function FromRecord4(context, type, value) {
  return guard_exports.IsObjectNotArray(value) ? FromPatternProperties(context, type, value) : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_ref.mjs
function FromRef6(context, type, value) {
  return guard_exports.HasPropertyKey(context, type.$ref) ? FromType21(context, context[type.$ref], value) : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_string.mjs
function FromString7(_context, _type, value) {
  const result = try_exports.TryString(value);
  return try_exports.IsOk(result) ? result.value : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_template_literal.mjs
function FromTemplateLiteral4(context, type, value) {
  return FromType21(context, Evaluate(type), value);
}

// ../pi/node_modules/typebox/build/value/convert/from_tuple.mjs
function FromTuple6(context, type, value) {
  if (!guard_exports.IsArray(value))
    return value;
  for (let index = 0; index < Math.min(type.items.length, value.length); index++) {
    value[index] = FromType21(context, type.items[index], value[index]);
  }
  return value;
}

// ../pi/node_modules/typebox/build/value/convert/from_undefined.mjs
function FromUndefined2(_context, _type, value) {
  const result = try_exports.TryUndefined(value);
  return try_exports.IsOk(result) ? result.value : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_union.mjs
function FromUnion10(context, type, value) {
  const matched = type.anyOf.some((type2) => Check2(context, type2, value));
  if (matched)
    return value;
  const candidates = type.anyOf.map((type2) => FromType21(context, type2, Clone2(value)));
  const selected = candidates.find((value2) => Check2(context, type, value2));
  return guard_exports.IsUndefined(selected) ? value : selected;
}

// ../pi/node_modules/typebox/build/value/convert/from_void.mjs
function FromVoid(_context, _type, value) {
  const result = try_exports.TryUndefined(value);
  return try_exports.IsOk(result) ? void 0 : value;
}

// ../pi/node_modules/typebox/build/value/convert/from_type.mjs
function FromType21(context, type, value) {
  return IsArray2(type) ? FromArray8(context, type, value) : IsBigInt2(type) ? FromBigInt6(context, type, value) : IsBoolean3(type) ? FromBoolean6(context, type, value) : IsCyclic(type) ? FromCyclic7(context, type, value) : IsEnum2(type) ? FromEnum3(context, type, value) : IsInteger2(type) ? FromInteger(context, type, value) : IsIntersect(type) ? FromIntersect7(context, type, value) : IsLiteral(type) ? FromLiteral6(context, type, value) : IsNull2(type) ? FromNull2(context, type, value) : IsNumber3(type) ? FromNumber5(context, type, value) : IsObject2(type) ? FromObject12(context, type, value) : IsRecord(type) ? FromRecord4(context, type, value) : IsRef2(type) ? FromRef6(context, type, value) : IsString3(type) ? FromString7(context, type, value) : IsTemplateLiteral(type) ? FromTemplateLiteral4(context, type, value) : IsTuple(type) ? FromTuple6(context, type, value) : IsUndefined2(type) ? FromUndefined2(context, type, value) : IsUnion(type) ? FromUnion10(context, type, value) : IsVoid(type) ? FromVoid(context, type, value) : value;
}

// ../pi/node_modules/typebox/build/value/convert/convert.mjs
function Convert(...args2) {
  const [context, type, value] = arguments_exports.Match(args2, {
    3: (context2, type2, value2) => [context2, type2, value2],
    2: (type2, value2) => [{}, type2, value2]
  });
  return FromType21(context, type, value);
}

// ../pi/node_modules/typebox/build/value/default/from_array.mjs
function FromArray9(context, type, value) {
  if (!guard_exports.IsArray(value))
    return value;
  for (let i2 = 0; i2 < value.length; i2++) {
    value[i2] = FromType22(context, type.items, value[i2]);
  }
  return value;
}

// ../pi/node_modules/typebox/build/value/default/from_cyclic.mjs
function FromCyclic8(context, type, value) {
  return FromType22({ ...context, ...type.$defs }, Ref2(type.$ref), value);
}

// ../pi/node_modules/typebox/build/value/default/from_default.mjs
function FromDefault(type, value) {
  if (!guard_exports.IsUndefined(value))
    return value;
  return guard_exports.IsFunction(type.default) ? type.default() : Clone2(type.default);
}

// ../pi/node_modules/typebox/build/value/default/from_intersect.mjs
function FromIntersect8(context, type, value) {
  const instantiated = Instantiate(context, type);
  const evaluated = Evaluate(instantiated);
  return FromType22(context, evaluated, value);
}

// ../pi/node_modules/typebox/build/value/default/from_object.mjs
function FromObject13(context, type, value) {
  if (!guard_exports.IsObject(value))
    return value;
  const knownPropertyKeys = guard_exports.Keys(type.properties);
  for (const key of knownPropertyKeys) {
    const propertyValue = FromType22(context, type.properties[key], value[key]);
    const isUnassignableUndefined = guard_exports.IsUndefined(propertyValue) && (IsOptional(type.properties[key]) || !guard_exports.HasPropertyKey(type.properties[key], "default"));
    if (isUnassignableUndefined)
      continue;
    value[key] = propertyValue;
  }
  if (!IsAdditionalProperties(type) || guard_exports.IsBoolean(type.additionalProperties))
    return value;
  for (const key of guard_exports.Keys(value)) {
    if (knownPropertyKeys.includes(key))
      continue;
    value[key] = FromType22(context, type.additionalProperties, value[key]);
  }
  return value;
}

// ../pi/node_modules/typebox/build/value/default/from_record.mjs
function FromRecord5(context, type, value) {
  if (!guard_exports.IsObject(value))
    return value;
  const [recordKey, recordValue] = [new RegExp(RecordPattern(type)), RecordValue(type)];
  for (const key of guard_exports.Keys(value)) {
    if (!(recordKey.test(key) && IsDefault(recordValue)))
      continue;
    value[key] = FromType22(context, recordValue, value[key]);
  }
  if (!IsAdditionalProperties(type))
    return value;
  for (const key of guard_exports.Keys(value)) {
    if (recordKey.test(key))
      continue;
    value[key] = FromType22(context, type.additionalProperties, value[key]);
  }
  return value;
}

// ../pi/node_modules/typebox/build/value/default/from_ref.mjs
function FromRef7(context, type, value) {
  return guard_exports.HasPropertyKey(context, type.$ref) ? FromType22(context, context[type.$ref], value) : value;
}

// ../pi/node_modules/typebox/build/value/default/from_tuple.mjs
function FromTuple7(context, schema, value) {
  if (!guard_exports.IsArray(value))
    return value;
  const [items, max] = [schema.items, Math.max(schema.items.length, value.length)];
  for (let i2 = 0; i2 < max; i2++) {
    if (i2 < items.length)
      value[i2] = FromType22(context, items[i2], value[i2]);
  }
  return value;
}

// ../pi/node_modules/typebox/build/value/default/from_union.mjs
function FromUnion11(context, schema, value) {
  for (const inner2 of schema.anyOf) {
    const result = FromType22(context, inner2, Clone2(value));
    if (Check2(context, inner2, result)) {
      return result;
    }
  }
  return value;
}

// ../pi/node_modules/typebox/build/value/default/from_type.mjs
function FromType22(context, type, value) {
  const defaulted = IsDefault(type) ? FromDefault(type, value) : value;
  return IsArray2(type) ? FromArray9(context, type, defaulted) : IsCyclic(type) ? FromCyclic8(context, type, defaulted) : IsIntersect(type) ? FromIntersect8(context, type, defaulted) : IsObject2(type) ? FromObject13(context, type, defaulted) : IsRecord(type) ? FromRecord5(context, type, defaulted) : IsRef2(type) ? FromRef7(context, type, defaulted) : IsTuple(type) ? FromTuple7(context, type, defaulted) : IsUnion(type) ? FromUnion11(context, type, defaulted) : defaulted;
}

// ../pi/node_modules/typebox/build/value/default/default.mjs
function Default(...args2) {
  const [context, type, value] = arguments_exports.Match(args2, {
    3: (context2, type2, value2) => [context2, type2, value2],
    2: (type2, value2) => [{}, type2, value2]
  });
  return FromType22(context, type, value);
}

// ../pi/node_modules/typebox/build/value/pipeline/pipeline.mjs
function Pipeline(pipeline) {
  return (...args2) => {
    const [context, type, value] = arguments_exports.Match(args2, {
      3: (context2, type2, value2) => [context2, type2, value2],
      2: (type2, value2) => [{}, type2, value2]
    });
    return pipeline.reduce((result, func2) => func2(context, type, result), value);
  };
}

// ../pi/node_modules/typebox/build/value/codec/callback.mjs
function Decode3(_context, type, value) {
  return type["~codec"].decode(value);
}
function Encode3(_context, type, value) {
  return type["~codec"].encode(value);
}
function Callback(direction, context, type, value) {
  if (!IsCodec(type))
    return value;
  return guard_exports.IsEqual(direction, "Decode") ? Decode3(context, type, value) : Encode3(context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/from_array.mjs
function Decode4(direction, context, type, value) {
  if (!guard_exports.IsArray(value))
    return value;
  for (let i2 = 0; i2 < value.length; i2++) {
    value[i2] = FromType23(direction, context, type.items, value[i2]);
  }
  return Callback(direction, context, type, value);
}
function Encode4(direction, context, type, value) {
  const exterior = Callback(direction, context, type, value);
  if (!guard_exports.IsArray(exterior))
    return exterior;
  for (let i2 = 0; i2 < exterior.length; i2++) {
    exterior[i2] = FromType23(direction, context, type.items, exterior[i2]);
  }
  return exterior;
}
function FromArray10(direction, context, type, value) {
  return guard_exports.IsEqual(direction, "Decode") ? Decode4(direction, context, type, value) : Encode4(direction, context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/from_cyclic.mjs
function FromCyclic9(direction, context, type, value) {
  value = FromType23(direction, { ...context, ...type.$defs }, Ref2(type.$ref), value);
  return Callback(direction, context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/from_intersect.mjs
function MergeInteriors(interiors) {
  return interiors.reduce((results, interior) => ({ ...results, ...interior }), {});
}
function NonMatchingInterior(value, interiors) {
  for (const interior of interiors)
    if (!guard_exports.IsDeepEqual(value, interior))
      return interior;
  return value;
}
function Decode5(direction, context, type, value) {
  if (guard_exports.IsEqual(type.allOf.length, 0))
    return Callback(direction, context, type, value);
  const interiors = type.allOf.map((schema) => FromType23(direction, context, schema, Clean(schema, Clone2(value))));
  const structural = interiors.every((result) => guard_exports.IsObject(result));
  const exterior = structural ? MergeInteriors(interiors) : NonMatchingInterior(value, interiors);
  return Callback(direction, context, type, exterior);
}
function Encode5(direction, context, type, value) {
  if (guard_exports.IsEqual(type.allOf.length, 0))
    return Callback(direction, context, type, value);
  const exterior = Callback(direction, context, type, value);
  const interiors = type.allOf.map((schema) => FromType23(direction, context, schema, Clean(schema, Clone2(exterior))));
  const structural = interiors.every((result) => guard_exports.IsObject(result));
  if (structural)
    return MergeInteriors(interiors);
  return NonMatchingInterior(exterior, interiors);
}
function FromIntersect9(direction, context, type, value) {
  return guard_exports.IsEqual(direction, "Decode") ? Decode5(direction, context, type, value) : Encode5(direction, context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/from_object.mjs
function Decode6(direction, context, type, value) {
  if (!guard_exports.IsObjectNotArray(value))
    return value;
  for (const key of guard_exports.Keys(type.properties)) {
    if (!guard_exports.HasPropertyKey(value, key) || IsOptionalUndefined(type.properties[key], key, value))
      continue;
    value[key] = FromType23(direction, context, type.properties[key], value[key]);
  }
  return Callback(direction, context, type, value);
}
function Encode6(direction, context, type, value) {
  const exterior = Callback(direction, context, type, value);
  if (!guard_exports.IsObjectNotArray(exterior))
    return exterior;
  for (const key of guard_exports.Keys(type.properties)) {
    if (!guard_exports.HasPropertyKey(exterior, key) || IsOptionalUndefined(type.properties[key], key, exterior))
      continue;
    exterior[key] = FromType23(direction, context, type.properties[key], exterior[key]);
  }
  return exterior;
}
function FromObject14(direction, context, type, value) {
  return guard_exports.IsEqual(direction, "Decode") ? Decode6(direction, context, type, value) : Encode6(direction, context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/from_record.mjs
function Decode7(direction, context, type, value) {
  if (!guard_exports.IsObjectNotArray(value))
    return value;
  const regexp = new RegExp(RecordPattern(type));
  for (const key of guard_exports.Keys(value)) {
    if (!regexp.test(key))
      continue;
    value[key] = FromType23(direction, context, RecordValue(type), value[key]);
  }
  return Callback(direction, context, type, value);
}
function Encode7(direction, context, type, value) {
  const exterior = Callback(direction, context, type, value);
  if (!guard_exports.IsObjectNotArray(exterior))
    return exterior;
  const regexp = new RegExp(RecordPattern(type));
  for (const key of guard_exports.Keys(exterior)) {
    if (!regexp.test(key))
      continue;
    exterior[key] = FromType23(direction, context, RecordValue(type), exterior[key]);
  }
  return exterior;
}
function FromRecord6(direction, context, type, value) {
  return guard_exports.IsEqual(direction, "Decode") ? Decode7(direction, context, type, value) : Encode7(direction, context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/from_ref.mjs
function ResolveRef2(direction, context, type, value) {
  return guard_exports.HasPropertyKey(context, type.$ref) ? FromType23(direction, context, context[type.$ref], value) : value;
}
function FromRef8(direction, context, type, value) {
  return guard_exports.IsEqual(direction, "Decode") ? Callback(direction, context, type, ResolveRef2(direction, context, type, value)) : ResolveRef2(direction, context, type, Callback(direction, context, type, value));
}

// ../pi/node_modules/typebox/build/value/codec/from_tuple.mjs
function Decode8(direction, context, type, value) {
  if (!guard_exports.IsArray(value))
    return value;
  for (let i2 = 0; i2 < Math.min(type.items.length, value.length); i2++) {
    value[i2] = FromType23(direction, context, type.items[i2], value[i2]);
  }
  return Callback(direction, context, type, value);
}
function Encode8(direction, context, type, value) {
  const exterior = Callback(direction, context, type, value);
  if (!guard_exports.IsArray(exterior))
    return value;
  for (let i2 = 0; i2 < Math.min(type.items.length, exterior.length); i2++) {
    exterior[i2] = FromType23(direction, context, type.items[i2], exterior[i2]);
  }
  return exterior;
}
function FromTuple8(direction, context, type, value) {
  return guard_exports.IsEqual(direction, "Decode") ? Decode8(direction, context, type, value) : Encode8(direction, context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/from_union.mjs
function Decode9(direction, context, type, value) {
  for (const schema of type.anyOf) {
    if (!Check2(context, schema, value))
      continue;
    const variant = FromType23(direction, context, schema, value);
    return Callback(direction, context, type, variant);
  }
  return value;
}
function Encode9(direction, context, type, value) {
  const exterior = Callback(direction, context, type, value);
  for (const schema of type.anyOf) {
    const variant = FromType23(direction, context, schema, Clone2(exterior));
    if (!Check2(context, schema, variant))
      continue;
    return variant;
  }
  return exterior;
}
function FromUnion12(direction, context, type, value) {
  return guard_exports.IsEqual(direction, "Decode") ? Decode9(direction, context, type, value) : Encode9(direction, context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/from_type.mjs
function FromType23(direction, context, type, value) {
  return IsArray2(type) ? FromArray10(direction, context, type, value) : IsCyclic(type) ? FromCyclic9(direction, context, type, value) : IsIntersect(type) ? FromIntersect9(direction, context, type, value) : IsObject2(type) ? FromObject14(direction, context, type, value) : IsRecord(type) ? FromRecord6(direction, context, type, value) : IsRef2(type) ? FromRef8(direction, context, type, value) : IsTuple(type) ? FromTuple8(direction, context, type, value) : IsUnion(type) ? FromUnion12(direction, context, type, value) : Callback(direction, context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/decode.mjs
var DecodeError = class extends AssertError {
  constructor(value, errors) {
    super("Decode", value, errors);
  }
};
function Assert2(context, type, value) {
  if (!Check2(context, type, value))
    throw new DecodeError(value, Errors2(context, type, value));
  return value;
}
function DecodeUnsafe(context, type, value) {
  const sorted = settings_exports.Get().unionPrioritySort ? UnionPrioritySort(type) : type;
  return FromType23("Decode", context, sorted, value);
}
var Decoder = Pipeline([
  (_context, _type, value) => Clone2(value),
  (context, type, value) => Default(context, type, value),
  (context, type, value) => Convert(context, type, value),
  (context, type, value) => Clean(context, type, value),
  (context, type, value) => Assert2(context, type, value),
  (context, type, value) => DecodeUnsafe(context, type, value)
]);
function Decode10(...args2) {
  const [context, type, value] = arguments_exports.Match(args2, {
    3: (context2, type2, value2) => [context2, type2, value2],
    2: (type2, value2) => [{}, type2, value2]
  });
  return Decoder(context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/encode.mjs
var EncodeError = class extends AssertError {
  constructor(value, errors) {
    super("Encode", value, errors);
  }
};
function Assert3(context, type, value) {
  if (!Check2(context, type, value))
    throw new EncodeError(value, Errors2(context, type, value));
  return value;
}
function EncodeUnsafe(context, type, value) {
  const sorted = settings_exports.Get().unionPrioritySort ? UnionPrioritySort(type) : type;
  return FromType23("Encode", context, sorted, value);
}
var Encoder = Pipeline([
  (_context, _type, value) => Clone2(value),
  (context, type, value) => EncodeUnsafe(context, type, value),
  (context, type, value) => Default(context, type, value),
  (context, type, value) => Convert(context, type, value),
  (context, type, value) => Clean(context, type, value),
  (context, type, value) => Assert3(context, type, value)
]);
function Encode10(...args2) {
  const [context, type, value] = arguments_exports.Match(args2, {
    3: (context2, type2, value2) => [context2, type2, value2],
    2: (type2, value2) => [{}, type2, value2]
  });
  return Encoder(context, type, value);
}

// ../pi/node_modules/typebox/build/value/codec/has.mjs
function FromArray11(context, type) {
  return IsCodec(type) || FromType24(context, type.items);
}
function FromCyclic10(context, type) {
  return IsCodec(type) || FromRef9({ ...context, ...type.$defs }, Ref2(type.$ref));
}
function FromIntersect10(context, type) {
  return IsCodec(type) || type.allOf.some((type2) => FromType24(context, type2));
}
function FromObject15(context, type) {
  return IsCodec(type) || guard_exports.Keys(type.properties).some((key) => {
    return FromType24(context, type.properties[key]);
  });
}
function FromRecord7(context, type) {
  return IsCodec(type) || FromType24(context, RecordValue(type));
}
function FromRef9(context, type) {
  if (visited.has(type.$ref))
    return false;
  visited.add(type.$ref);
  return IsCodec(type) || guard_exports.HasPropertyKey(context, type.$ref) && FromType24(context, context[type.$ref]);
}
function FromTuple9(context, type) {
  return IsCodec(type) || type.items.some((type2) => FromType24(context, type2));
}
function FromUnion13(context, type) {
  return IsCodec(type) || type.anyOf.some((type2) => FromType24(context, type2));
}
function FromType24(context, type) {
  return IsArray2(type) ? FromArray11(context, type) : IsCyclic(type) ? FromCyclic10(context, type) : IsIntersect(type) ? FromIntersect10(context, type) : IsObject2(type) ? FromObject15(context, type) : IsRecord(type) ? FromRecord7(context, type) : IsRef2(type) ? FromRef9(context, type) : IsTuple(type) ? FromTuple9(context, type) : IsUnion(type) ? FromUnion13(context, type) : IsCodec(type);
}
var visited = /* @__PURE__ */ new Set();
function HasCodec(...args2) {
  const [context, type] = arguments_exports.Match(args2, {
    2: (context2, type2) => [context2, type2],
    1: (type2) => [{}, type2]
  });
  visited.clear();
  return FromType24(context, type);
}

// ../pi/node_modules/typebox/build/value/create/error.mjs
var CreateError = class extends Error {
  constructor(type, message) {
    super(message);
    this.type = type;
  }
};

// ../pi/node_modules/typebox/build/value/create/from_default.mjs
function FromDefault2(_context, schema) {
  return guard_exports.IsFunction(schema.default) ? schema.default(schema) : guard_exports.IsObject(schema.default) ? Clone2(schema.default) : schema.default;
}

// ../pi/node_modules/typebox/build/value/create/from_array.mjs
function FromArray12(context, type) {
  if (IsUniqueItems(type) && !IsDefault(type))
    throw new CreateError(type, "Arrays with uniqueItems constraints must specify a default annotation");
  const length = IsMinItems(type) ? type.minItems : 0;
  return Array.from({ length }, () => FromType25(context, type.items));
}

// ../pi/node_modules/typebox/build/value/create/from_bigint.mjs
function FromBigInt7(_context, type) {
  return IsExclusiveMinimum(type) ? BigInt(type.exclusiveMinimum) + BigInt(1) : IsMinimum(type) ? BigInt(type.minimum) : BigInt(0);
}

// ../pi/node_modules/typebox/build/value/create/from_boolean.mjs
function FromBoolean7(_context, _type) {
  return false;
}

// ../pi/node_modules/typebox/build/value/create/from_constructor.mjs
function FromConstructor2(context, type) {
  const instanceType = FromType25(context, type.instanceType);
  return class {
    constructor() {
      Object.assign(this, instanceType);
    }
  };
}

// ../pi/node_modules/typebox/build/value/create/from_cyclic.mjs
function FromCyclic11(context, type) {
  return FromType25({ ...context, ...type.$defs }, Ref2(type.$ref));
}

// ../pi/node_modules/typebox/build/value/create/from_enum.mjs
function FromEnum4(context, type) {
  return FromType25(context, Evaluate(type));
}

// ../pi/node_modules/typebox/build/value/create/from_function.mjs
function FromFunction2(context, type) {
  const returnType = FromType25(context, type.returnType);
  return () => returnType;
}

// ../pi/node_modules/typebox/build/value/create/from_integer.mjs
function FromInteger2(_context, type) {
  return IsExclusiveMinimum(type) && guard_exports.IsNumber(type.exclusiveMinimum) ? type.exclusiveMinimum + 1 : IsMinimum(type) ? type.minimum : 0;
}

// ../pi/node_modules/typebox/build/value/create/from_intersect.mjs
function FromIntersect11(context, type) {
  const instantiated = Instantiate(context, type);
  const evaluated = Evaluate(instantiated);
  return FromType25(context, evaluated);
}

// ../pi/node_modules/typebox/build/value/create/from_literal.mjs
function FromLiteral7(_context, type) {
  return type.const;
}

// ../pi/node_modules/typebox/build/value/create/from_never.mjs
function FromNever(_context, type) {
  throw new CreateError(type, "Cannot create TNever types");
}

// ../pi/node_modules/typebox/build/value/create/from_null.mjs
function FromNull3(_context, _type) {
  return null;
}

// ../pi/node_modules/typebox/build/value/create/from_number.mjs
function FromNumber6(_context, type) {
  return IsExclusiveMinimum(type) && guard_exports.IsNumber(type.exclusiveMinimum) ? type.exclusiveMinimum + 1 : IsMinimum(type) ? type.minimum : 0;
}

// ../pi/node_modules/typebox/build/value/create/from_object.mjs
function FromObject16(context, type) {
  const required = guard_exports.IsUndefined(type.required) ? [] : type.required;
  return required.reduce((result, key) => {
    return { ...result, [key]: FromType25(context, type.properties[key]) };
  }, {});
}

// ../pi/node_modules/typebox/build/value/create/from_record.mjs
function FromRecord8(_context, type) {
  if (IsMinProperties(type) && !IsDefault(type))
    throw new CreateError(type, "Record with the minProperties constraint must have a default annotation");
  return {};
}

// ../pi/node_modules/typebox/build/value/create/from_ref.mjs
function FromRef10(context, type) {
  return guard_exports.HasPropertyKey(context, type.$ref) ? FromType25(context, context[type.$ref]) : (() => {
    throw new CreateError(type, "Unable to deref Ref");
  })();
}

// ../pi/node_modules/typebox/build/value/create/from_string.mjs
function FromString8(_context, type) {
  const needsDefault = (IsPattern(type) || IsFormat(type)) && !IsDefault(type);
  if (needsDefault)
    throw Error("Strings with format or pattern constraints must specify default");
  const minLength = IsMinLength3(type) ? type.minLength : 0;
  return "".padEnd(minLength);
}

// ../pi/node_modules/typebox/build/value/create/from_symbol.mjs
function FromSymbol2(_context, _type) {
  return /* @__PURE__ */ Symbol();
}

// ../pi/node_modules/typebox/build/value/create/from_template_literal.mjs
function FromTemplateLiteral5(context, type) {
  const decoded = TemplateLiteralDecode(type.pattern);
  if (IsString3(decoded))
    throw new CreateError(type, "Unable to create TemplateLiteral due to infinite type expansion");
  return FromType25(context, decoded);
}

// ../pi/node_modules/typebox/build/value/create/from_tuple.mjs
function FromTuple10(context, type) {
  return Array.from({ length: type.minItems }, (_, i2) => FromType25(context, type.items[i2]));
}

// ../pi/node_modules/typebox/build/value/create/from_undefined.mjs
function FromUndefined3(_context, _type) {
  return void 0;
}

// ../pi/node_modules/typebox/build/value/create/from_union.mjs
function FromUnion14(context, type) {
  if (guard_exports.IsEqual(type.anyOf.length, 0)) {
    throw Error("Unable to create Union with no variants");
  }
  return FromType25(context, type.anyOf[0]);
}

// ../pi/node_modules/typebox/build/value/create/from_void.mjs
function FromVoid2(_context, _type) {
  return void 0;
}

// ../pi/node_modules/typebox/build/value/create/from_type.mjs
function FromType25(context, type) {
  return (
    // -----------------------------------------------------
    // Default
    // -----------------------------------------------------
    IsDefault(type) ? FromDefault2(context, type) : (
      // -----------------------------------------------------
      // Types
      // -----------------------------------------------------
      IsArray2(type) ? FromArray12(context, type) : IsBigInt2(type) ? FromBigInt7(context, type) : IsBoolean3(type) ? FromBoolean7(context, type) : IsConstructor2(type) ? FromConstructor2(context, type) : IsCyclic(type) ? FromCyclic11(context, type) : IsEnum2(type) ? FromEnum4(context, type) : IsFunction2(type) ? FromFunction2(context, type) : IsInteger2(type) ? FromInteger2(context, type) : IsIntersect(type) ? FromIntersect11(context, type) : IsLiteral(type) ? FromLiteral7(context, type) : IsNever(type) ? FromNever(context, type) : IsNull2(type) ? FromNull3(context, type) : IsNumber3(type) ? FromNumber6(context, type) : IsObject2(type) ? FromObject16(context, type) : IsRecord(type) ? FromRecord8(context, type) : IsRef2(type) ? FromRef10(context, type) : IsString3(type) ? FromString8(context, type) : IsSymbol2(type) ? FromSymbol2(context, type) : IsTemplateLiteral(type) ? FromTemplateLiteral5(context, type) : IsTuple(type) ? FromTuple10(context, type) : IsUndefined2(type) ? FromUndefined3(context, type) : IsUnion(type) ? FromUnion14(context, type) : IsVoid(type) ? FromVoid2(context, type) : void 0
    )
  );
}

// ../pi/node_modules/typebox/build/value/create/create.mjs
function Create2(...args2) {
  const [context, type] = arguments_exports.Match(args2, {
    2: (context2, type2) => [context2, type2],
    1: (type2) => [{}, type2]
  });
  return FromType25(context, type);
}

// ../pi/node_modules/typebox/build/value/equal/equal.mjs
function Equal(left, right) {
  return guard_exports.IsDeepEqual(left, right);
}

// ../pi/node_modules/typebox/build/value/hash/hash.mjs
function Hash2(value) {
  return hash_exports.Hash(value);
}

// ../pi/node_modules/typebox/build/value/parse/parse.mjs
var ParseError = class extends AssertError {
  constructor(value, errors) {
    super("Parse", value, errors);
  }
};
function Assert4(context, type, value) {
  if (!Check2(context, type, value))
    throw new ParseError(value, Errors2(context, type, value));
  return value;
}
var Parser = Pipeline([
  (_context, _type, value) => Clone2(value),
  (context, type, value) => Default(context, type, value),
  (context, type, value) => Convert(context, type, value),
  (context, type, value) => Clean(context, type, value),
  (context, type, value) => Assert4(context, type, value)
]);
function Parse(...args2) {
  const [context, type, value] = arguments_exports.Match(args2, {
    3: (context2, type2, value2) => [context2, type2, value2],
    2: (type2, value2) => [{}, type2, value2]
  });
  const checked = Check2(context, type, value);
  if (checked)
    return value;
  if (settings_exports.Get().correctiveParse)
    return Parser(context, type, value);
  throw new ParseError(value, Errors2(context, type, value));
}

// ../pi/node_modules/typebox/build/value/delta/diff.mjs
function CreateUpdate(path2, value) {
  return { type: "update", path: path2, value };
}
function CreateInsert(path2, value) {
  return { type: "insert", path: path2, value };
}
function CreateDelete(path2) {
  return { type: "delete", path: path2 };
}
function AssertCanDiffObject(value) {
  if (guard_exports.IsObject(value) && guard_exports.IsEqual(guard_exports.Symbols(value).length, 0))
    return;
  throw new Error("Cannot create diffs for objects with symbols keys");
}
function* FromObject17(path2, left, right) {
  if (!guard_exports.IsObject(right) || guard_exports.IsArray(right))
    return yield CreateUpdate(path2, right);
  AssertCanDiffObject(left);
  AssertCanDiffObject(right);
  const leftKeys = guard_exports.Keys(left);
  const rightKeys = guard_exports.Keys(right);
  for (const key of rightKeys) {
    if (guard_exports.HasPropertyKey(left, key))
      continue;
    if (guard_exports.IsUnsafePropertyKey(key))
      continue;
    yield CreateInsert(`${path2}/${key}`, right[key]);
  }
  for (const key of leftKeys) {
    if (!guard_exports.HasPropertyKey(right, key))
      continue;
    if (guard_exports.IsUnsafePropertyKey(key))
      continue;
    if (Equal(left, right))
      continue;
    yield* FromValue4(`${path2}/${key}`, left[key], right[key]);
  }
  for (const key of leftKeys) {
    if (guard_exports.HasPropertyKey(right, key))
      continue;
    if (guard_exports.IsUnsafePropertyKey(key))
      continue;
    yield CreateDelete(`${path2}/${key}`);
  }
}
function* FromArray13(path2, left, right) {
  if (!guard_exports.IsArray(right))
    return yield CreateUpdate(path2, right);
  for (let i2 = 0; i2 < Math.min(left.length, right.length); i2++) {
    yield* FromValue4(`${path2}/${i2}`, left[i2], right[i2]);
  }
  for (let i2 = 0; i2 < right.length; i2++) {
    if (i2 < left.length)
      continue;
    yield CreateInsert(`${path2}/${i2}`, right[i2]);
  }
  for (let i2 = left.length - 1; i2 >= 0; i2--) {
    if (i2 < right.length)
      continue;
    yield CreateDelete(`${path2}/${i2}`);
  }
}
function* FromTypedArray2(path2, left, right) {
  const typeLeft = globalThis.Object.getPrototypeOf(left).constructor.name;
  const typeRight = globalThis.Object.getPrototypeOf(right).constructor.name;
  const predicate = globals_exports.IsTypeArray(right) && guard_exports.IsEqual(left.length, right.length) && guard_exports.IsEqual(typeLeft, typeRight);
  if (predicate) {
    for (let index = 0; index < Math.min(left.length, right.length); index++) {
      yield* FromValue4(`${path2}/${index}`, left[index], right[index]);
    }
  } else {
    return yield CreateUpdate(path2, right);
  }
}
function* FromUnknown(path2, left, right) {
  if (left === right)
    return;
  yield CreateUpdate(path2, right);
}
function* FromValue4(path2, left, right) {
  return globals_exports.IsTypeArray(left) ? yield* FromTypedArray2(path2, left, right) : guard_exports.IsArray(left) ? yield* FromArray13(path2, left, right) : guard_exports.IsObject(left) ? yield* FromObject17(path2, left, right) : yield* FromUnknown(path2, left, right);
}
function Diff(current, next) {
  return [...FromValue4("", current, next)];
}

// ../pi/node_modules/typebox/build/value/delta/edit.mjs
var Insert2 = _Object_({
  type: Literal("insert"),
  path: String2(),
  value: Unknown()
});
var Update2 = Object({
  type: Literal("update"),
  path: String2(),
  value: Unknown()
});
var Delete2 = _Object_({
  type: Literal("delete"),
  path: String2()
});
var Edit = Union([Insert2, Update2, Delete2]);

// ../pi/node_modules/typebox/build/value/delta/patch.mjs
function IsRoot(edits) {
  return edits.length > 0 && edits[0].path === "" && edits[0].type === "update";
}
function IsEmpty(edits) {
  return edits.length === 0;
}
function Patch(current, edits) {
  if (IsRoot(edits))
    return Clone2(edits[0].value);
  if (IsEmpty(edits))
    return Clone2(current);
  const clone = Clone2(current);
  for (const edit of edits) {
    switch (edit.type) {
      case "insert": {
        pointer_exports.Set(clone, edit.path, edit.value);
        break;
      }
      case "update": {
        pointer_exports.Set(clone, edit.path, edit.value);
        break;
      }
      case "delete": {
        pointer_exports.Delete(clone, edit.path);
        break;
      }
    }
  }
  return clone;
}

// ../pi/node_modules/typebox/build/value/repair/error.mjs
var RepairError = class extends Error {
  constructor(context, type, value, message) {
    super(message);
    this.context = context;
    this.type = type;
    this.value = value;
  }
};

// ../pi/node_modules/typebox/build/value/repair/from_array.mjs
function MakeUnique(values) {
  const [hashes, result] = [/* @__PURE__ */ new Set(), []];
  for (const value of values) {
    const hash = Hash2(value);
    if (hashes.has(hash))
      continue;
    hashes.add(hash);
    result.push(value);
  }
  return result;
}
function FromArray14(context, type, value) {
  if (Check2(context, type, value))
    return value;
  const created = guard_exports.IsArray(value) ? value : Create2(context, type);
  const minimum = IsMinItems(type) && created.length < type.minItems ? [...created, ...Array.from({ length: type.minItems - created.length }, () => Create2(context, type))] : created;
  const maximum = IsMaxItems(type) && minimum.length > type.maxItems ? minimum.slice(0, type.maxItems) : minimum;
  const repaired = maximum.map((value2) => FromType26(context, type.items, value2));
  if (!IsUniqueItems(type) || IsUniqueItems(type) && !guard_exports.IsEqual(type.uniqueItems, true))
    return repaired;
  const unique = MakeUnique(repaired);
  if (!Check2(context, type, unique))
    throw new RepairError(context, type, value, "Failed to repair Array due to uniqueItems constraint");
  return unique;
}

// ../pi/node_modules/typebox/build/value/repair/from_enum.mjs
function FromEnum5(context, type, value) {
  return FromType26(context, Evaluate(type), value);
}

// ../pi/node_modules/typebox/build/value/repair/from_intersect.mjs
function FromIntersect12(context, type, value) {
  const instantiated = Instantiate(context, type);
  const evaluated = Evaluate(instantiated);
  return FromType26(context, evaluated, value);
}

// ../pi/node_modules/typebox/build/value/repair/from_object.mjs
function FromObject18(context, type, value) {
  if (Check2(context, type, value))
    return value;
  if (!guard_exports.IsObjectNotArray(value))
    return Create2(context, type);
  const required = new Set(guard_exports.IsUndefined(type.required) ? [] : type.required);
  const result = {};
  for (const [key, schema] of guard_exports.Entries(type.properties)) {
    if (!required.has(key) && guard_exports.IsUndefined(value[key]))
      continue;
    result[key] = key in value ? FromType26(context, schema, value[key]) : Create2(context, schema);
  }
  const evaluatedKeys = guard_exports.Keys(type.properties);
  if (IsAdditionalProperties(type) && guard_exports.IsObject(type.additionalProperties)) {
    for (const key of guard_exports.Keys(value)) {
      if (evaluatedKeys.includes(key))
        continue;
      result[key] = FromType26(context, type.additionalProperties, value[key]);
    }
  }
  return result;
}

// ../pi/node_modules/typebox/build/value/repair/from_record.mjs
function FromRecord9(context, type, value) {
  if (Check2(context, type, value))
    return value;
  if (guard_exports.IsNull(value) || !guard_exports.IsObject(value) || guard_exports.IsArray(value))
    return Create2(context, type);
  const recordKey = new RegExp(RecordPattern(type));
  const recordValue = RecordValue(type);
  const evaluatedKeys = /* @__PURE__ */ new Set();
  const result = {};
  for (const [key, value_] of guard_exports.Entries(value)) {
    if (!recordKey.test(key))
      continue;
    result[key] = FromType26(context, recordValue, value_);
    evaluatedKeys.add(key);
  }
  if (IsAdditionalProperties(type)) {
    for (const key of guard_exports.Keys(value)) {
      if (evaluatedKeys.has(key))
        continue;
      result[key] = FromType26(context, type.additionalProperties, value[key]);
    }
  }
  return result;
}

// ../pi/node_modules/typebox/build/value/repair/from_ref.mjs
function FromRef11(context, type, value) {
  return guard_exports.HasPropertyKey(context, type.$ref) ? FromType26(context, context[type.$ref], value) : (() => {
    throw new RepairError(context, type, value, "Unable to de-reference target type");
  })();
}

// ../pi/node_modules/typebox/build/value/repair/from_template_literal.mjs
function FromTemplateLiteral6(context, type, value) {
  const decoded = TemplateLiteralDecode(type.pattern);
  return FromType26(context, decoded, value);
}

// ../pi/node_modules/typebox/build/value/repair/from_tuple.mjs
function FromTuple11(context, schema, value) {
  if (Check2(context, schema, value))
    return value;
  if (!guard_exports.IsArray(value))
    return Create2(context, schema);
  return schema.items.map((schema2, index) => FromType26(context, schema2, value[index]));
}

// ../pi/node_modules/typebox/build/value/shared/union_score_select.mjs
function Deref(context, type, value) {
  return IsRef2(type) ? guard_exports.HasPropertyKey(context, type.$ref) ? Deref(context, context[type.$ref], value) : (() => {
    throw new Error("Unable to Deref target");
  })() : type;
}
function ScoreVariant(context, type, value) {
  if (!(IsObject2(type) && guard_exports.IsObject(value)))
    return 0;
  const keys = guard_exports.Keys(value);
  const entries = guard_exports.Entries(type.properties);
  return entries.reduce((result, [key, schema]) => {
    const literal2 = IsLiteral(schema) && guard_exports.IsEqual(schema.const, value[key]) ? 100 : 0;
    const checks = Check2(context, schema, value[key]) ? 10 : 0;
    const exists = keys.includes(key) ? 1 : 0;
    return result + (literal2 + checks + exists);
  }, 0);
}
function UnionScoreSelect(context, type, value) {
  const schemas = type.anyOf.map((schema) => Deref(context, schema, value));
  let [select, best] = [schemas[0], 0];
  for (const schema of schemas) {
    const score = ScoreVariant(context, schema, value);
    if (score > best) {
      select = schema;
      best = score;
    }
  }
  return select;
}

// ../pi/node_modules/typebox/build/value/repair/from_union.mjs
function RepairUnion(context, type, value) {
  const union2 = Union(Flatten(type.anyOf));
  const schema = UnionScoreSelect(context, union2, value);
  return FromType26(context, schema, value);
}
function FromUnion15(context, type, value) {
  if (Check2(context, type, value))
    return Clone2(value);
  if (IsDefault(type))
    return Create2(context, type);
  return RepairUnion(context, type, value);
}

// ../pi/node_modules/typebox/build/value/repair/from_unknown.mjs
function FromUnknown2(context, type, value) {
  if (Check2(context, type, value))
    return value;
  const converted = Convert(context, type, value);
  if (Check2(context, type, converted))
    return converted;
  return Create2(context, type);
}

// ../pi/node_modules/typebox/build/value/repair/from_type.mjs
function AssertRepairableValue(context, type, value) {
  const unsupported = globals_exports.IsDate(value) || globals_exports.IsMap(value) || globals_exports.IsSet(value) || globals_exports.IsTypeArray(value) || guard_exports.IsConstructor(value) || guard_exports.IsFunction(value);
  if (unsupported) {
    throw new RepairError(context, type, value, "Value is not repairable");
  }
}
function AssertRepairableType(context, type, value) {
  const unsupported = IsConstructor2(type) || IsFunction2(type) || IsNever(type);
  if (unsupported) {
    throw new RepairError(context, type, value, "Type is not repairable");
  }
}
function CreateWhenUndefined(context, type, value) {
  return guard_exports.IsUndefined(value) && !IsUndefined2(type) ? Create2(context, type) : value;
}
function FinalizeRepair(context, type, repaired) {
  return IsRefine2(type) ? Check2(context, type, repaired) ? repaired : Create2(context, type) : repaired;
}
function FromType26(context, type, value) {
  AssertRepairableValue(context, type, value);
  AssertRepairableType(context, type, value);
  const candidate = CreateWhenUndefined(context, type, value);
  const repaired = IsArray2(type) ? FromArray14(context, type, candidate) : IsEnum2(type) ? FromEnum5(context, type, candidate) : IsIntersect(type) ? FromIntersect12(context, type, candidate) : IsObject2(type) ? FromObject18(context, type, candidate) : IsRecord(type) ? FromRecord9(context, type, candidate) : IsRef2(type) ? FromRef11(context, type, candidate) : IsTemplateLiteral(type) ? FromTemplateLiteral6(context, type, candidate) : IsTuple(type) ? FromTuple11(context, type, candidate) : IsUnion(type) ? FromUnion15(context, type, candidate) : FromUnknown2(context, type, candidate);
  return FinalizeRepair(context, type, repaired);
}

// ../pi/node_modules/typebox/build/value/repair/repair.mjs
function Repair(...args2) {
  const [context, type, value] = arguments_exports.Match(args2, {
    3: (context2, type2, value2) => [context2, type2, value2],
    2: (type2, value2) => [{}, type2, value2]
  });
  const repaired = FromType26(context, type, value);
  Assert(context, type, repaired);
  return repaired;
}

// ../pi/node_modules/typebox/build/value/value.mjs
var value_exports = {};
__export(value_exports, {
  Assert: () => Assert,
  Check: () => Check2,
  Clean: () => Clean,
  Clone: () => Clone2,
  Convert: () => Convert,
  Create: () => Create2,
  Decode: () => Decode10,
  Default: () => Default,
  Diff: () => Diff,
  Encode: () => Encode10,
  Equal: () => Equal,
  Errors: () => Errors2,
  HasCodec: () => HasCodec,
  Hash: () => Hash2,
  Parse: () => Parse,
  Patch: () => Patch,
  Pointer: () => pointer_exports,
  Repair: () => Repair
});

// ../pi/node_modules/typebox/build/value/index.mjs
var value_default = value_exports;

// ../pi/node_modules/typebox/build/typebox.mjs
var typebox_exports = {};
__export(typebox_exports, {
  Any: () => Any,
  Array: () => _Array_,
  BigInt: () => BigInt2,
  Boolean: () => Boolean2,
  Call: () => Call,
  Capitalize: () => Capitalize,
  Codec: () => Codec,
  Conditional: () => Conditional,
  Constructor: () => Constructor,
  ConstructorParameters: () => ConstructorParameters,
  Cyclic: () => Cyclic,
  Decode: () => Decode2,
  DecodeBuilder: () => DecodeBuilder,
  Dependent: () => Dependent,
  Encode: () => Encode2,
  EncodeBuilder: () => EncodeBuilder,
  Enum: () => Enum,
  Evaluate: () => Evaluate,
  Exclude: () => Exclude,
  Extends: () => Extends,
  ExtendsResult: () => result_exports,
  Extract: () => Extract,
  Function: () => _Function_,
  Generic: () => Generic,
  Identifier: () => Identifier,
  Immutable: () => Immutable,
  Index: () => Index,
  Infer: () => Infer,
  InstanceType: () => InstanceType,
  Instantiate: () => Instantiate,
  Integer: () => Integer,
  Interface: () => Interface,
  Intersect: () => Intersect,
  IsAny: () => IsAny,
  IsArray: () => IsArray2,
  IsBigInt: () => IsBigInt2,
  IsBoolean: () => IsBoolean3,
  IsCall: () => IsCall,
  IsCodec: () => IsCodec,
  IsConstructor: () => IsConstructor2,
  IsCyclic: () => IsCyclic,
  IsDependent: () => IsDependent,
  IsEnum: () => IsEnum2,
  IsEnumValue: () => IsEnumValue,
  IsFunction: () => IsFunction2,
  IsGeneric: () => IsGeneric,
  IsIdentifier: () => IsIdentifier,
  IsImmutable: () => IsImmutable,
  IsInfer: () => IsInfer,
  IsInteger: () => IsInteger2,
  IsIntersect: () => IsIntersect,
  IsKind: () => IsKind,
  IsLiteral: () => IsLiteral,
  IsNever: () => IsNever,
  IsNull: () => IsNull2,
  IsNumber: () => IsNumber3,
  IsObject: () => IsObject2,
  IsOptional: () => IsOptional,
  IsParameter: () => IsParameter,
  IsReadonly: () => IsReadonly,
  IsRecord: () => IsRecord,
  IsRef: () => IsRef2,
  IsRefine: () => IsRefine2,
  IsRest: () => IsRest,
  IsSchema: () => IsSchema2,
  IsString: () => IsString3,
  IsSymbol: () => IsSymbol2,
  IsTemplateLiteral: () => IsTemplateLiteral,
  IsThis: () => IsThis,
  IsTuple: () => IsTuple,
  IsUndefined: () => IsUndefined2,
  IsUnion: () => IsUnion,
  IsUnknown: () => IsUnknown,
  IsUnsafe: () => IsUnsafe,
  IsVoid: () => IsVoid,
  KeyOf: () => KeyOf2,
  Literal: () => Literal,
  Lowercase: () => Lowercase,
  Mapped: () => Mapped,
  Module: () => Module3,
  Never: () => Never,
  NonNullable: () => NonNullable,
  Null: () => Null,
  Number: () => Number2,
  Object: () => _Object_,
  Omit: () => Omit,
  Optional: () => Optional,
  Parameter: () => Parameter,
  Parameters: () => Parameters,
  Partial: () => Partial,
  Pick: () => Pick,
  Readonly: () => Readonly,
  ReadonlyObject: () => ReadonlyObject,
  ReadonlyType: () => ReadonlyType,
  Record: () => Record,
  RecordKey: () => RecordKey,
  RecordPattern: () => RecordPattern,
  RecordValue: () => RecordValue,
  Ref: () => Ref2,
  Refine: () => Refine,
  Required: () => Required,
  Rest: () => Rest,
  ReturnType: () => ReturnType,
  Script: () => Script2,
  String: () => String2,
  Symbol: () => Symbol2,
  TemplateLiteral: () => TemplateLiteral2,
  This: () => This,
  Tuple: () => Tuple,
  Uncapitalize: () => Uncapitalize,
  Undefined: () => Undefined,
  Union: () => Union,
  Unknown: () => Unknown,
  Unsafe: () => Unsafe,
  Uppercase: () => Uppercase,
  Void: () => Void,
  With: () => With2
});

// ../pi/node_modules/typebox/build/index.mjs
var build_default = typebox_exports;

// ../pi/call-analysis/commands/schema.ts
var Strings = (description) => build_default.Array(build_default.String(), { description });
var PatternList = (description) => build_default.Array(build_default.String(), { minItems: 1, description });
var Identifier2 = build_default.String({ pattern: "^-{0,2}[^\\s=-][^\\s=]*$" });
var Identifiers = (description) => build_default.Array(Identifier2, { minItems: 1, description });
var OptionValues = build_default.Object(
  {
    options: Identifiers("Identifiers, one group."),
    values: build_default.Array(build_default.String(), { minItems: 1, description: "Globs that each value must match." })
  },
  {
    additionalProperties: false,
    description: "Some listed option occurs, and every occurrence of a listed option has a value that matches a glob. The options are one group: `-X GET --method POST` fails `{ options: [X, method], values: [GET] }`."
  }
);
var OptionsAfter = build_default.Object(
  {
    positionals: build_default.Array(build_default.String(), { minItems: 1, description: "Globs." }),
    options: Identifiers("Identifiers.")
  },
  {
    additionalProperties: false,
    description: "A listed option occurs after a positional that matches a glob, as mlr's `-f` loads code after `put` and names fields after `sort`."
  }
);
var Patterns = build_default.Cyclic(
  {
    Pattern: build_default.Object(
      {
        options: build_default.Optional(Identifiers("Identifiers. A listed option occurs anywhere in the command.")),
        leading_options: build_default.Optional(
          Identifiers(
            "Identifiers. A listed option occurs before the first positional, where its meaning is position-specific: git's leading `-c x=y` runs code, a later `-c` does not."
          )
        ),
        positionals: build_default.Optional(PatternList("Globs, one per positional, matched in order from the first positional. Later positionals are free.")),
        any_positionals: build_default.Optional(PatternList("Globs. A positional at any place matches one of them.")),
        bundle: build_default.Optional(
          build_default.Array(build_default.String({ minLength: 1, maxLength: 1 }), {
            minItems: 1,
            description: "Letters. The first word has no dash and holds a listed letter: an old-style option bundle (`tar tf`, `ps aux`, `ar rcs`)."
          })
        ),
        options_after: build_default.Optional(OptionsAfter),
        unless: build_default.Optional(build_default.Array(build_default.Ref("Pattern"), { description: "The pattern holds only when none of these holds." })),
        option_values: build_default.Optional(OptionValues)
      },
      { additionalProperties: false, description: "Present fields must all hold. Identifiers in one list are alternatives." }
    )
  },
  "Pattern"
);
var ArityToken = build_default.String({ pattern: "^(-[^-\\s]|--[^=\\s]+|-[^-=\\s][^=\\s]+)$" });
var ArityScope = build_default.Object(
  {
    takers: build_default.Optional(build_default.Array(ArityToken, { description: "Options that take the next word as their value." })),
    booleans: build_default.Optional(build_default.Array(ArityToken, { description: "Options that take no value." })),
    takers_if: build_default.Optional(
      build_default.Record(ArityToken, build_default.Array(build_default.String(), { minItems: 1 }), {
        additionalProperties: false,
        description: "Options that take the next word as their value only when it matches a glob, and none otherwise; in a cluster the rest is the value. BSD sed's `-i ''` and `-i .bak` take a suffix, GNU sed's `-i s/a/b/` takes none."
      })
    )
  },
  { additionalProperties: false }
);
var Arity = build_default.Record(build_default.String(), ArityScope, {
  description: 'Arity hints per scope: `""` before the first positional, a literal first positional (`config`) after it, `"*"` every scope. A hint outside `""` also says that the command reads the token as an option after a positional. A token hinted as two different kinds is read as unhinted.'
});
var PositionalSelector = build_default.String({
  pattern: "^(--|-?[1-9][0-9]*|[1-9][0-9]*\\.\\.|\\.\\.-[1-9][0-9]*)$",
  description: "Positionals counted from 1 after the literal positionals of `when`: `N` the Nth, `N..` the Nth and later, `-N` the Nth from the end, `..-N` all up to the Nth from the end, `--` all after a `--` that ends the options."
});
var EFFECT_KINDS = ["read", "write", "net", "run", "sys"];
var WRITE_MODES = ["truncate", "append", "modify", "delete", "format"];
var NET_MODES = ["get", "send"];
var EffectItem = build_default.Object(
  {
    when: build_default.Optional(build_default.Ref("Pattern")),
    kind: build_default.Enum([...EFFECT_KINDS]),
    mode: build_default.Optional(build_default.Enum([...WRITE_MODES, ...NET_MODES], { description: "Needed by write (a write mode) and net (`get` or `send`); no other kind takes one." })),
    targets: build_default.Optional(
      build_default.Object(
        {
          options: build_default.Optional(Identifiers("Identifiers whose values are targets.")),
          positionals: build_default.Optional(PositionalSelector)
        },
        { additionalProperties: false, minProperties: 1, description: "At least one of the fields. Only read, write and net effects take targets." }
      )
    ),
    not_files: build_default.Optional(Strings("Target globs that name no target (`-`, `/dev/null`).")),
    opaque: build_default.Optional(Strings("Target globs that hide the real target (`#1`, `%output{f}`): the effect has no target. Checked before `not_files`.")),
    inPlace: build_default.Optional(
      build_default.Literal(true, { description: "A write of an in-place editor (`sed -i`), which the steer check sends to the edit tool. Only a write takes it." })
    ),
    fromInput: build_default.Optional(
      build_default.Literal(true, {
        description: "A write of the command's input (`tee`): the text comes from the agent, as with a redirect, so the steer check sends it to the edit tool. Only a write takes it."
      })
    )
  },
  { additionalProperties: false, description: "What a call does." }
);
var RunsItem = build_default.Object(
  {
    path: build_default.String({ minLength: 1, description: "Glob relative to the anchor. Only its last segment may hold `*`." }),
    format: build_default.Optional(build_default.Enum(["toml", "ini", "json"], { description: "Needed by `keys` and `except_keys`." })),
    anchor: build_default.Optional(
      build_default.Enum(["cwd", "operand"], {
        description: "`operand`: the one argument that is a directory; with none, several, or a dynamic word, the item matches. Default `cwd`."
      })
    ),
    up: build_default.Optional(build_default.Boolean({ description: "Also every parent of the anchor." })),
    keys: build_default.Optional(Strings("Dotted key paths, `*` matching one segment.")),
    except_keys: build_default.Optional(Strings("Dotted key paths, `*` matching one segment."))
  },
  {
    additionalProperties: false,
    description: "A config file that may make the command load code. It matches when it exists and holds a key under one of `keys`, or one under none of `except_keys`. With neither, existing is enough. A file the format cannot read matches."
  }
);
var Command = build_default.Object(
  {
    arity: build_default.Optional(Arity),
    calls: build_default.Optional(build_default.Array(build_default.Ref("Pattern"), { description: "The calls that the data describe. Absent: every call; empty: none." })),
    effects: build_default.Optional(build_default.Array(EffectItem)),
    runs: build_default.Optional(build_default.Array(RunsItem, { description: "A match gives the call a possible run effect." }))
  },
  { additionalProperties: false }
);
var CommandsFile = build_default.Cyclic(
  {
    Pattern: Patterns.$defs.Pattern,
    Command,
    Commands: build_default.Record(build_default.String(), build_default.Union([build_default.Ref("Command"), build_default.Null()]))
  },
  "Commands"
);

// ../pi/call-analysis/commands/load.ts
var OLD_KEYS = ["read_only", "safe_write", "ask", "deny"];
function parseLayer(value, source) {
  const old = Object.entries(value !== null && typeof value === "object" ? value : {}).flatMap(
    ([name2, entry]) => OLD_KEYS.filter((k) => entry !== null && typeof entry === "object" && k in entry).map((k) => `${source}/${name2}/${k}`)
  );
  if (old.length > 0) {
    throw new Error(
      `Invalid command data:
${old.join("\n")}: gate keys are gone; \`calls\` lists the calls that the data describe and \`effects\` what they do (the policy decides)`
    );
  }
  if (!value_default.Check(CommandsFile, value)) {
    const errors2 = value_default.Errors(CommandsFile, value).filter((e) => !/must be null|anyOf/.test(e.message)).slice(0, 10).map((e) => `${source}${e.instancePath}: ${e.message}`);
    throw new Error(`Invalid command data:
${errors2.join("\n")}`);
  }
  const errors = Object.entries(value).flatMap(([name2, entry]) => entry ? entryDefects(name2, entry).map((d) => `${source}/${name2}${d}`) : []);
  if (errors.length) throw new Error(`Invalid command data:
${errors.join("\n")}`);
  return Object.fromEntries(Object.entries(value).map(([name2, entry]) => [name2, entry && normaliseEntry(entry)]));
}
function effectDefects(item, at) {
  const defects = [];
  const writeMode = WRITE_MODES.includes(item.mode ?? "");
  const netMode = NET_MODES.includes(item.mode ?? "");
  if (item.kind === "write" && !writeMode) defects.push(`${at}: a write needs a write mode (truncate, append, modify, delete, format)`);
  if (item.kind === "net" && !netMode) defects.push(`${at}: a net effect needs mode get or send`);
  if (item.kind !== "write" && item.kind !== "net" && item.mode !== void 0) defects.push(`${at}: a ${item.kind} effect takes no mode`);
  if ((item.kind === "run" || item.kind === "sys") && item.targets) defects.push(`${at}: a ${item.kind} effect takes no targets`);
  if (item.inPlace && item.kind !== "write") defects.push(`${at}: only a write takes inPlace`);
  if (item.fromInput && item.kind !== "write") defects.push(`${at}: only a write takes fromInput`);
  return defects;
}
function entryDefects(name2, entry) {
  const defects = [];
  if (name2 === "*" && (entry.arity || entry.effects || entry.runs)) defects.push(": the * entry takes only calls");
  const emptyUnless = (pattern, at) => (pattern.unless ?? []).forEach((u, j) => {
    if (Object.keys(u).length === 0) defects.push(`${at}/unless/${j}: an empty unless pattern cancels its pattern`);
    emptyUnless(u, `${at}/unless/${j}`);
  });
  for (const [i2, p] of (entry.calls ?? []).entries()) emptyUnless(p, `/calls/${i2}`);
  for (const [i2, item] of (entry.effects ?? []).entries()) {
    if (item.when) emptyUnless(item.when, `/effects/${i2}/when`);
    defects.push(...effectDefects(item, `/effects/${i2}`));
  }
  (entry.runs ?? []).forEach((item, i2) => {
    if (item.path.startsWith("/")) defects.push(`/runs/${i2}: the path must be relative`);
    if (item.path.slice(0, Math.max(0, item.path.lastIndexOf("/"))).includes("*")) {
      defects.push(`/runs/${i2}: only the last segment of the path may hold *`);
    }
    if ((item.keys || item.except_keys) && !item.format) defects.push(`/runs/${i2}: keys and except_keys need a format`);
  });
  return defects;
}
var dashless = (ids) => ids.map((id) => id.replace(/^-+/, ""));
function normalisePattern(pattern) {
  const p = { ...pattern };
  if (p.options) p.options = dashless(p.options);
  if (p.leading_options) p.leading_options = dashless(p.leading_options);
  if (p.options_after) p.options_after = { ...p.options_after, options: dashless(p.options_after.options) };
  if (p.option_values) p.option_values = { ...p.option_values, options: dashless(p.option_values.options) };
  if (p.unless) p.unless = p.unless.map(normalisePattern);
  return p;
}
function normaliseEntry(entry) {
  const out2 = { ...entry };
  if (entry.calls) out2.calls = entry.calls.map(normalisePattern);
  if (entry.effects) {
    out2.effects = entry.effects.map((item) => ({
      ...item,
      ...item.when ? { when: normalisePattern(item.when) } : {},
      ...item.targets ? { targets: { ...item.targets, ...item.targets.options ? { options: dashless(item.targets.options) } : {} } } : {}
    }));
  }
  return out2;
}
function commandsFrom(bundled, user = {}, sources = { bundled: "bundled command data", user: "user command data" }) {
  const commands = /* @__PURE__ */ new Map();
  for (const [name2, entry] of Object.entries(parseLayer(bundled, sources.bundled))) {
    if (entry) commands.set(name2, entry);
  }
  for (const [name2, entry] of Object.entries(parseLayer(user, sources.user))) {
    if (!entry) {
      commands.delete(name2);
      continue;
    }
    const base = commands.get(name2) ?? {};
    const merged = { ...base };
    if (entry.calls) merged.calls = entry.calls;
    if (entry.effects) merged.effects = entry.effects;
    if (entry.arity) merged.arity = { ...base.arity, ...entry.arity };
    if (entry.runs) merged.runs = [...base.runs ?? [], ...entry.runs];
    commands.set(name2, merged);
  }
  return commands;
}
function loadCommands(bundled, userPath) {
  let user = {};
  try {
    user = userPath === void 0 ? {} : JSON.parse(readFileSync(userPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") return { commands: commandsFrom(bundled), userErrors: [`${userPath}: ${error.message}`] };
  }
  try {
    return { commands: commandsFrom(bundled, user, { bundled: "bundled command data", user: userPath ?? "user command data" }), userErrors: [] };
  } catch (error) {
    return { commands: commandsFrom(bundled), userErrors: [error.message] };
  }
}

// ../pi/node_modules/web-tree-sitter/web-tree-sitter.js
var __defProp2 = Object.defineProperty;
var __name = (target, value) => __defProp2(target, "name", { value, configurable: true });
var Edit2 = class {
  static {
    __name(this, "Edit");
  }
  /** The start position of the change. */
  startPosition;
  /** The end position of the change before the edit. */
  oldEndPosition;
  /** The end position of the change after the edit. */
  newEndPosition;
  /** The start index of the change. */
  startIndex;
  /** The end index of the change before the edit. */
  oldEndIndex;
  /** The end index of the change after the edit. */
  newEndIndex;
  constructor({
    startIndex,
    oldEndIndex,
    newEndIndex,
    startPosition,
    oldEndPosition,
    newEndPosition
  }) {
    this.startIndex = startIndex >>> 0;
    this.oldEndIndex = oldEndIndex >>> 0;
    this.newEndIndex = newEndIndex >>> 0;
    this.startPosition = startPosition;
    this.oldEndPosition = oldEndPosition;
    this.newEndPosition = newEndPosition;
  }
  /**
   * Edit a point and index to keep it in-sync with source code that has been edited.
   *
   * This function updates a single point's byte offset and row/column position
   * based on an edit operation. This is useful for editing points without
   * requiring a tree or node instance.
   */
  editPoint(point, index) {
    let newIndex = index;
    const newPoint = { ...point };
    if (index >= this.oldEndIndex) {
      newIndex = this.newEndIndex + (index - this.oldEndIndex);
      const originalRow = point.row;
      newPoint.row = this.newEndPosition.row + (point.row - this.oldEndPosition.row);
      newPoint.column = originalRow === this.oldEndPosition.row ? this.newEndPosition.column + (point.column - this.oldEndPosition.column) : point.column;
    } else if (index > this.startIndex) {
      newIndex = this.newEndIndex;
      newPoint.row = this.newEndPosition.row;
      newPoint.column = this.newEndPosition.column;
    }
    return { point: newPoint, index: newIndex };
  }
  /**
   * Edit a range to keep it in-sync with source code that has been edited.
   *
   * This function updates a range's start and end positions based on an edit
   * operation. This is useful for editing ranges without requiring a tree
   * or node instance.
   */
  editRange(range2) {
    const newRange = {
      startIndex: range2.startIndex,
      startPosition: { ...range2.startPosition },
      endIndex: range2.endIndex,
      endPosition: { ...range2.endPosition }
    };
    if (range2.endIndex >= this.oldEndIndex) {
      if (range2.endIndex !== Number.MAX_SAFE_INTEGER) {
        newRange.endIndex = this.newEndIndex + (range2.endIndex - this.oldEndIndex);
        newRange.endPosition = {
          row: this.newEndPosition.row + (range2.endPosition.row - this.oldEndPosition.row),
          column: range2.endPosition.row === this.oldEndPosition.row ? this.newEndPosition.column + (range2.endPosition.column - this.oldEndPosition.column) : range2.endPosition.column
        };
        if (newRange.endIndex < this.newEndIndex) {
          newRange.endIndex = Number.MAX_SAFE_INTEGER;
          newRange.endPosition = { row: Number.MAX_SAFE_INTEGER, column: Number.MAX_SAFE_INTEGER };
        }
      }
    } else if (range2.endIndex > this.startIndex) {
      newRange.endIndex = this.startIndex;
      newRange.endPosition = { ...this.startPosition };
    }
    if (range2.startIndex >= this.oldEndIndex) {
      newRange.startIndex = this.newEndIndex + (range2.startIndex - this.oldEndIndex);
      newRange.startPosition = {
        row: this.newEndPosition.row + (range2.startPosition.row - this.oldEndPosition.row),
        column: range2.startPosition.row === this.oldEndPosition.row ? this.newEndPosition.column + (range2.startPosition.column - this.oldEndPosition.column) : range2.startPosition.column
      };
      if (newRange.startIndex < this.newEndIndex) {
        newRange.startIndex = Number.MAX_SAFE_INTEGER;
        newRange.startPosition = { row: Number.MAX_SAFE_INTEGER, column: Number.MAX_SAFE_INTEGER };
      }
    } else if (range2.startIndex > this.startIndex) {
      newRange.startIndex = this.startIndex;
      newRange.startPosition = { ...this.startPosition };
    }
    return newRange;
  }
};
var SIZE_OF_SHORT = 2;
var SIZE_OF_INT = 4;
var SIZE_OF_CURSOR = 4 * SIZE_OF_INT;
var SIZE_OF_NODE = 5 * SIZE_OF_INT;
var SIZE_OF_POINT = 2 * SIZE_OF_INT;
var SIZE_OF_RANGE = 2 * SIZE_OF_INT + 2 * SIZE_OF_POINT;
var ZERO_POINT = { row: 0, column: 0 };
var INTERNAL = /* @__PURE__ */ Symbol("INTERNAL");
function assertInternal(x) {
  if (x !== INTERNAL) throw new Error("Illegal constructor");
}
__name(assertInternal, "assertInternal");
function isPoint(point) {
  return !!point && typeof point.row === "number" && typeof point.column === "number";
}
__name(isPoint, "isPoint");
function setModule(module2) {
  C = module2;
}
__name(setModule, "setModule");
var C;
function newFinalizer(handler) {
  try {
    return new FinalizationRegistry(handler);
  } catch (e) {
    console.error("Unsupported FinalizationRegistry:", e);
    return;
  }
}
__name(newFinalizer, "newFinalizer");
var finalizer = newFinalizer((address) => {
  C._ts_lookahead_iterator_delete(address);
});
var LookaheadIterator = class {
  static {
    __name(this, "LookaheadIterator");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  language;
  /** @internal */
  positioned = false;
  /** @internal */
  constructor(internal, address, language) {
    assertInternal(internal);
    this[0] = address;
    this.language = language;
    finalizer?.register(this, address, this);
  }
  /**
   * Get the current symbol of the lookahead iterator.
   *
   * Returns `null` if the iterator is not positioned on a symbol:
   *
   * - Before the first iteration step
   * - After the iterator is exhausted
   * - After a {@link reset} or {@link resetState} call
   */
  get currentTypeId() {
    return this.positioned ? C._ts_lookahead_iterator_current_symbol(this[0]) : null;
  }
  /**
   * Get the current symbol name of the lookahead iterator.
   *
   * Returns `null` if the iterator is not positioned on a symbol.
   */
  get currentType() {
    const id = this.currentTypeId;
    if (id === null) return null;
    return this.language.types[id] ?? C.UTF8ToString(C._ts_language_symbol_name(this.language[0], id));
  }
  /** Delete the lookahead iterator, freeing its resources. */
  delete() {
    finalizer?.unregister(this);
    C._ts_lookahead_iterator_delete(this[0]);
    this[0] = 0;
  }
  /**
   * Reset the lookahead iterator.
   *
   * This returns `true` if the language was set successfully and `false`
   * otherwise.
   */
  reset(language, stateId) {
    if (C._ts_lookahead_iterator_reset(this[0], language[0], stateId)) {
      this.language = language;
      this.positioned = false;
      return true;
    }
    return false;
  }
  /**
   * Reset the lookahead iterator to another state.
   *
   * This returns `true` if the iterator was reset to the given state and
   * `false` otherwise.
   */
  resetState(stateId) {
    if (!C._ts_lookahead_iterator_reset_state(this[0], stateId)) return false;
    this.positioned = false;
    return true;
  }
  /**
   * Returns an iterator that iterates over the symbols of the lookahead iterator.
   *
   * The iterator will yield the current symbol name as a string for each step
   * until there are no more symbols to iterate over.
   */
  [Symbol.iterator]() {
    return {
      next: /* @__PURE__ */ __name(() => {
        this.positioned = Boolean(C._ts_lookahead_iterator_next(this[0]));
        const value = this.currentType;
        return value === null ? { done: true, value: "" } : { done: false, value };
      }, "next")
    };
  }
};
function getText(tree, startIndex, endIndex2, startPosition) {
  const length = endIndex2 - startIndex;
  let result = tree.textCallback(startIndex, startPosition);
  if (result) {
    startIndex += result.length;
    while (startIndex < endIndex2) {
      const string = tree.textCallback(startIndex, startPosition);
      if (string && string.length > 0) {
        startIndex += string.length;
        result += string;
      } else {
        break;
      }
    }
    if (startIndex > endIndex2) {
      result = result.slice(0, length);
    }
  }
  return result ?? "";
}
__name(getText, "getText");
var finalizer2 = newFinalizer((address) => {
  C._ts_tree_delete(address);
});
var Tree = class _Tree {
  static {
    __name(this, "Tree");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  textCallback;
  /** The language that was used to parse the syntax tree. */
  language;
  /** @internal */
  constructor(internal, address, language, textCallback) {
    assertInternal(internal);
    this[0] = address;
    this.language = language;
    this.textCallback = textCallback;
    finalizer2?.register(this, address, this);
  }
  /** Create a shallow copy of the syntax tree. This is very fast. */
  copy() {
    const address = C._ts_tree_copy(this[0]);
    return new _Tree(INTERNAL, address, this.language, this.textCallback);
  }
  /** Delete the syntax tree, freeing its resources. */
  delete() {
    finalizer2?.unregister(this);
    C._ts_tree_delete(this[0]);
    this[0] = 0;
  }
  /** Get the root node of the syntax tree. */
  get rootNode() {
    C._ts_tree_root_node_wasm(this[0]);
    return unmarshalNode(this);
  }
  /**
   * Get the root node of the syntax tree, but with its position shifted
   * forward by the given offset.
   */
  rootNodeWithOffset(offsetBytes, offsetExtent) {
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, offsetBytes, "i32");
    marshalPoint(address + SIZE_OF_INT, offsetExtent);
    C._ts_tree_root_node_with_offset_wasm(this[0]);
    return unmarshalNode(this);
  }
  /**
   * Edit the syntax tree to keep it in sync with source code that has been
   * edited.
   *
   * You must describe the edit both in terms of byte offsets and in terms of
   * row/column coordinates.
   */
  edit(edit) {
    marshalEdit(edit);
    C._ts_tree_edit_wasm(this[0]);
  }
  /** Create a new {@link TreeCursor} starting from the root of the tree. */
  walk() {
    return this.rootNode.walk();
  }
  /**
   * Compare this old edited syntax tree to a new syntax tree representing
   * the same document, returning a sequence of ranges whose syntactic
   * structure has changed.
   *
   * For this to work correctly, this syntax tree must have been edited such
   * that its ranges match up to the new tree. Generally, you'll want to
   * call this method right after calling one of the [`Parser::parse`]
   * functions. Call it on the old tree that was passed to parse, and
   * pass the new tree that was returned from `parse`.
   */
  getChangedRanges(other) {
    if (!(other instanceof _Tree)) {
      throw new TypeError("Argument must be a Tree");
    }
    C._ts_tree_get_changed_ranges_wasm(this[0], other[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = unmarshalRange(address);
        address += SIZE_OF_RANGE;
      }
      C._free(buffer);
    }
    return result;
  }
  /** Get the included ranges that were used to parse the syntax tree. */
  getIncludedRanges() {
    C._ts_tree_included_ranges_wasm(this[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = unmarshalRange(address);
        address += SIZE_OF_RANGE;
      }
      C._free(buffer);
    }
    return result;
  }
};
var finalizer3 = newFinalizer((handles) => {
  marshalTreeCursor({ handles });
  C._ts_tree_cursor_delete_wasm(0);
});
var TreeCursor = class _TreeCursor {
  static {
    __name(this, "TreeCursor");
  }
  /** @internal */
  handles = [0, 0, 0, 0];
  // Internal handles for Wasm, shared with the finalizer.
  /** @internal */
  tree;
  /** @internal */
  constructor(internal, tree) {
    assertInternal(internal);
    this.tree = tree;
    unmarshalTreeCursor(this);
    finalizer3?.register(this, this.handles, this);
  }
  /** Creates a deep copy of the tree cursor. This allocates new memory. */
  copy() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_copy_wasm(this.tree[0]);
    return new _TreeCursor(INTERNAL, this.tree);
  }
  /** Delete the tree cursor, freeing its resources. */
  delete() {
    finalizer3?.unregister(this);
    marshalTreeCursor(this);
    C._ts_tree_cursor_delete_wasm(this.tree[0]);
    this.handles.fill(0);
  }
  /** Get the tree cursor's current {@link Node}. */
  get currentNode() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_current_node_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get the numerical field id of this tree cursor's current node.
   *
   * See also {@link TreeCursor#currentFieldName}.
   */
  get currentFieldId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_field_id_wasm(this.tree[0]);
  }
  /** Get the field name of this tree cursor's current node. */
  get currentFieldName() {
    return this.tree.language.fields[this.currentFieldId];
  }
  /**
   * Get the depth of the cursor's current node relative to the original
   * node that the cursor was constructed with.
   */
  get currentDepth() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_depth_wasm(this.tree[0]);
  }
  /**
   * Get the index of the cursor's current node out of all of the
   * descendants of the original node that the cursor was constructed with.
   */
  get currentDescendantIndex() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_descendant_index_wasm(this.tree[0]);
  }
  /** Get the type of the cursor's current node. */
  get nodeType() {
    return this.tree.language.types[this.nodeTypeId] || "ERROR";
  }
  /** Get the type id of the cursor's current node. */
  get nodeTypeId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_type_id_wasm(this.tree[0]);
  }
  /** Get the state id of the cursor's current node. */
  get nodeStateId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_state_id_wasm(this.tree[0]);
  }
  /** Get the id of the cursor's current node. */
  get nodeId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_id_wasm(this.tree[0]);
  }
  /**
   * Check if the cursor's current node is *named*.
   *
   * Named nodes correspond to named rules in the grammar, whereas
   * *anonymous* nodes correspond to string literals in the grammar.
   */
  get nodeIsNamed() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_is_named_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if the cursor's current node is *missing*.
   *
   * Missing nodes are inserted by the parser in order to recover from
   * certain kinds of syntax errors.
   */
  get nodeIsMissing() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_is_missing_wasm(this.tree[0]) === 1;
  }
  /** Get the string content of the cursor's current node. */
  get nodeText() {
    marshalTreeCursor(this);
    const startIndex = C._ts_tree_cursor_start_index_wasm(this.tree[0]);
    const endIndex2 = C._ts_tree_cursor_end_index_wasm(this.tree[0]);
    C._ts_tree_cursor_start_position_wasm(this.tree[0]);
    const startPosition = unmarshalPoint(TRANSFER_BUFFER);
    return getText(this.tree, startIndex, endIndex2, startPosition);
  }
  /** Get the start position of the cursor's current node. */
  get startPosition() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_start_position_wasm(this.tree[0]);
    return unmarshalPoint(TRANSFER_BUFFER);
  }
  /** Get the end position of the cursor's current node. */
  get endPosition() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_end_position_wasm(this.tree[0]);
    return unmarshalPoint(TRANSFER_BUFFER);
  }
  /** Get the start index of the cursor's current node. */
  get startIndex() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_start_index_wasm(this.tree[0]);
  }
  /** Get the end index of the cursor's current node. */
  get endIndex() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_end_index_wasm(this.tree[0]);
  }
  /**
   * Move this cursor to the first child of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there were no children.
   */
  gotoFirstChild() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_first_child_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the last child of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there were no children.
   *
   * Note that this function may be slower than
   * {@link TreeCursor#gotoFirstChild} because it needs to
   * iterate through all the children to compute the child's position.
   */
  gotoLastChild() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_last_child_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the parent of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there was no parent node (the cursor was already on the
   * root node).
   *
   * Note that the node the cursor was constructed with is considered the root
   * of the cursor, and the cursor cannot walk outside this node.
   */
  gotoParent() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_parent_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the next sibling of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there was no next sibling node.
   *
   * Note that the node the cursor was constructed with is considered the root
   * of the cursor, and the cursor cannot walk outside this node.
   */
  gotoNextSibling() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_next_sibling_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the previous sibling of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there was no previous sibling node.
   *
   * Note that this function may be slower than
   * {@link TreeCursor#gotoNextSibling} due to how node
   * positions are stored. In the worst case, this will need to iterate
   * through all the children up to the previous sibling node to recalculate
   * its position. Also note that the node the cursor was constructed with is
   * considered the root of the cursor, and the cursor cannot walk outside this node.
   */
  gotoPreviousSibling() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_previous_sibling_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move the cursor to the node that is the nth descendant of
   * the original node that the cursor was constructed with, where
   * zero represents the original node itself.
   */
  gotoDescendant(goalDescendantIndex) {
    marshalTreeCursor(this);
    C._ts_tree_cursor_goto_descendant_wasm(this.tree[0], goalDescendantIndex);
    unmarshalTreeCursor(this);
  }
  /**
   * Move this cursor to the first child of its current node that contains or
   * starts after the given byte offset.
   *
   * This returns `true` if the cursor successfully moved to a child node, and returns
   * `false` if no such child was found.
   */
  gotoFirstChildForIndex(goalIndex) {
    marshalTreeCursor(this);
    C.setValue(TRANSFER_BUFFER + SIZE_OF_CURSOR, goalIndex, "i32");
    const result = C._ts_tree_cursor_goto_first_child_for_index_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the first child of its current node that contains or
   * starts after the given position.
   *
   * This returns `true` if the cursor successfully moved to a child node, and returns
   * `false` if no such child was found.
   */
  gotoFirstChildForPosition(goalPosition) {
    marshalTreeCursor(this);
    marshalPoint(TRANSFER_BUFFER + SIZE_OF_CURSOR, goalPosition);
    const result = C._ts_tree_cursor_goto_first_child_for_position_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Re-initialize this tree cursor to start at the original node that the
   * cursor was constructed with.
   */
  reset(node) {
    marshalNode(node);
    marshalTreeCursor(this, TRANSFER_BUFFER + SIZE_OF_NODE);
    C._ts_tree_cursor_reset_wasm(node.tree[0]);
    unmarshalTreeCursor(this);
    this.tree = node.tree;
  }
  /**
   * Re-initialize a tree cursor to the same position as another cursor.
   *
   * Unlike {@link TreeCursor#reset}, this will not lose parent
   * information and allows reusing already created cursors.
   */
  resetTo(cursor) {
    marshalTreeCursor(this, TRANSFER_BUFFER);
    marshalTreeCursor(cursor, TRANSFER_BUFFER + SIZE_OF_CURSOR);
    C._ts_tree_cursor_reset_to_wasm(this.tree[0], cursor.tree[0]);
    unmarshalTreeCursor(this);
    this.tree = cursor.tree;
  }
};
var Node = class {
  static {
    __name(this, "Node");
  }
  /** @internal */
  // @ts-expect-error: never read
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  _children;
  /** @internal */
  _namedChildren;
  /** @internal */
  constructor(internal, {
    id,
    tree,
    startIndex,
    startPosition,
    other
  }) {
    assertInternal(internal);
    this[0] = other;
    this.id = id;
    this.tree = tree;
    this.startIndex = startIndex;
    this.startPosition = startPosition;
  }
  /**
   * The numeric id for this node that is unique.
   *
   * Within a given syntax tree, no two nodes have the same id. However:
   *
   * * If a new tree is created based on an older tree, and a node from the old tree is reused in
   *   the process, then that node will have the same id in both trees.
   *
   * * A node not marked as having changes does not guarantee it was reused.
   *
   * * If a node is marked as having changed in the old tree, it will not be reused.
   */
  id;
  /** The byte index where this node starts. */
  startIndex;
  /** The position where this node starts. */
  startPosition;
  /** The tree that this node belongs to. */
  tree;
  /** Get this node's type as a numerical id. */
  get typeId() {
    marshalNode(this);
    return C._ts_node_symbol_wasm(this.tree[0]);
  }
  /**
   * Get the node's type as a numerical id as it appears in the grammar,
   * ignoring aliases.
   */
  get grammarId() {
    marshalNode(this);
    return C._ts_node_grammar_symbol_wasm(this.tree[0]);
  }
  /** Get this node's type as a string. */
  get type() {
    return this.tree.language.types[this.typeId] || "ERROR";
  }
  /**
   * Get this node's symbol name as it appears in the grammar, ignoring
   * aliases as a string.
   */
  get grammarType() {
    return this.tree.language.types[this.grammarId] || "ERROR";
  }
  /**
   * Check if this node is *named*.
   *
   * Named nodes correspond to named rules in the grammar, whereas
   * *anonymous* nodes correspond to string literals in the grammar.
   */
  get isNamed() {
    marshalNode(this);
    return C._ts_node_is_named_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node is *extra*.
   *
   * Extra nodes represent things like comments, which are not required
   * by the grammar, but can appear anywhere.
   */
  get isExtra() {
    marshalNode(this);
    return C._ts_node_is_extra_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node represents a syntax error.
   *
   * Syntax errors represent parts of the code that could not be incorporated
   * into a valid syntax tree.
   */
  get isError() {
    marshalNode(this);
    return C._ts_node_is_error_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node is *missing*.
   *
   * Missing nodes are inserted by the parser in order to recover from
   * certain kinds of syntax errors.
   */
  get isMissing() {
    marshalNode(this);
    return C._ts_node_is_missing_wasm(this.tree[0]) === 1;
  }
  /** Check if this node has been edited. */
  get hasChanges() {
    marshalNode(this);
    return C._ts_node_has_changes_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node represents a syntax error or contains any syntax
   * errors anywhere within it.
   */
  get hasError() {
    marshalNode(this);
    return C._ts_node_has_error_wasm(this.tree[0]) === 1;
  }
  /** Get the byte index where this node ends. */
  get endIndex() {
    marshalNode(this);
    return C._ts_node_end_index_wasm(this.tree[0]);
  }
  /** Get the position where this node ends. */
  get endPosition() {
    marshalNode(this);
    C._ts_node_end_point_wasm(this.tree[0]);
    return unmarshalPoint(TRANSFER_BUFFER);
  }
  /** Get the string content of this node. */
  get text() {
    return getText(this.tree, this.startIndex, this.endIndex, this.startPosition);
  }
  /** Get this node's parse state. */
  get parseState() {
    marshalNode(this);
    return C._ts_node_parse_state_wasm(this.tree[0]);
  }
  /** Get the parse state after this node. */
  get nextParseState() {
    marshalNode(this);
    return C._ts_node_next_parse_state_wasm(this.tree[0]);
  }
  /** Check if this node is equal to another node. */
  equals(other) {
    return this.tree === other.tree && this.id === other.id;
  }
  /**
   * Get the node's child at the given index, where zero represents the first child.
   *
   * This method is fairly fast, but its cost is technically log(n), so if
   * you might be iterating over a long list of children, you should use
   * {@link Node#children} instead.
   */
  child(index) {
    marshalNode(this);
    C._ts_node_child_wasm(this.tree[0], index);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's *named* child at the given index.
   *
   * See also {@link Node#isNamed}.
   * This method is fairly fast, but its cost is technically log(n), so if
   * you might be iterating over a long list of children, you should use
   * {@link Node#namedChildren} instead.
   */
  namedChild(index) {
    marshalNode(this);
    C._ts_node_named_child_wasm(this.tree[0], index);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's child with the given numerical field id.
   *
   * See also {@link Node#childForFieldName}. You can
   * convert a field name to an id using {@link Language#fieldIdForName}.
   */
  childForFieldId(fieldId) {
    marshalNode(this);
    C._ts_node_child_by_field_id_wasm(this.tree[0], fieldId);
    return unmarshalNode(this.tree);
  }
  /**
   * Get the first child with the given field name.
   *
   * If multiple children may have the same field name, access them using
   * {@link Node#childrenForFieldName}.
   */
  childForFieldName(fieldName) {
    const fieldId = this.tree.language.fields.indexOf(fieldName);
    if (fieldId !== -1) return this.childForFieldId(fieldId);
    return null;
  }
  /** Get the field name of this node's child at the given index. */
  fieldNameForChild(index) {
    marshalNode(this);
    const address = C._ts_node_field_name_for_child_wasm(this.tree[0], index);
    if (!address) return null;
    return C.AsciiToString(address);
  }
  /** Get the field name of this node's named child at the given index. */
  fieldNameForNamedChild(index) {
    marshalNode(this);
    const address = C._ts_node_field_name_for_named_child_wasm(this.tree[0], index);
    if (!address) return null;
    return C.AsciiToString(address);
  }
  /**
   * Get an array of this node's children with a given field name.
   *
   * See also {@link Node#children}.
   */
  childrenForFieldName(fieldName) {
    const fieldId = this.tree.language.fields.indexOf(fieldName);
    if (fieldId !== -1 && fieldId !== 0) return this.childrenForFieldId(fieldId);
    return [];
  }
  /**
    * Get an array of this node's children with a given field id.
    *
    * See also {@link Node#childrenForFieldName}.
    */
  childrenForFieldId(fieldId) {
    marshalNode(this);
    C._ts_node_children_by_field_id_wasm(this.tree[0], fieldId);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = unmarshalNode(this.tree, address);
        address += SIZE_OF_NODE;
      }
      C._free(buffer);
    }
    return result;
  }
  /** Get the node's first child that contains or starts after the given byte offset. */
  firstChildForIndex(index) {
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, index, "i32");
    C._ts_node_first_child_for_byte_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the node's first named child that contains or starts after the given byte offset. */
  firstNamedChildForIndex(index) {
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, index, "i32");
    C._ts_node_first_named_child_for_byte_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get this node's number of children. */
  get childCount() {
    marshalNode(this);
    return C._ts_node_child_count_wasm(this.tree[0]);
  }
  /**
   * Get this node's number of *named* children.
   *
   * See also {@link Node#isNamed}.
   */
  get namedChildCount() {
    marshalNode(this);
    return C._ts_node_named_child_count_wasm(this.tree[0]);
  }
  /** Get this node's first child. */
  get firstChild() {
    return this.child(0);
  }
  /**
   * Get this node's first named child.
   *
   * See also {@link Node#isNamed}.
   */
  get firstNamedChild() {
    return this.namedChild(0);
  }
  /** Get this node's last child. */
  get lastChild() {
    return this.child(this.childCount - 1);
  }
  /**
   * Get this node's last named child.
   *
   * See also {@link Node#isNamed}.
   */
  get lastNamedChild() {
    return this.namedChild(this.namedChildCount - 1);
  }
  /**
   * Iterate over this node's children.
   *
   * If you're walking the tree recursively, you may want to use the
   * {@link TreeCursor} APIs directly instead.
   */
  get children() {
    if (!this._children) {
      marshalNode(this);
      C._ts_node_children_wasm(this.tree[0]);
      const count = C.getValue(TRANSFER_BUFFER, "i32");
      const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
      this._children = new Array(count);
      if (count > 0) {
        let address = buffer;
        for (let i2 = 0; i2 < count; i2++) {
          this._children[i2] = unmarshalNode(this.tree, address);
          address += SIZE_OF_NODE;
        }
        C._free(buffer);
      }
    }
    return this._children;
  }
  /**
   * Iterate over this node's named children.
   *
   * See also {@link Node#children}.
   */
  get namedChildren() {
    if (!this._namedChildren) {
      marshalNode(this);
      C._ts_node_named_children_wasm(this.tree[0]);
      const count = C.getValue(TRANSFER_BUFFER, "i32");
      const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
      this._namedChildren = new Array(count);
      if (count > 0) {
        let address = buffer;
        for (let i2 = 0; i2 < count; i2++) {
          this._namedChildren[i2] = unmarshalNode(this.tree, address);
          address += SIZE_OF_NODE;
        }
        C._free(buffer);
      }
    }
    return this._namedChildren;
  }
  /**
   * Get the descendants of this node that are the given type, or in the given types array.
   *
   * The types array should contain node type strings, which can be retrieved from {@link Language#types}.
   *
   * Additionally, a `startPosition` and `endPosition` can be passed in to restrict the search to a byte range.
   */
  descendantsOfType(types, startPosition = ZERO_POINT, endPosition = ZERO_POINT) {
    if (!Array.isArray(types)) types = [types];
    const symbols = [];
    const typesBySymbol = this.tree.language.types;
    for (let i2 = 0, n = typesBySymbol.length; i2 < n; i2++) {
      if (types.includes(typesBySymbol[i2])) {
        symbols.push(i2);
      }
    }
    if (types.includes("ERROR")) {
      symbols.push(65535);
    }
    const symbolsAddress = C._malloc(SIZE_OF_INT * symbols.length);
    for (let i2 = 0, n = symbols.length; i2 < n; i2++) {
      C.setValue(symbolsAddress + i2 * SIZE_OF_INT, symbols[i2], "i32");
    }
    marshalNode(this);
    C._ts_node_descendants_of_type_wasm(
      this.tree[0],
      symbolsAddress,
      symbols.length,
      startPosition.row,
      startPosition.column,
      endPosition.row,
      endPosition.column
    );
    const descendantCount = C.getValue(TRANSFER_BUFFER, "i32");
    const descendantAddress = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(descendantCount);
    if (descendantCount > 0) {
      let address = descendantAddress;
      for (let i2 = 0; i2 < descendantCount; i2++) {
        result[i2] = unmarshalNode(this.tree, address);
        address += SIZE_OF_NODE;
      }
    }
    C._free(descendantAddress);
    C._free(symbolsAddress);
    return result;
  }
  /** Get this node's next sibling. */
  get nextSibling() {
    marshalNode(this);
    C._ts_node_next_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get this node's previous sibling. */
  get previousSibling() {
    marshalNode(this);
    C._ts_node_prev_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's next *named* sibling.
   *
   * See also {@link Node#isNamed}.
   */
  get nextNamedSibling() {
    marshalNode(this);
    C._ts_node_next_named_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's previous *named* sibling.
   *
   * See also {@link Node#isNamed}.
   */
  get previousNamedSibling() {
    marshalNode(this);
    C._ts_node_prev_named_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the node's number of descendants, including one for the node itself. */
  get descendantCount() {
    marshalNode(this);
    return C._ts_node_descendant_count_wasm(this.tree[0]);
  }
  /**
   * Get this node's immediate parent.
   * Prefer {@link Node#childWithDescendant} for iterating over this node's ancestors.
   */
  get parent() {
    marshalNode(this);
    C._ts_node_parent_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get the node that contains `descendant`.
   *
   * Note that this can return `descendant` itself.
   */
  childWithDescendant(descendant) {
    marshalNode(this);
    marshalNode(descendant, 1);
    C._ts_node_child_with_descendant_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest node within this node that spans the given byte range. */
  descendantForIndex(start22, end = start22) {
    if (typeof start22 !== "number" || typeof end !== "number") {
      throw new Error("Arguments must be numbers");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, start22, "i32");
    C.setValue(address + SIZE_OF_INT, end, "i32");
    C._ts_node_descendant_for_index_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest named node within this node that spans the given byte range. */
  namedDescendantForIndex(start22, end = start22) {
    if (typeof start22 !== "number" || typeof end !== "number") {
      throw new Error("Arguments must be numbers");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, start22, "i32");
    C.setValue(address + SIZE_OF_INT, end, "i32");
    C._ts_node_named_descendant_for_index_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest node within this node that spans the given point range. */
  descendantForPosition(start22, end = start22) {
    if (!isPoint(start22) || !isPoint(end)) {
      throw new Error("Arguments must be {row, column} objects");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    marshalPoint(address, start22);
    marshalPoint(address + SIZE_OF_POINT, end);
    C._ts_node_descendant_for_position_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest named node within this node that spans the given point range. */
  namedDescendantForPosition(start22, end = start22) {
    if (!isPoint(start22) || !isPoint(end)) {
      throw new Error("Arguments must be {row, column} objects");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    marshalPoint(address, start22);
    marshalPoint(address + SIZE_OF_POINT, end);
    C._ts_node_named_descendant_for_position_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Create a new {@link TreeCursor} starting from this node.
   *
   * Note that the given node is considered the root of the cursor,
   * and the cursor cannot walk outside this node.
   */
  walk() {
    marshalNode(this);
    C._ts_tree_cursor_new_wasm(this.tree[0]);
    return new TreeCursor(INTERNAL, this.tree);
  }
  /**
   * Edit this node to keep it in-sync with source code that has been edited.
   *
   * This function is only rarely needed. When you edit a syntax tree with
   * the {@link Tree#edit} method, all of the nodes that you retrieve from
   * the tree afterward will already reflect the edit. You only need to
   * use {@link Node#edit} when you have a specific {@link Node} instance that
   * you want to keep and continue to use after an edit.
   */
  edit(edit) {
    const { point, index } = edit.editPoint(this.startPosition, this.startIndex);
    this.startPosition = point;
    this.startIndex = index;
  }
  /** Get the S-expression representation of this node. */
  toString() {
    marshalNode(this);
    const address = C._ts_node_to_string_wasm(this.tree[0]);
    const result = C.AsciiToString(address);
    C._free(address);
    return result;
  }
};
function unmarshalCaptures(query, tree, address, patternIndex, result) {
  for (let i2 = 0, n = result.length; i2 < n; i2++) {
    const captureIndex = C.getValue(address, "i32");
    address += SIZE_OF_INT;
    const node = unmarshalNode(tree, address);
    address += SIZE_OF_NODE;
    result[i2] = { patternIndex, name: query.captureNames[captureIndex], node };
  }
  return address;
}
__name(unmarshalCaptures, "unmarshalCaptures");
function marshalNode(node, index = 0) {
  let address = TRANSFER_BUFFER + index * SIZE_OF_NODE;
  C.setValue(address, node.id, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, node.startIndex, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, node.startPosition.row, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, node.startPosition.column, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, node[0], "i32");
}
__name(marshalNode, "marshalNode");
function unmarshalNode(tree, address = TRANSFER_BUFFER) {
  const id = C.getValue(address, "i32");
  address += SIZE_OF_INT;
  if (id === 0) return null;
  const index = C.getValue(address, "i32");
  address += SIZE_OF_INT;
  const row = C.getValue(address, "i32");
  address += SIZE_OF_INT;
  const column = C.getValue(address, "i32");
  address += SIZE_OF_INT;
  const other = C.getValue(address, "i32");
  const result = new Node(INTERNAL, {
    id,
    tree,
    startIndex: index,
    startPosition: { row, column },
    other
  });
  return result;
}
__name(unmarshalNode, "unmarshalNode");
function marshalTreeCursor({ handles }, address = TRANSFER_BUFFER) {
  C.setValue(address + 0 * SIZE_OF_INT, handles[0], "i32");
  C.setValue(address + 1 * SIZE_OF_INT, handles[1], "i32");
  C.setValue(address + 2 * SIZE_OF_INT, handles[2], "i32");
  C.setValue(address + 3 * SIZE_OF_INT, handles[3], "i32");
}
__name(marshalTreeCursor, "marshalTreeCursor");
function unmarshalTreeCursor({ handles }) {
  handles[0] = C.getValue(TRANSFER_BUFFER + 0 * SIZE_OF_INT, "i32");
  handles[1] = C.getValue(TRANSFER_BUFFER + 1 * SIZE_OF_INT, "i32");
  handles[2] = C.getValue(TRANSFER_BUFFER + 2 * SIZE_OF_INT, "i32");
  handles[3] = C.getValue(TRANSFER_BUFFER + 3 * SIZE_OF_INT, "i32");
}
__name(unmarshalTreeCursor, "unmarshalTreeCursor");
function marshalPoint(address, point) {
  C.setValue(address, point.row, "i32");
  C.setValue(address + SIZE_OF_INT, point.column, "i32");
}
__name(marshalPoint, "marshalPoint");
function unmarshalPoint(address) {
  const result = {
    row: C.getValue(address, "i32") >>> 0,
    column: C.getValue(address + SIZE_OF_INT, "i32") >>> 0
  };
  return result;
}
__name(unmarshalPoint, "unmarshalPoint");
function marshalRange(address, range2) {
  marshalPoint(address, range2.startPosition);
  address += SIZE_OF_POINT;
  marshalPoint(address, range2.endPosition);
  address += SIZE_OF_POINT;
  C.setValue(address, range2.startIndex, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, range2.endIndex, "i32");
  address += SIZE_OF_INT;
}
__name(marshalRange, "marshalRange");
function unmarshalRange(address) {
  const result = {};
  result.startPosition = unmarshalPoint(address);
  address += SIZE_OF_POINT;
  result.endPosition = unmarshalPoint(address);
  address += SIZE_OF_POINT;
  result.startIndex = C.getValue(address, "i32") >>> 0;
  address += SIZE_OF_INT;
  result.endIndex = C.getValue(address, "i32") >>> 0;
  return result;
}
__name(unmarshalRange, "unmarshalRange");
function marshalEdit(edit, address = TRANSFER_BUFFER) {
  marshalPoint(address, edit.startPosition);
  address += SIZE_OF_POINT;
  marshalPoint(address, edit.oldEndPosition);
  address += SIZE_OF_POINT;
  marshalPoint(address, edit.newEndPosition);
  address += SIZE_OF_POINT;
  C.setValue(address, edit.startIndex, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, edit.oldEndIndex, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, edit.newEndIndex, "i32");
  address += SIZE_OF_INT;
}
__name(marshalEdit, "marshalEdit");
function unmarshalLanguageMetadata(address) {
  const major_version = C.getValue(address, "i32");
  const minor_version = C.getValue(address += SIZE_OF_INT, "i32");
  const patch_version = C.getValue(address += SIZE_OF_INT, "i32");
  return { major_version, minor_version, patch_version };
}
__name(unmarshalLanguageMetadata, "unmarshalLanguageMetadata");
var LANGUAGE_FUNCTION_REGEX = /^tree_sitter_\w+$/;
var Language = class _Language {
  static {
    __name(this, "Language");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for Wasm
  /**
   * A list of all node types in the language. The index of each type in this
   * array is its node type id.
   */
  types;
  /**
   * A list of all field names in the language. The index of each field name in
   * this array is its field id.
   */
  fields;
  /** @internal */
  constructor(internal, address) {
    assertInternal(internal);
    this[0] = address;
    this.types = new Array(C._ts_language_symbol_count(this[0]));
    for (let i2 = 0, n = this.types.length; i2 < n; i2++) {
      if (C._ts_language_symbol_type(this[0], i2) < 2) {
        this.types[i2] = C.UTF8ToString(C._ts_language_symbol_name(this[0], i2));
      }
    }
    this.fields = new Array(C._ts_language_field_count(this[0]) + 1);
    for (let i2 = 0, n = this.fields.length; i2 < n; i2++) {
      const fieldName = C._ts_language_field_name_for_id(this[0], i2);
      if (fieldName !== 0) {
        this.fields[i2] = C.UTF8ToString(fieldName);
      } else {
        this.fields[i2] = null;
      }
    }
  }
  /**
   * Gets the name of the language.
   */
  get name() {
    const ptr = C._ts_language_name(this[0]);
    if (ptr === 0) return null;
    return C.UTF8ToString(ptr);
  }
  /**
   * Gets the ABI version of the language.
   */
  get abiVersion() {
    return C._ts_language_abi_version(this[0]);
  }
  /**
  * Get the metadata for this language. This information is generated by the
  * CLI, and relies on the language author providing the correct metadata in
  * the language's `tree-sitter.json` file.
  */
  get metadata() {
    C._ts_language_metadata_wasm(this[0]);
    const length = C.getValue(TRANSFER_BUFFER, "i32");
    if (length === 0) return null;
    return unmarshalLanguageMetadata(TRANSFER_BUFFER + SIZE_OF_INT);
  }
  /**
   * Gets the number of fields in the language.
   */
  get fieldCount() {
    return this.fields.length - 1;
  }
  /**
   * Gets the number of states in the language.
   */
  get stateCount() {
    return C._ts_language_state_count(this[0]);
  }
  /**
   * Get the field id for a field name.
   */
  fieldIdForName(fieldName) {
    const result = this.fields.indexOf(fieldName);
    return result !== -1 ? result : null;
  }
  /**
   * Get the field name for a field id.
   */
  fieldNameForId(fieldId) {
    return this.fields[fieldId] ?? null;
  }
  /**
   * Get the node type id for a node type name.
   */
  idForNodeType(type, named) {
    const typeLength = C.lengthBytesUTF8(type);
    const typeAddress = C._malloc(typeLength + 1);
    C.stringToUTF8(type, typeAddress, typeLength + 1);
    const result = C._ts_language_symbol_for_name(this[0], typeAddress, typeLength, named ? 1 : 0);
    C._free(typeAddress);
    return result || null;
  }
  /**
   * Gets the number of node types in the language.
   */
  get nodeTypeCount() {
    return C._ts_language_symbol_count(this[0]);
  }
  /**
   * Get the node type name for a node type id.
   */
  nodeTypeForId(typeId) {
    const name2 = C._ts_language_symbol_name(this[0], typeId);
    return name2 ? C.UTF8ToString(name2) : null;
  }
  /**
   * Check if a node type is named.
   *
   * @see {@link https://tree-sitter.github.io/tree-sitter/using-parsers/2-basic-parsing.html#named-vs-anonymous-nodes}
   */
  nodeTypeIsNamed(typeId) {
    return C._ts_language_type_is_named_wasm(this[0], typeId) ? true : false;
  }
  /**
   * Check if a node type is visible.
   */
  nodeTypeIsVisible(typeId) {
    return C._ts_language_type_is_visible_wasm(this[0], typeId) ? true : false;
  }
  /**
   * Get the supertypes ids of this language.
   *
   * @see {@link https://tree-sitter.github.io/tree-sitter/using-parsers/6-static-node-types.html?highlight=supertype#supertype-nodes}
   */
  get supertypes() {
    C._ts_language_supertypes_wasm(this[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = C.getValue(address, "i16");
        address += SIZE_OF_SHORT;
      }
    }
    return result;
  }
  /**
   * Get the subtype ids for a given supertype node id.
   */
  subtypes(supertype) {
    C._ts_language_subtypes_wasm(this[0], supertype);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = C.getValue(address, "i16");
        address += SIZE_OF_SHORT;
      }
    }
    return result;
  }
  /**
   * Get the next state id for a given state id and node type id.
   */
  nextState(stateId, typeId) {
    return C._ts_language_next_state(this[0], stateId, typeId);
  }
  /**
   * Create a new lookahead iterator for this language and parse state.
   *
   * This returns `null` if state is invalid for this language.
   *
   * Iterating {@link LookaheadIterator} will yield valid symbols in the given
   * parse state. A newly created iterator is not positioned on a symbol, so
   * {@link LookaheadIterator#currentType} returns `null` until the first
   * iteration step.
   *
   * Lookahead iterators can be useful for generating suggestions and improving
   * syntax error diagnostics. To get symbols valid in an `ERROR` node, use the
   * lookahead iterator on its first leaf node state. For `MISSING` nodes, a
   * lookahead iterator created on the previous non-extra leaf node may be
   * appropriate.
   */
  lookaheadIterator(stateId) {
    const address = C._ts_lookahead_iterator_new(this[0], stateId);
    if (address) return new LookaheadIterator(INTERNAL, address, this);
    return null;
  }
  /**
   * Load a language from a WebAssembly module.
   * The module can be provided as a path to a file, a `URL` to a file, or as a
   * buffer.
   */
  static async load(input) {
    let binary2;
    if (input instanceof Uint8Array) {
      binary2 = input;
    } else if (globalThis.process?.versions.node) {
      const fs2 = await import("fs/promises");
      binary2 = await fs2.readFile(input);
    } else {
      const response = await fetch(input);
      if (!response.ok) {
        const body2 = await response.text();
        throw new Error(`Language.load failed with status ${response.status}.

${body2}`);
      }
      const retryResp = response.clone();
      try {
        binary2 = await WebAssembly.compileStreaming(response);
      } catch (reason) {
        console.error("wasm streaming compile failed:", reason);
        console.error("falling back to ArrayBuffer instantiation");
        binary2 = new Uint8Array(await retryResp.arrayBuffer());
      }
    }
    const mod = await C.loadWebAssemblyModule(binary2, { loadAsync: true });
    return _Language.loadFromWasmExports(mod, { sync: false });
  }
  static loadFromWasmExports(mod, { sync }) {
    const symbolNames = Object.keys(mod);
    const functionName = symbolNames.find((key) => LANGUAGE_FUNCTION_REGEX.test(key) && !key.includes("external_scanner_"));
    if (!functionName) {
      console.log(`Couldn't find language function in Wasm file. Symbols:
${JSON.stringify(symbolNames, null, 2)}`);
      throw new Error(`Language.${sync ? "loadSync" : "load"} failed: no language function found in Wasm file`);
    }
    const languageAddress = mod[functionName]();
    return new _Language(INTERNAL, languageAddress);
  }
  /**
   * Load a language synchronously from a pre-compiled WebAssembly module.
   * Use this when the host environment provides a `WebAssembly.Module` directly.
   */
  static loadSync(wasmModule) {
    const mod = C.loadWebAssemblyModule(wasmModule, { loadAsync: false });
    return _Language.loadFromWasmExports(mod, { sync: true });
  }
};
async function Module22(moduleArg = {}) {
  var moduleRtn;
  var Module = moduleArg;
  var ENVIRONMENT_IS_WEB = typeof window == "object";
  var ENVIRONMENT_IS_WORKER = typeof WorkerGlobalScope != "undefined";
  var ENVIRONMENT_IS_NODE = typeof process == "object" && process.versions?.node && process.type != "renderer";
  if (ENVIRONMENT_IS_NODE) {
    const { createRequire } = await import("module");
    var require = createRequire(import.meta.url);
  }
  Module.currentQueryProgressCallback = null;
  Module.currentProgressCallback = null;
  Module.currentLogCallback = null;
  Module.currentParseCallback = null;
  var arguments_ = [];
  var thisProgram = "./this.program";
  var quit_ = /* @__PURE__ */ __name((status, toThrow) => {
    throw toThrow;
  }, "quit_");
  var _scriptName = import.meta.url;
  var scriptDirectory = "";
  function locateFile(path2) {
    if (Module["locateFile"]) {
      return Module["locateFile"](path2, scriptDirectory);
    }
    return scriptDirectory + path2;
  }
  __name(locateFile, "locateFile");
  var readAsync, readBinary;
  if (ENVIRONMENT_IS_NODE) {
    var fs = require("fs");
    if (_scriptName.startsWith("file:")) {
      scriptDirectory = require("path").dirname(require("url").fileURLToPath(_scriptName)) + "/";
    }
    readBinary = /* @__PURE__ */ __name((filename) => {
      filename = isFileURI(filename) ? new URL(filename) : filename;
      var ret = fs.readFileSync(filename);
      return ret;
    }, "readBinary");
    readAsync = /* @__PURE__ */ __name(async (filename, binary2 = true) => {
      filename = isFileURI(filename) ? new URL(filename) : filename;
      var ret = fs.readFileSync(filename, binary2 ? void 0 : "utf8");
      return ret;
    }, "readAsync");
    if (process.argv.length > 1) {
      thisProgram = process.argv[1].replace(/\\/g, "/");
    }
    arguments_ = process.argv.slice(2);
    quit_ = /* @__PURE__ */ __name((status, toThrow) => {
      process.exitCode = status;
      throw toThrow;
    }, "quit_");
  } else if (ENVIRONMENT_IS_WEB || ENVIRONMENT_IS_WORKER) {
    try {
      scriptDirectory = new URL(".", _scriptName).href;
    } catch {
    }
    {
      if (ENVIRONMENT_IS_WORKER) {
        readBinary = /* @__PURE__ */ __name((url) => {
          var xhr = new XMLHttpRequest();
          xhr.open("GET", url, false);
          xhr.responseType = "arraybuffer";
          xhr.send(null);
          return new Uint8Array(
            /** @type{!ArrayBuffer} */
            xhr.response
          );
        }, "readBinary");
      }
      readAsync = /* @__PURE__ */ __name(async (url) => {
        if (isFileURI(url)) {
          return new Promise((resolve3, reject) => {
            var xhr = new XMLHttpRequest();
            xhr.open("GET", url, true);
            xhr.responseType = "arraybuffer";
            xhr.onload = () => {
              if (xhr.status == 200 || xhr.status == 0 && xhr.response) {
                resolve3(xhr.response);
                return;
              }
              reject(xhr.status);
            };
            xhr.onerror = reject;
            xhr.send(null);
          });
        }
        var response = await fetch(url, {
          credentials: "same-origin"
        });
        if (response.ok) {
          return response.arrayBuffer();
        }
        throw new Error(response.status + " : " + response.url);
      }, "readAsync");
    }
  } else {
  }
  var out = console.log.bind(console);
  var err = console.error.bind(console);
  var dynamicLibraries = [];
  var wasmBinary;
  var ABORT = false;
  var EXITSTATUS;
  var isFileURI = /* @__PURE__ */ __name((filename) => filename.startsWith("file://"), "isFileURI");
  var readyPromiseResolve, readyPromiseReject;
  var wasmMemory;
  var HEAP8, HEAPU8, HEAP16, HEAPU16, HEAP32, HEAPU32, HEAPF32, HEAPF64;
  var HEAP64, HEAPU64;
  var HEAP_DATA_VIEW;
  var runtimeInitialized = false;
  function updateMemoryViews() {
    var b = wasmMemory.buffer;
    Module["HEAP8"] = HEAP8 = new Int8Array(b);
    Module["HEAP16"] = HEAP16 = new Int16Array(b);
    Module["HEAPU8"] = HEAPU8 = new Uint8Array(b);
    Module["HEAPU16"] = HEAPU16 = new Uint16Array(b);
    Module["HEAP32"] = HEAP32 = new Int32Array(b);
    Module["HEAPU32"] = HEAPU32 = new Uint32Array(b);
    Module["HEAPF32"] = HEAPF32 = new Float32Array(b);
    Module["HEAPF64"] = HEAPF64 = new Float64Array(b);
    Module["HEAP64"] = HEAP64 = new BigInt64Array(b);
    Module["HEAPU64"] = HEAPU64 = new BigUint64Array(b);
    Module["HEAP_DATA_VIEW"] = HEAP_DATA_VIEW = new DataView(b);
    LE_HEAP_UPDATE();
  }
  __name(updateMemoryViews, "updateMemoryViews");
  function initMemory() {
    if (Module["wasmMemory"]) {
      wasmMemory = Module["wasmMemory"];
    } else {
      var INITIAL_MEMORY = Module["INITIAL_MEMORY"] || 33554432;
      wasmMemory = new WebAssembly.Memory({
        "initial": INITIAL_MEMORY / 65536,
        // In theory we should not need to emit the maximum if we want "unlimited"
        // or 4GB of memory, but VMs error on that atm, see
        // https://github.com/emscripten-core/emscripten/issues/14130
        // And in the pthreads case we definitely need to emit a maximum. So
        // always emit one.
        "maximum": 32768
      });
    }
    updateMemoryViews();
  }
  __name(initMemory, "initMemory");
  var __RELOC_FUNCS__ = [];
  function preRun() {
    if (Module["preRun"]) {
      if (typeof Module["preRun"] == "function") Module["preRun"] = [Module["preRun"]];
      while (Module["preRun"].length) {
        addOnPreRun(Module["preRun"].shift());
      }
    }
    callRuntimeCallbacks(onPreRuns);
  }
  __name(preRun, "preRun");
  function initRuntime() {
    runtimeInitialized = true;
    callRuntimeCallbacks(__RELOC_FUNCS__);
    wasmExports["__wasm_call_ctors"]();
    callRuntimeCallbacks(onPostCtors);
  }
  __name(initRuntime, "initRuntime");
  function preMain() {
  }
  __name(preMain, "preMain");
  function postRun() {
    if (Module["postRun"]) {
      if (typeof Module["postRun"] == "function") Module["postRun"] = [Module["postRun"]];
      while (Module["postRun"].length) {
        addOnPostRun(Module["postRun"].shift());
      }
    }
    callRuntimeCallbacks(onPostRuns);
  }
  __name(postRun, "postRun");
  function abort(what) {
    Module["onAbort"]?.(what);
    what = "Aborted(" + what + ")";
    err(what);
    ABORT = true;
    what += ". Build with -sASSERTIONS for more info.";
    var e = new WebAssembly.RuntimeError(what);
    readyPromiseReject?.(e);
    throw e;
  }
  __name(abort, "abort");
  var wasmBinaryFile;
  function findWasmBinary() {
    if (Module["locateFile"]) {
      return locateFile("web-tree-sitter.wasm");
    }
    return new URL("web-tree-sitter.wasm", import.meta.url).href;
  }
  __name(findWasmBinary, "findWasmBinary");
  function getBinarySync(file) {
    if (file == wasmBinaryFile && wasmBinary) {
      return new Uint8Array(wasmBinary);
    }
    if (readBinary) {
      return readBinary(file);
    }
    throw "both async and sync fetching of the wasm failed";
  }
  __name(getBinarySync, "getBinarySync");
  async function getWasmBinary(binaryFile) {
    if (!wasmBinary) {
      try {
        var response = await readAsync(binaryFile);
        return new Uint8Array(response);
      } catch {
      }
    }
    return getBinarySync(binaryFile);
  }
  __name(getWasmBinary, "getWasmBinary");
  async function instantiateArrayBuffer(binaryFile, imports) {
    try {
      var binary2 = await getWasmBinary(binaryFile);
      var instance2 = await WebAssembly.instantiate(binary2, imports);
      return instance2;
    } catch (reason) {
      err(`failed to asynchronously prepare wasm: ${reason}`);
      abort(reason);
    }
  }
  __name(instantiateArrayBuffer, "instantiateArrayBuffer");
  async function instantiateAsync(binary2, binaryFile, imports) {
    if (!binary2 && !isFileURI(binaryFile) && !ENVIRONMENT_IS_NODE) {
      try {
        var response = fetch(binaryFile, {
          credentials: "same-origin"
        });
        var instantiationResult = await WebAssembly.instantiateStreaming(response, imports);
        return instantiationResult;
      } catch (reason) {
        err(`wasm streaming compile failed: ${reason}`);
        err("falling back to ArrayBuffer instantiation");
      }
    }
    return instantiateArrayBuffer(binaryFile, imports);
  }
  __name(instantiateAsync, "instantiateAsync");
  function getWasmImports() {
    return {
      "env": wasmImports,
      "wasi_snapshot_preview1": wasmImports,
      "GOT.mem": new Proxy(wasmImports, GOTHandler),
      "GOT.func": new Proxy(wasmImports, GOTHandler)
    };
  }
  __name(getWasmImports, "getWasmImports");
  async function createWasm() {
    function receiveInstance(instance2, module2) {
      wasmExports = instance2.exports;
      wasmExports = relocateExports(wasmExports, 1024);
      var metadata2 = getDylinkMetadata(module2);
      if (metadata2.neededDynlibs) {
        dynamicLibraries = metadata2.neededDynlibs.concat(dynamicLibraries);
      }
      mergeLibSymbols(wasmExports, "main");
      LDSO.init();
      loadDylibs();
      __RELOC_FUNCS__.push(wasmExports["__wasm_apply_data_relocs"]);
      assignWasmExports(wasmExports);
      return wasmExports;
    }
    __name(receiveInstance, "receiveInstance");
    function receiveInstantiationResult(result2) {
      return receiveInstance(result2["instance"], result2["module"]);
    }
    __name(receiveInstantiationResult, "receiveInstantiationResult");
    var info2 = getWasmImports();
    if (Module["instantiateWasm"]) {
      return new Promise((resolve3, reject) => {
        Module["instantiateWasm"](info2, (mod, inst) => {
          resolve3(receiveInstance(mod, inst));
        });
      });
    }
    wasmBinaryFile ??= findWasmBinary();
    var result = await instantiateAsync(wasmBinary, wasmBinaryFile, info2);
    var exports = receiveInstantiationResult(result);
    return exports;
  }
  __name(createWasm, "createWasm");
  class ExitStatus {
    static {
      __name(this, "ExitStatus");
    }
    name = "ExitStatus";
    constructor(status) {
      this.message = `Program terminated with exit(${status})`;
      this.status = status;
    }
  }
  var GOT = {};
  var currentModuleWeakSymbols = /* @__PURE__ */ new Set([]);
  var GOTHandler = {
    get(obj, symName) {
      var rtn = GOT[symName];
      if (!rtn) {
        rtn = GOT[symName] = new WebAssembly.Global({
          "value": "i32",
          "mutable": true
        });
      }
      if (!currentModuleWeakSymbols.has(symName)) {
        rtn.required = true;
      }
      return rtn;
    }
  };
  var LE_ATOMICS_NATIVE_BYTE_ORDER = [];
  var LE_HEAP_LOAD_F32 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getFloat32(byteOffset, true), "LE_HEAP_LOAD_F32");
  var LE_HEAP_LOAD_F64 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getFloat64(byteOffset, true), "LE_HEAP_LOAD_F64");
  var LE_HEAP_LOAD_I16 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getInt16(byteOffset, true), "LE_HEAP_LOAD_I16");
  var LE_HEAP_LOAD_I32 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getInt32(byteOffset, true), "LE_HEAP_LOAD_I32");
  var LE_HEAP_LOAD_I64 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getBigInt64(byteOffset, true), "LE_HEAP_LOAD_I64");
  var LE_HEAP_LOAD_U32 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getUint32(byteOffset, true), "LE_HEAP_LOAD_U32");
  var LE_HEAP_STORE_F32 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setFloat32(byteOffset, value, true), "LE_HEAP_STORE_F32");
  var LE_HEAP_STORE_F64 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setFloat64(byteOffset, value, true), "LE_HEAP_STORE_F64");
  var LE_HEAP_STORE_I16 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setInt16(byteOffset, value, true), "LE_HEAP_STORE_I16");
  var LE_HEAP_STORE_I32 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setInt32(byteOffset, value, true), "LE_HEAP_STORE_I32");
  var LE_HEAP_STORE_I64 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setBigInt64(byteOffset, value, true), "LE_HEAP_STORE_I64");
  var LE_HEAP_STORE_U32 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setUint32(byteOffset, value, true), "LE_HEAP_STORE_U32");
  var callRuntimeCallbacks = /* @__PURE__ */ __name((callbacks) => {
    while (callbacks.length > 0) {
      callbacks.shift()(Module);
    }
  }, "callRuntimeCallbacks");
  var onPostRuns = [];
  var addOnPostRun = /* @__PURE__ */ __name((cb) => onPostRuns.push(cb), "addOnPostRun");
  var onPreRuns = [];
  var addOnPreRun = /* @__PURE__ */ __name((cb) => onPreRuns.push(cb), "addOnPreRun");
  var UTF8Decoder = typeof TextDecoder != "undefined" ? new TextDecoder() : void 0;
  var findStringEnd = /* @__PURE__ */ __name((heapOrArray, idx, maxBytesToRead, ignoreNul) => {
    var maxIdx = idx + maxBytesToRead;
    if (ignoreNul) return maxIdx;
    while (heapOrArray[idx] && !(idx >= maxIdx)) ++idx;
    return idx;
  }, "findStringEnd");
  var UTF8ArrayToString = /* @__PURE__ */ __name((heapOrArray, idx = 0, maxBytesToRead, ignoreNul) => {
    var endPtr = findStringEnd(heapOrArray, idx, maxBytesToRead, ignoreNul);
    if (endPtr - idx > 16 && heapOrArray.buffer && UTF8Decoder) {
      return UTF8Decoder.decode(heapOrArray.subarray(idx, endPtr));
    }
    var str = "";
    while (idx < endPtr) {
      var u0 = heapOrArray[idx++];
      if (!(u0 & 128)) {
        str += String.fromCharCode(u0);
        continue;
      }
      var u1 = heapOrArray[idx++] & 63;
      if ((u0 & 224) == 192) {
        str += String.fromCharCode((u0 & 31) << 6 | u1);
        continue;
      }
      var u2 = heapOrArray[idx++] & 63;
      if ((u0 & 240) == 224) {
        u0 = (u0 & 15) << 12 | u1 << 6 | u2;
      } else {
        u0 = (u0 & 7) << 18 | u1 << 12 | u2 << 6 | heapOrArray[idx++] & 63;
      }
      if (u0 < 65536) {
        str += String.fromCharCode(u0);
      } else {
        var ch = u0 - 65536;
        str += String.fromCharCode(55296 | ch >> 10, 56320 | ch & 1023);
      }
    }
    return str;
  }, "UTF8ArrayToString");
  var getDylinkMetadata = /* @__PURE__ */ __name((binary2) => {
    var offset = 0;
    var end = 0;
    function getU8() {
      return binary2[offset++];
    }
    __name(getU8, "getU8");
    function getLEB() {
      var ret = 0;
      var mul = 1;
      while (1) {
        var byte = binary2[offset++];
        ret += (byte & 127) * mul;
        mul *= 128;
        if (!(byte & 128)) break;
      }
      return ret;
    }
    __name(getLEB, "getLEB");
    function getString() {
      var len = getLEB();
      offset += len;
      return UTF8ArrayToString(binary2, offset - len, len);
    }
    __name(getString, "getString");
    function getStringList() {
      var count2 = getLEB();
      var rtn = [];
      while (count2--) rtn.push(getString());
      return rtn;
    }
    __name(getStringList, "getStringList");
    function failIf(condition, message) {
      if (condition) throw new Error(message);
    }
    __name(failIf, "failIf");
    if (binary2 instanceof WebAssembly.Module) {
      var dylinkSection = WebAssembly.Module.customSections(binary2, "dylink.0");
      failIf(dylinkSection.length === 0, "need dylink section");
      binary2 = new Uint8Array(dylinkSection[0]);
      end = binary2.length;
    } else {
      var int32View = new Uint32Array(new Uint8Array(binary2.subarray(0, 24)).buffer);
      var magicNumberFound = int32View[0] == 1836278016 || int32View[0] == 6386541;
      failIf(!magicNumberFound, "need to see wasm magic number");
      failIf(binary2[8] !== 0, "need the dylink section to be first");
      offset = 9;
      var section_size = getLEB();
      end = offset + section_size;
      var name2 = getString();
      failIf(name2 !== "dylink.0");
    }
    var customSection = {
      neededDynlibs: [],
      tlsExports: /* @__PURE__ */ new Set(),
      weakImports: /* @__PURE__ */ new Set(),
      runtimePaths: []
    };
    var WASM_DYLINK_MEM_INFO = 1;
    var WASM_DYLINK_NEEDED = 2;
    var WASM_DYLINK_EXPORT_INFO = 3;
    var WASM_DYLINK_IMPORT_INFO = 4;
    var WASM_DYLINK_RUNTIME_PATH = 5;
    var WASM_SYMBOL_TLS = 256;
    var WASM_SYMBOL_BINDING_MASK = 3;
    var WASM_SYMBOL_BINDING_WEAK = 1;
    while (offset < end) {
      var subsectionType = getU8();
      var subsectionSize = getLEB();
      if (subsectionType === WASM_DYLINK_MEM_INFO) {
        customSection.memorySize = getLEB();
        customSection.memoryAlign = getLEB();
        customSection.tableSize = getLEB();
        customSection.tableAlign = getLEB();
      } else if (subsectionType === WASM_DYLINK_NEEDED) {
        customSection.neededDynlibs = getStringList();
      } else if (subsectionType === WASM_DYLINK_EXPORT_INFO) {
        var count = getLEB();
        while (count--) {
          var symname = getString();
          var flags2 = getLEB();
          if (flags2 & WASM_SYMBOL_TLS) {
            customSection.tlsExports.add(symname);
          }
        }
      } else if (subsectionType === WASM_DYLINK_IMPORT_INFO) {
        var count = getLEB();
        while (count--) {
          var modname = getString();
          var symname = getString();
          var flags2 = getLEB();
          if ((flags2 & WASM_SYMBOL_BINDING_MASK) == WASM_SYMBOL_BINDING_WEAK) {
            customSection.weakImports.add(symname);
          }
        }
      } else if (subsectionType === WASM_DYLINK_RUNTIME_PATH) {
        customSection.runtimePaths = getStringList();
      } else {
        offset += subsectionSize;
      }
    }
    return customSection;
  }, "getDylinkMetadata");
  function getValue(ptr, type = "i8") {
    if (type.endsWith("*")) type = "*";
    switch (type) {
      case "i1":
        return HEAP8[ptr];
      case "i8":
        return HEAP8[ptr];
      case "i16":
        return LE_HEAP_LOAD_I16((ptr >> 1) * 2);
      case "i32":
        return LE_HEAP_LOAD_I32((ptr >> 2) * 4);
      case "i64":
        return LE_HEAP_LOAD_I64((ptr >> 3) * 8);
      case "float":
        return LE_HEAP_LOAD_F32((ptr >> 2) * 4);
      case "double":
        return LE_HEAP_LOAD_F64((ptr >> 3) * 8);
      case "*":
        return LE_HEAP_LOAD_U32((ptr >> 2) * 4);
      default:
        abort(`invalid type for getValue: ${type}`);
    }
  }
  __name(getValue, "getValue");
  var newDSO = /* @__PURE__ */ __name((name2, handle2, syms) => {
    var dso = {
      refcount: Infinity,
      name: name2,
      exports: syms,
      global: true
    };
    LDSO.loadedLibsByName[name2] = dso;
    if (handle2 != void 0) {
      LDSO.loadedLibsByHandle[handle2] = dso;
    }
    return dso;
  }, "newDSO");
  var LDSO = {
    loadedLibsByName: {},
    loadedLibsByHandle: {},
    init() {
      newDSO("__main__", 0, wasmImports);
    }
  };
  var ___heap_base = 82240;
  var alignMemory = /* @__PURE__ */ __name((size, alignment) => Math.ceil(size / alignment) * alignment, "alignMemory");
  var getMemory = /* @__PURE__ */ __name((size) => {
    if (runtimeInitialized) {
      return _calloc(size, 1);
    }
    var ret = ___heap_base;
    var end = ret + alignMemory(size, 16);
    ___heap_base = end;
    GOT["__heap_base"].value = end;
    return ret;
  }, "getMemory");
  var isInternalSym = /* @__PURE__ */ __name((symName) => ["__cpp_exception", "__c_longjmp", "__wasm_apply_data_relocs", "__dso_handle", "__tls_size", "__tls_align", "__set_stack_limits", "_emscripten_tls_init", "__wasm_init_tls", "__wasm_call_ctors", "__start_em_asm", "__stop_em_asm", "__start_em_js", "__stop_em_js"].includes(symName) || symName.startsWith("__em_js__"), "isInternalSym");
  var uleb128EncodeWithLen = /* @__PURE__ */ __name((arr) => {
    const n = arr.length;
    return [n % 128 | 128, n >> 7, ...arr];
  }, "uleb128EncodeWithLen");
  var wasmTypeCodes = {
    "i": 127,
    // i32
    "p": 127,
    // i32
    "j": 126,
    // i64
    "f": 125,
    // f32
    "d": 124,
    // f64
    "e": 111
  };
  var generateTypePack = /* @__PURE__ */ __name((types) => uleb128EncodeWithLen(Array.from(types, (type) => {
    var code = wasmTypeCodes[type];
    return code;
  })), "generateTypePack");
  var convertJsFunctionToWasm = /* @__PURE__ */ __name((func2, sig) => {
    var bytes = Uint8Array.of(
      0,
      97,
      115,
      109,
      // magic ("\0asm")
      1,
      0,
      0,
      0,
      // version: 1
      1,
      ...uleb128EncodeWithLen([
        1,
        // count: 1
        96,
        // param types
        ...generateTypePack(sig.slice(1)),
        // return types (for now only supporting [] if `void` and single [T] otherwise)
        ...generateTypePack(sig[0] === "v" ? "" : sig[0])
      ]),
      // The rest of the module is static
      2,
      7,
      // import section
      // (import "e" "f" (func 0 (type 0)))
      1,
      1,
      101,
      1,
      102,
      0,
      0,
      7,
      5,
      // export section
      // (export "f" (func 0 (type 0)))
      1,
      1,
      102,
      0,
      0
    );
    var module2 = new WebAssembly.Module(bytes);
    var instance2 = new WebAssembly.Instance(module2, {
      "e": {
        "f": func2
      }
    });
    var wrappedFunc = instance2.exports["f"];
    return wrappedFunc;
  }, "convertJsFunctionToWasm");
  var wasmTableMirror = [];
  var wasmTable = new WebAssembly.Table({
    "initial": 31,
    "element": "anyfunc"
  });
  var getWasmTableEntry = /* @__PURE__ */ __name((funcPtr) => {
    var func2 = wasmTableMirror[funcPtr];
    if (!func2) {
      wasmTableMirror[funcPtr] = func2 = wasmTable.get(funcPtr);
    }
    return func2;
  }, "getWasmTableEntry");
  var updateTableMap = /* @__PURE__ */ __name((offset, count) => {
    if (functionsInTableMap) {
      for (var i2 = offset; i2 < offset + count; i2++) {
        var item = getWasmTableEntry(i2);
        if (item) {
          functionsInTableMap.set(item, i2);
        }
      }
    }
  }, "updateTableMap");
  var functionsInTableMap;
  var getFunctionAddress = /* @__PURE__ */ __name((func2) => {
    if (!functionsInTableMap) {
      functionsInTableMap = /* @__PURE__ */ new WeakMap();
      updateTableMap(0, wasmTable.length);
    }
    return functionsInTableMap.get(func2) || 0;
  }, "getFunctionAddress");
  var freeTableIndexes = [];
  var getEmptyTableSlot = /* @__PURE__ */ __name(() => {
    if (freeTableIndexes.length) {
      return freeTableIndexes.pop();
    }
    return wasmTable["grow"](1);
  }, "getEmptyTableSlot");
  var setWasmTableEntry = /* @__PURE__ */ __name((idx, func2) => {
    wasmTable.set(idx, func2);
    wasmTableMirror[idx] = wasmTable.get(idx);
  }, "setWasmTableEntry");
  var addFunction = /* @__PURE__ */ __name((func2, sig) => {
    var rtn = getFunctionAddress(func2);
    if (rtn) {
      return rtn;
    }
    var ret = getEmptyTableSlot();
    try {
      setWasmTableEntry(ret, func2);
    } catch (err2) {
      if (!(err2 instanceof TypeError)) {
        throw err2;
      }
      var wrapped = convertJsFunctionToWasm(func2, sig);
      setWasmTableEntry(ret, wrapped);
    }
    functionsInTableMap.set(func2, ret);
    return ret;
  }, "addFunction");
  var updateGOT = /* @__PURE__ */ __name((exports, replace) => {
    for (var symName in exports) {
      if (isInternalSym(symName)) {
        continue;
      }
      var value = exports[symName];
      GOT[symName] ||= new WebAssembly.Global({
        "value": "i32",
        "mutable": true
      });
      if (replace || GOT[symName].value == 0) {
        if (typeof value == "function") {
          GOT[symName].value = addFunction(value);
        } else if (typeof value == "number") {
          GOT[symName].value = value;
        } else {
          err(`unhandled export type for '${symName}': ${typeof value}`);
        }
      }
    }
  }, "updateGOT");
  var relocateExports = /* @__PURE__ */ __name((exports, memoryBase2, replace) => {
    var relocated = {};
    for (var e in exports) {
      var value = exports[e];
      if (typeof value == "object") {
        value = value.value;
      }
      if (typeof value == "number") {
        value += memoryBase2;
      }
      relocated[e] = value;
    }
    updateGOT(relocated, replace);
    return relocated;
  }, "relocateExports");
  var isSymbolDefined = /* @__PURE__ */ __name((symName) => {
    var existing = wasmImports[symName];
    if (!existing || existing.stub) {
      return false;
    }
    return true;
  }, "isSymbolDefined");
  var dynCall = /* @__PURE__ */ __name((sig, ptr, args2 = [], promising = false) => {
    var func2 = getWasmTableEntry(ptr);
    var rtn = func2(...args2);
    function convert(rtn2) {
      return rtn2;
    }
    __name(convert, "convert");
    return convert(rtn);
  }, "dynCall");
  var stackSave = /* @__PURE__ */ __name(() => _emscripten_stack_get_current(), "stackSave");
  var stackRestore = /* @__PURE__ */ __name((val) => __emscripten_stack_restore(val), "stackRestore");
  var createInvokeFunction = /* @__PURE__ */ __name((sig) => (ptr, ...args2) => {
    var sp = stackSave();
    try {
      return dynCall(sig, ptr, args2);
    } catch (e) {
      stackRestore(sp);
      if (e !== e + 0) throw e;
      _setThrew(1, 0);
      if (sig[0] == "j") return 0n;
    }
  }, "createInvokeFunction");
  var resolveGlobalSymbol = /* @__PURE__ */ __name((symName, direct = false) => {
    var sym;
    if (isSymbolDefined(symName)) {
      sym = wasmImports[symName];
    } else if (symName.startsWith("invoke_")) {
      sym = wasmImports[symName] = createInvokeFunction(symName.split("_")[1]);
    }
    return {
      sym,
      name: symName
    };
  }, "resolveGlobalSymbol");
  var onPostCtors = [];
  var addOnPostCtor = /* @__PURE__ */ __name((cb) => onPostCtors.push(cb), "addOnPostCtor");
  var UTF8ToString = /* @__PURE__ */ __name((ptr, maxBytesToRead, ignoreNul) => ptr ? UTF8ArrayToString(HEAPU8, ptr, maxBytesToRead, ignoreNul) : "", "UTF8ToString");
  var loadWebAssemblyModule = /* @__PURE__ */ __name((binary, flags, libName, localScope, handle) => {
    var metadata = getDylinkMetadata(binary);
    function loadModule() {
      var memAlign = Math.pow(2, metadata.memoryAlign);
      var memoryBase = metadata.memorySize ? alignMemory(getMemory(metadata.memorySize + memAlign), memAlign) : 0;
      var tableBase = metadata.tableSize ? wasmTable.length : 0;
      if (handle) {
        HEAP8[handle + 8] = 1;
        LE_HEAP_STORE_U32((handle + 12 >> 2) * 4, memoryBase);
        LE_HEAP_STORE_I32((handle + 16 >> 2) * 4, metadata.memorySize);
        LE_HEAP_STORE_U32((handle + 20 >> 2) * 4, tableBase);
        LE_HEAP_STORE_I32((handle + 24 >> 2) * 4, metadata.tableSize);
      }
      if (metadata.tableSize) {
        wasmTable.grow(metadata.tableSize);
      }
      var moduleExports;
      function resolveSymbol(sym) {
        var resolved = resolveGlobalSymbol(sym).sym;
        if (!resolved && localScope) {
          resolved = localScope[sym];
        }
        if (!resolved) {
          resolved = moduleExports[sym];
        }
        return resolved;
      }
      __name(resolveSymbol, "resolveSymbol");
      var proxyHandler = {
        get(stubs, prop) {
          switch (prop) {
            case "__memory_base":
              return memoryBase;
            case "__table_base":
              return tableBase;
          }
          if (prop in wasmImports && !wasmImports[prop].stub) {
            var res = wasmImports[prop];
            return res;
          }
          if (!(prop in stubs)) {
            var resolved;
            stubs[prop] = (...args2) => {
              resolved ||= resolveSymbol(prop);
              return resolved(...args2);
            };
          }
          return stubs[prop];
        }
      };
      var proxy = new Proxy({}, proxyHandler);
      currentModuleWeakSymbols = metadata.weakImports;
      var info = {
        "GOT.mem": new Proxy({}, GOTHandler),
        "GOT.func": new Proxy({}, GOTHandler),
        "env": proxy,
        "wasi_snapshot_preview1": proxy
      };
      function postInstantiation(module, instance) {
        updateTableMap(tableBase, metadata.tableSize);
        moduleExports = relocateExports(instance.exports, memoryBase);
        if (!flags.allowUndefined) {
          reportUndefinedSymbols();
        }
        function addEmAsm(addr, body) {
          var args = [];
          var arity = 0;
          for (; arity < 16; arity++) {
            if (body.indexOf("$" + arity) != -1) {
              args.push("$" + arity);
            } else {
              break;
            }
          }
          args = args.join(",");
          var func = `(${args}) => { ${body} };`;
          ASM_CONSTS[start] = eval(func);
        }
        __name(addEmAsm, "addEmAsm");
        if ("__start_em_asm" in moduleExports) {
          var start = moduleExports["__start_em_asm"];
          var stop = moduleExports["__stop_em_asm"];
          while (start < stop) {
            var jsString = UTF8ToString(start);
            addEmAsm(start, jsString);
            start = HEAPU8.indexOf(0, start) + 1;
          }
        }
        function addEmJs(name, cSig, body) {
          var jsArgs = [];
          cSig = cSig.slice(1, -1);
          if (cSig != "void") {
            cSig = cSig.split(",");
            for (var i in cSig) {
              var jsArg = cSig[i].split(" ").pop();
              jsArgs.push(jsArg.replace("*", ""));
            }
          }
          var func = `(${jsArgs}) => ${body};`;
          moduleExports[name] = eval(func);
        }
        __name(addEmJs, "addEmJs");
        for (var name in moduleExports) {
          if (name.startsWith("__em_js__")) {
            var start = moduleExports[name];
            var jsString = UTF8ToString(start);
            var parts = jsString.split("<::>");
            addEmJs(name.replace("__em_js__", ""), parts[0], parts[1]);
            delete moduleExports[name];
          }
        }
        var applyRelocs = moduleExports["__wasm_apply_data_relocs"];
        if (applyRelocs) {
          if (runtimeInitialized) {
            applyRelocs();
          } else {
            __RELOC_FUNCS__.push(applyRelocs);
          }
        }
        var init = moduleExports["__wasm_call_ctors"];
        if (init) {
          if (runtimeInitialized) {
            init();
          } else {
            addOnPostCtor(init);
          }
        }
        return moduleExports;
      }
      __name(postInstantiation, "postInstantiation");
      if (flags.loadAsync) {
        return (async () => {
          var instance2;
          if (binary instanceof WebAssembly.Module) {
            instance2 = new WebAssembly.Instance(binary, info);
          } else {
            ({ module: binary, instance: instance2 } = await WebAssembly.instantiate(binary, info));
          }
          return postInstantiation(binary, instance2);
        })();
      }
      var module = binary instanceof WebAssembly.Module ? binary : new WebAssembly.Module(binary);
      var instance = new WebAssembly.Instance(module, info);
      return postInstantiation(module, instance);
    }
    __name(loadModule, "loadModule");
    flags = {
      ...flags,
      rpath: {
        parentLibPath: libName,
        paths: metadata.runtimePaths
      }
    };
    if (flags.loadAsync) {
      return metadata.neededDynlibs.reduce((chain, dynNeeded) => chain.then(() => loadDynamicLibrary(dynNeeded, flags, localScope)), Promise.resolve()).then(loadModule);
    }
    metadata.neededDynlibs.forEach((needed) => loadDynamicLibrary(needed, flags, localScope));
    return loadModule();
  }, "loadWebAssemblyModule");
  var mergeLibSymbols = /* @__PURE__ */ __name((exports, libName2) => {
    for (var [sym, exp] of Object.entries(exports)) {
      const setImport = /* @__PURE__ */ __name((target) => {
        if (!isSymbolDefined(target)) {
          wasmImports[target] = exp;
        }
      }, "setImport");
      setImport(sym);
      const main_alias = "__main_argc_argv";
      if (sym == "main") {
        setImport(main_alias);
      }
      if (sym == main_alias) {
        setImport("main");
      }
    }
  }, "mergeLibSymbols");
  var asyncLoad = /* @__PURE__ */ __name(async (url) => {
    var arrayBuffer = await readAsync(url);
    return new Uint8Array(arrayBuffer);
  }, "asyncLoad");
  function loadDynamicLibrary(libName2, flags2 = {
    global: true,
    nodelete: true
  }, localScope2, handle2) {
    var dso = LDSO.loadedLibsByName[libName2];
    if (dso) {
      if (!flags2.global) {
        if (localScope2) {
          Object.assign(localScope2, dso.exports);
        }
      } else if (!dso.global) {
        dso.global = true;
        mergeLibSymbols(dso.exports, libName2);
      }
      if (flags2.nodelete && dso.refcount !== Infinity) {
        dso.refcount = Infinity;
      }
      dso.refcount++;
      if (handle2) {
        LDSO.loadedLibsByHandle[handle2] = dso;
      }
      return flags2.loadAsync ? Promise.resolve(true) : true;
    }
    dso = newDSO(libName2, handle2, "loading");
    dso.refcount = flags2.nodelete ? Infinity : 1;
    dso.global = flags2.global;
    function loadLibData() {
      if (handle2) {
        var data = LE_HEAP_LOAD_U32((handle2 + 28 >> 2) * 4);
        var dataSize = LE_HEAP_LOAD_U32((handle2 + 32 >> 2) * 4);
        if (data && dataSize) {
          var libData = HEAP8.slice(data, data + dataSize);
          return flags2.loadAsync ? Promise.resolve(libData) : libData;
        }
      }
      var libFile = locateFile(libName2);
      if (flags2.loadAsync) {
        return asyncLoad(libFile);
      }
      if (!readBinary) {
        throw new Error(`${libFile}: file not found, and synchronous loading of external files is not available`);
      }
      return readBinary(libFile);
    }
    __name(loadLibData, "loadLibData");
    function getExports() {
      if (flags2.loadAsync) {
        return loadLibData().then((libData) => loadWebAssemblyModule(libData, flags2, libName2, localScope2, handle2));
      }
      return loadWebAssemblyModule(loadLibData(), flags2, libName2, localScope2, handle2);
    }
    __name(getExports, "getExports");
    function moduleLoaded(exports) {
      if (dso.global) {
        mergeLibSymbols(exports, libName2);
      } else if (localScope2) {
        Object.assign(localScope2, exports);
      }
      dso.exports = exports;
    }
    __name(moduleLoaded, "moduleLoaded");
    if (flags2.loadAsync) {
      return getExports().then((exports) => {
        moduleLoaded(exports);
        return true;
      });
    }
    moduleLoaded(getExports());
    return true;
  }
  __name(loadDynamicLibrary, "loadDynamicLibrary");
  var reportUndefinedSymbols = /* @__PURE__ */ __name(() => {
    for (var [symName, entry] of Object.entries(GOT)) {
      if (entry.value == 0) {
        var value = resolveGlobalSymbol(symName, true).sym;
        if (!value && !entry.required) {
          continue;
        }
        if (typeof value == "function") {
          entry.value = addFunction(value, value.sig);
        } else if (typeof value == "number") {
          entry.value = value;
        } else {
          throw new Error(`bad export type for '${symName}': ${typeof value}`);
        }
      }
    }
  }, "reportUndefinedSymbols");
  var runDependencies = 0;
  var dependenciesFulfilled = null;
  var removeRunDependency = /* @__PURE__ */ __name((id) => {
    runDependencies--;
    Module["monitorRunDependencies"]?.(runDependencies);
    if (runDependencies == 0) {
      if (dependenciesFulfilled) {
        var callback = dependenciesFulfilled;
        dependenciesFulfilled = null;
        callback();
      }
    }
  }, "removeRunDependency");
  var addRunDependency = /* @__PURE__ */ __name((id) => {
    runDependencies++;
    Module["monitorRunDependencies"]?.(runDependencies);
  }, "addRunDependency");
  var loadDylibs = /* @__PURE__ */ __name(async () => {
    if (!dynamicLibraries.length) {
      reportUndefinedSymbols();
      return;
    }
    addRunDependency("loadDylibs");
    for (var lib of dynamicLibraries) {
      await loadDynamicLibrary(lib, {
        loadAsync: true,
        global: true,
        nodelete: true,
        allowUndefined: true
      });
    }
    reportUndefinedSymbols();
    removeRunDependency("loadDylibs");
  }, "loadDylibs");
  var noExitRuntime = true;
  function setValue(ptr, value, type = "i8") {
    if (type.endsWith("*")) type = "*";
    switch (type) {
      case "i1":
        HEAP8[ptr] = value;
        break;
      case "i8":
        HEAP8[ptr] = value;
        break;
      case "i16":
        LE_HEAP_STORE_I16((ptr >> 1) * 2, value);
        break;
      case "i32":
        LE_HEAP_STORE_I32((ptr >> 2) * 4, value);
        break;
      case "i64":
        LE_HEAP_STORE_I64((ptr >> 3) * 8, BigInt(value));
        break;
      case "float":
        LE_HEAP_STORE_F32((ptr >> 2) * 4, value);
        break;
      case "double":
        LE_HEAP_STORE_F64((ptr >> 3) * 8, value);
        break;
      case "*":
        LE_HEAP_STORE_U32((ptr >> 2) * 4, value);
        break;
      default:
        abort(`invalid type for setValue: ${type}`);
    }
  }
  __name(setValue, "setValue");
  var ___memory_base = new WebAssembly.Global({
    "value": "i32",
    "mutable": false
  }, 1024);
  var ___stack_high = 82240;
  var ___stack_low = 16704;
  var ___stack_pointer = new WebAssembly.Global({
    "value": "i32",
    "mutable": true
  }, 82240);
  var ___table_base = new WebAssembly.Global({
    "value": "i32",
    "mutable": false
  }, 1);
  var __abort_js = /* @__PURE__ */ __name(() => abort(""), "__abort_js");
  __abort_js.sig = "v";
  var getHeapMax = /* @__PURE__ */ __name(() => (
    // Stay one Wasm page short of 4GB: while e.g. Chrome is able to allocate
    // full 4GB Wasm memories, the size will wrap back to 0 bytes in Wasm side
    // for any code that deals with heap sizes, which would require special
    // casing all heap size related code to treat 0 specially.
    2147483648
  ), "getHeapMax");
  var growMemory = /* @__PURE__ */ __name((size) => {
    var oldHeapSize = wasmMemory.buffer.byteLength;
    var pages = (size - oldHeapSize + 65535) / 65536 | 0;
    try {
      wasmMemory.grow(pages);
      updateMemoryViews();
      return 1;
    } catch (e) {
    }
  }, "growMemory");
  var _emscripten_resize_heap = /* @__PURE__ */ __name((requestedSize) => {
    var oldSize = HEAPU8.length;
    requestedSize >>>= 0;
    var maxHeapSize = getHeapMax();
    if (requestedSize > maxHeapSize) {
      return false;
    }
    for (var cutDown = 1; cutDown <= 4; cutDown *= 2) {
      var overGrownHeapSize = oldSize * (1 + 0.2 / cutDown);
      overGrownHeapSize = Math.min(overGrownHeapSize, requestedSize + 100663296);
      var newSize = Math.min(maxHeapSize, alignMemory(Math.max(requestedSize, overGrownHeapSize), 65536));
      var replacement = growMemory(newSize);
      if (replacement) {
        return true;
      }
    }
    return false;
  }, "_emscripten_resize_heap");
  _emscripten_resize_heap.sig = "ip";
  var _fd_close = /* @__PURE__ */ __name((fd) => 52, "_fd_close");
  _fd_close.sig = "ii";
  var INT53_MAX = 9007199254740992;
  var INT53_MIN = -9007199254740992;
  var bigintToI53Checked = /* @__PURE__ */ __name((num) => num < INT53_MIN || num > INT53_MAX ? NaN : Number(num), "bigintToI53Checked");
  function _fd_seek(fd, offset, whence, newOffset) {
    offset = bigintToI53Checked(offset);
    return 70;
  }
  __name(_fd_seek, "_fd_seek");
  _fd_seek.sig = "iijip";
  var printCharBuffers = [null, [], []];
  var printChar = /* @__PURE__ */ __name((stream, curr) => {
    var buffer = printCharBuffers[stream];
    if (curr === 0 || curr === 10) {
      (stream === 1 ? out : err)(UTF8ArrayToString(buffer));
      buffer.length = 0;
    } else {
      buffer.push(curr);
    }
  }, "printChar");
  var _fd_write = /* @__PURE__ */ __name((fd, iov, iovcnt, pnum) => {
    var num = 0;
    for (var i2 = 0; i2 < iovcnt; i2++) {
      var ptr = LE_HEAP_LOAD_U32((iov >> 2) * 4);
      var len = LE_HEAP_LOAD_U32((iov + 4 >> 2) * 4);
      iov += 8;
      for (var j = 0; j < len; j++) {
        printChar(fd, HEAPU8[ptr + j]);
      }
      num += len;
    }
    LE_HEAP_STORE_U32((pnum >> 2) * 4, num);
    return 0;
  }, "_fd_write");
  _fd_write.sig = "iippp";
  function _tree_sitter_log_callback(isLexMessage, messageAddress) {
    if (Module.currentLogCallback) {
      const message = UTF8ToString(messageAddress);
      Module.currentLogCallback(message, isLexMessage !== 0);
    }
  }
  __name(_tree_sitter_log_callback, "_tree_sitter_log_callback");
  function _tree_sitter_parse_callback(inputBufferAddress, index, row, column, lengthAddress) {
    const INPUT_BUFFER_SIZE = 10 * 1024;
    const string = Module.currentParseCallback(index, {
      row,
      column
    });
    if (typeof string === "string") {
      setValue(lengthAddress, string.length, "i32");
      stringToUTF16(string, inputBufferAddress, INPUT_BUFFER_SIZE);
    } else {
      setValue(lengthAddress, 0, "i32");
    }
  }
  __name(_tree_sitter_parse_callback, "_tree_sitter_parse_callback");
  function _tree_sitter_progress_callback(currentOffset, hasError) {
    if (Module.currentProgressCallback) {
      return Module.currentProgressCallback({
        currentOffset,
        hasError
      });
    }
    return false;
  }
  __name(_tree_sitter_progress_callback, "_tree_sitter_progress_callback");
  function _tree_sitter_query_progress_callback(currentOffset) {
    if (Module.currentQueryProgressCallback) {
      return Module.currentQueryProgressCallback({
        currentOffset
      });
    }
    return false;
  }
  __name(_tree_sitter_query_progress_callback, "_tree_sitter_query_progress_callback");
  var runtimeKeepaliveCounter = 0;
  var keepRuntimeAlive = /* @__PURE__ */ __name(() => noExitRuntime || runtimeKeepaliveCounter > 0, "keepRuntimeAlive");
  var _proc_exit = /* @__PURE__ */ __name((code) => {
    EXITSTATUS = code;
    if (!keepRuntimeAlive()) {
      Module["onExit"]?.(code);
      ABORT = true;
    }
    quit_(code, new ExitStatus(code));
  }, "_proc_exit");
  _proc_exit.sig = "vi";
  var exitJS = /* @__PURE__ */ __name((status, implicit) => {
    EXITSTATUS = status;
    _proc_exit(status);
  }, "exitJS");
  var handleException = /* @__PURE__ */ __name((e) => {
    if (e instanceof ExitStatus || e == "unwind") {
      return EXITSTATUS;
    }
    quit_(1, e);
  }, "handleException");
  var lengthBytesUTF8 = /* @__PURE__ */ __name((str) => {
    var len = 0;
    for (var i2 = 0; i2 < str.length; ++i2) {
      var c = str.charCodeAt(i2);
      if (c <= 127) {
        len++;
      } else if (c <= 2047) {
        len += 2;
      } else if (c >= 55296 && c <= 57343) {
        len += 4;
        ++i2;
      } else {
        len += 3;
      }
    }
    return len;
  }, "lengthBytesUTF8");
  var stringToUTF8Array = /* @__PURE__ */ __name((str, heap, outIdx, maxBytesToWrite) => {
    if (!(maxBytesToWrite > 0)) return 0;
    var startIdx = outIdx;
    var endIdx = outIdx + maxBytesToWrite - 1;
    for (var i2 = 0; i2 < str.length; ++i2) {
      var u = str.codePointAt(i2);
      if (u <= 127) {
        if (outIdx >= endIdx) break;
        heap[outIdx++] = u;
      } else if (u <= 2047) {
        if (outIdx + 1 >= endIdx) break;
        heap[outIdx++] = 192 | u >> 6;
        heap[outIdx++] = 128 | u & 63;
      } else if (u <= 65535) {
        if (outIdx + 2 >= endIdx) break;
        heap[outIdx++] = 224 | u >> 12;
        heap[outIdx++] = 128 | u >> 6 & 63;
        heap[outIdx++] = 128 | u & 63;
      } else {
        if (outIdx + 3 >= endIdx) break;
        heap[outIdx++] = 240 | u >> 18;
        heap[outIdx++] = 128 | u >> 12 & 63;
        heap[outIdx++] = 128 | u >> 6 & 63;
        heap[outIdx++] = 128 | u & 63;
        i2++;
      }
    }
    heap[outIdx] = 0;
    return outIdx - startIdx;
  }, "stringToUTF8Array");
  var stringToUTF8 = /* @__PURE__ */ __name((str, outPtr, maxBytesToWrite) => stringToUTF8Array(str, HEAPU8, outPtr, maxBytesToWrite), "stringToUTF8");
  var stackAlloc = /* @__PURE__ */ __name((sz) => __emscripten_stack_alloc(sz), "stackAlloc");
  var stringToUTF8OnStack = /* @__PURE__ */ __name((str) => {
    var size = lengthBytesUTF8(str) + 1;
    var ret = stackAlloc(size);
    stringToUTF8(str, ret, size);
    return ret;
  }, "stringToUTF8OnStack");
  var AsciiToString = /* @__PURE__ */ __name((ptr) => {
    var str = "";
    while (1) {
      var ch = HEAPU8[ptr++];
      if (!ch) return str;
      str += String.fromCharCode(ch);
    }
  }, "AsciiToString");
  var stringToUTF16 = /* @__PURE__ */ __name((str, outPtr, maxBytesToWrite) => {
    maxBytesToWrite ??= 2147483647;
    if (maxBytesToWrite < 2) return 0;
    maxBytesToWrite -= 2;
    var startPtr = outPtr;
    var numCharsToWrite = maxBytesToWrite < str.length * 2 ? maxBytesToWrite / 2 : str.length;
    for (var i2 = 0; i2 < numCharsToWrite; ++i2) {
      var codeUnit = str.charCodeAt(i2);
      LE_HEAP_STORE_I16((outPtr >> 1) * 2, codeUnit);
      outPtr += 2;
    }
    LE_HEAP_STORE_I16((outPtr >> 1) * 2, 0);
    return outPtr - startPtr;
  }, "stringToUTF16");
  LE_ATOMICS_NATIVE_BYTE_ORDER = new Int8Array(new Int16Array([1]).buffer)[0] === 1 ? [
    /* little endian */
    ((x) => x),
    ((x) => x),
    void 0,
    ((x) => x)
  ] : [
    /* big endian */
    ((x) => x),
    ((x) => ((x & 65280) << 8 | (x & 255) << 24) >> 16),
    void 0,
    ((x) => x >> 24 & 255 | x >> 8 & 65280 | (x & 65280) << 8 | (x & 255) << 24)
  ];
  function LE_HEAP_UPDATE() {
    HEAPU16.unsigned = ((x) => x & 65535);
    HEAPU32.unsigned = ((x) => x >>> 0);
  }
  __name(LE_HEAP_UPDATE, "LE_HEAP_UPDATE");
  {
    initMemory();
    if (Module["noExitRuntime"]) noExitRuntime = Module["noExitRuntime"];
    if (Module["print"]) out = Module["print"];
    if (Module["printErr"]) err = Module["printErr"];
    if (Module["dynamicLibraries"]) dynamicLibraries = Module["dynamicLibraries"];
    if (Module["wasmBinary"]) wasmBinary = Module["wasmBinary"];
    if (Module["arguments"]) arguments_ = Module["arguments"];
    if (Module["thisProgram"]) thisProgram = Module["thisProgram"];
    if (Module["preInit"]) {
      if (typeof Module["preInit"] == "function") Module["preInit"] = [Module["preInit"]];
      while (Module["preInit"].length > 0) {
        Module["preInit"].shift()();
      }
    }
  }
  Module["setValue"] = setValue;
  Module["getValue"] = getValue;
  Module["UTF8ToString"] = UTF8ToString;
  Module["stringToUTF8"] = stringToUTF8;
  Module["lengthBytesUTF8"] = lengthBytesUTF8;
  Module["AsciiToString"] = AsciiToString;
  Module["stringToUTF16"] = stringToUTF16;
  Module["loadWebAssemblyModule"] = loadWebAssemblyModule;
  Module["LE_HEAP_STORE_I64"] = LE_HEAP_STORE_I64;
  var ASM_CONSTS = {};
  var _malloc, _calloc, _realloc, _free, _ts_range_edit, _memcmp, _ts_language_symbol_count, _ts_language_state_count, _ts_language_abi_version, _ts_language_name, _ts_language_field_count, _ts_language_next_state, _ts_language_symbol_name, _ts_language_symbol_for_name, _strncmp, _strlen, _ts_language_symbol_type, _ts_language_field_name_for_id, _ts_lookahead_iterator_new, _ts_lookahead_iterator_delete, _ts_lookahead_iterator_reset_state, _ts_lookahead_iterator_reset, _ts_lookahead_iterator_next, _ts_lookahead_iterator_current_symbol, _ts_point_edit, _ts_parser_delete, _ts_parser_reset, _ts_parser_set_language, _ts_parser_set_included_ranges, _ts_query_new, _ts_query_delete, _iswspace, _iswalnum, _ts_query_copy, _ts_query_pattern_count, _ts_query_capture_count, _ts_query_string_count, _ts_query_capture_name_for_id, _ts_query_capture_quantifier_for_id, _ts_query_string_value_for_id, _ts_query_predicates_for_pattern, _ts_query_start_byte_for_pattern, _ts_query_end_byte_for_pattern, _ts_query_is_pattern_rooted, _ts_query_is_pattern_non_local, _ts_query_is_pattern_guaranteed_at_step, _ts_query_disable_capture, _ts_query_disable_pattern, _ts_tree_copy, _ts_tree_delete, _ts_init, _ts_parser_new_wasm, _ts_parser_enable_logger_wasm, _ts_parser_parse_wasm, _ts_parser_included_ranges_wasm, _ts_language_type_is_named_wasm, _ts_language_type_is_visible_wasm, _ts_language_metadata_wasm, _ts_language_supertypes_wasm, _ts_language_subtypes_wasm, _ts_tree_root_node_wasm, _ts_tree_root_node_with_offset_wasm, _ts_tree_edit_wasm, _ts_tree_included_ranges_wasm, _ts_tree_get_changed_ranges_wasm, _ts_tree_cursor_new_wasm, _ts_tree_cursor_copy_wasm, _ts_tree_cursor_delete_wasm, _ts_tree_cursor_reset_wasm, _ts_tree_cursor_reset_to_wasm, _ts_tree_cursor_goto_first_child_wasm, _ts_tree_cursor_goto_last_child_wasm, _ts_tree_cursor_goto_first_child_for_index_wasm, _ts_tree_cursor_goto_first_child_for_position_wasm, _ts_tree_cursor_goto_next_sibling_wasm, _ts_tree_cursor_goto_previous_sibling_wasm, _ts_tree_cursor_goto_descendant_wasm, _ts_tree_cursor_goto_parent_wasm, _ts_tree_cursor_current_node_type_id_wasm, _ts_tree_cursor_current_node_state_id_wasm, _ts_tree_cursor_current_node_is_named_wasm, _ts_tree_cursor_current_node_is_missing_wasm, _ts_tree_cursor_current_node_id_wasm, _ts_tree_cursor_start_position_wasm, _ts_tree_cursor_end_position_wasm, _ts_tree_cursor_start_index_wasm, _ts_tree_cursor_end_index_wasm, _ts_tree_cursor_current_field_id_wasm, _ts_tree_cursor_current_depth_wasm, _ts_tree_cursor_current_descendant_index_wasm, _ts_tree_cursor_current_node_wasm, _ts_node_symbol_wasm, _ts_node_field_name_for_child_wasm, _ts_node_field_name_for_named_child_wasm, _ts_node_children_by_field_id_wasm, _ts_node_first_child_for_byte_wasm, _ts_node_first_named_child_for_byte_wasm, _ts_node_grammar_symbol_wasm, _ts_node_child_count_wasm, _ts_node_named_child_count_wasm, _ts_node_child_wasm, _ts_node_named_child_wasm, _ts_node_child_by_field_id_wasm, _ts_node_next_sibling_wasm, _ts_node_prev_sibling_wasm, _ts_node_next_named_sibling_wasm, _ts_node_prev_named_sibling_wasm, _ts_node_descendant_count_wasm, _ts_node_parent_wasm, _ts_node_child_with_descendant_wasm, _ts_node_descendant_for_index_wasm, _ts_node_named_descendant_for_index_wasm, _ts_node_descendant_for_position_wasm, _ts_node_named_descendant_for_position_wasm, _ts_node_start_point_wasm, _ts_node_end_point_wasm, _ts_node_start_index_wasm, _ts_node_end_index_wasm, _ts_node_to_string_wasm, _ts_node_children_wasm, _ts_node_named_children_wasm, _ts_node_descendants_of_type_wasm, _ts_node_is_named_wasm, _ts_node_has_changes_wasm, _ts_node_has_error_wasm, _ts_node_is_error_wasm, _ts_node_is_missing_wasm, _ts_node_is_extra_wasm, _ts_node_parse_state_wasm, _ts_node_next_parse_state_wasm, _ts_query_matches_wasm, _ts_query_captures_wasm, _memset, _memcpy, _memmove, _iswalpha, _iswblank, _iswdigit, _iswlower, _iswpunct, _iswupper, _iswxdigit, _memchr, _strcmp, _strncat, _strncpy, _towlower, _towupper, _setThrew, __emscripten_stack_restore, __emscripten_stack_alloc, _emscripten_stack_get_current, ___wasm_apply_data_relocs;
  function assignWasmExports(wasmExports2) {
    Module["_malloc"] = _malloc = wasmExports2["malloc"];
    Module["_calloc"] = _calloc = wasmExports2["calloc"];
    Module["_realloc"] = _realloc = wasmExports2["realloc"];
    Module["_free"] = _free = wasmExports2["free"];
    Module["_ts_range_edit"] = _ts_range_edit = wasmExports2["ts_range_edit"];
    Module["_memcmp"] = _memcmp = wasmExports2["memcmp"];
    Module["_ts_language_symbol_count"] = _ts_language_symbol_count = wasmExports2["ts_language_symbol_count"];
    Module["_ts_language_state_count"] = _ts_language_state_count = wasmExports2["ts_language_state_count"];
    Module["_ts_language_abi_version"] = _ts_language_abi_version = wasmExports2["ts_language_abi_version"];
    Module["_ts_language_name"] = _ts_language_name = wasmExports2["ts_language_name"];
    Module["_ts_language_field_count"] = _ts_language_field_count = wasmExports2["ts_language_field_count"];
    Module["_ts_language_next_state"] = _ts_language_next_state = wasmExports2["ts_language_next_state"];
    Module["_ts_language_symbol_name"] = _ts_language_symbol_name = wasmExports2["ts_language_symbol_name"];
    Module["_ts_language_symbol_for_name"] = _ts_language_symbol_for_name = wasmExports2["ts_language_symbol_for_name"];
    Module["_strncmp"] = _strncmp = wasmExports2["strncmp"];
    Module["_strlen"] = _strlen = wasmExports2["strlen"];
    Module["_ts_language_symbol_type"] = _ts_language_symbol_type = wasmExports2["ts_language_symbol_type"];
    Module["_ts_language_field_name_for_id"] = _ts_language_field_name_for_id = wasmExports2["ts_language_field_name_for_id"];
    Module["_ts_lookahead_iterator_new"] = _ts_lookahead_iterator_new = wasmExports2["ts_lookahead_iterator_new"];
    Module["_ts_lookahead_iterator_delete"] = _ts_lookahead_iterator_delete = wasmExports2["ts_lookahead_iterator_delete"];
    Module["_ts_lookahead_iterator_reset_state"] = _ts_lookahead_iterator_reset_state = wasmExports2["ts_lookahead_iterator_reset_state"];
    Module["_ts_lookahead_iterator_reset"] = _ts_lookahead_iterator_reset = wasmExports2["ts_lookahead_iterator_reset"];
    Module["_ts_lookahead_iterator_next"] = _ts_lookahead_iterator_next = wasmExports2["ts_lookahead_iterator_next"];
    Module["_ts_lookahead_iterator_current_symbol"] = _ts_lookahead_iterator_current_symbol = wasmExports2["ts_lookahead_iterator_current_symbol"];
    Module["_ts_point_edit"] = _ts_point_edit = wasmExports2["ts_point_edit"];
    Module["_ts_parser_delete"] = _ts_parser_delete = wasmExports2["ts_parser_delete"];
    Module["_ts_parser_reset"] = _ts_parser_reset = wasmExports2["ts_parser_reset"];
    Module["_ts_parser_set_language"] = _ts_parser_set_language = wasmExports2["ts_parser_set_language"];
    Module["_ts_parser_set_included_ranges"] = _ts_parser_set_included_ranges = wasmExports2["ts_parser_set_included_ranges"];
    Module["_ts_query_new"] = _ts_query_new = wasmExports2["ts_query_new"];
    Module["_ts_query_delete"] = _ts_query_delete = wasmExports2["ts_query_delete"];
    Module["_iswspace"] = _iswspace = wasmExports2["iswspace"];
    Module["_iswalnum"] = _iswalnum = wasmExports2["iswalnum"];
    Module["_ts_query_copy"] = _ts_query_copy = wasmExports2["ts_query_copy"];
    Module["_ts_query_pattern_count"] = _ts_query_pattern_count = wasmExports2["ts_query_pattern_count"];
    Module["_ts_query_capture_count"] = _ts_query_capture_count = wasmExports2["ts_query_capture_count"];
    Module["_ts_query_string_count"] = _ts_query_string_count = wasmExports2["ts_query_string_count"];
    Module["_ts_query_capture_name_for_id"] = _ts_query_capture_name_for_id = wasmExports2["ts_query_capture_name_for_id"];
    Module["_ts_query_capture_quantifier_for_id"] = _ts_query_capture_quantifier_for_id = wasmExports2["ts_query_capture_quantifier_for_id"];
    Module["_ts_query_string_value_for_id"] = _ts_query_string_value_for_id = wasmExports2["ts_query_string_value_for_id"];
    Module["_ts_query_predicates_for_pattern"] = _ts_query_predicates_for_pattern = wasmExports2["ts_query_predicates_for_pattern"];
    Module["_ts_query_start_byte_for_pattern"] = _ts_query_start_byte_for_pattern = wasmExports2["ts_query_start_byte_for_pattern"];
    Module["_ts_query_end_byte_for_pattern"] = _ts_query_end_byte_for_pattern = wasmExports2["ts_query_end_byte_for_pattern"];
    Module["_ts_query_is_pattern_rooted"] = _ts_query_is_pattern_rooted = wasmExports2["ts_query_is_pattern_rooted"];
    Module["_ts_query_is_pattern_non_local"] = _ts_query_is_pattern_non_local = wasmExports2["ts_query_is_pattern_non_local"];
    Module["_ts_query_is_pattern_guaranteed_at_step"] = _ts_query_is_pattern_guaranteed_at_step = wasmExports2["ts_query_is_pattern_guaranteed_at_step"];
    Module["_ts_query_disable_capture"] = _ts_query_disable_capture = wasmExports2["ts_query_disable_capture"];
    Module["_ts_query_disable_pattern"] = _ts_query_disable_pattern = wasmExports2["ts_query_disable_pattern"];
    Module["_ts_tree_copy"] = _ts_tree_copy = wasmExports2["ts_tree_copy"];
    Module["_ts_tree_delete"] = _ts_tree_delete = wasmExports2["ts_tree_delete"];
    Module["_ts_init"] = _ts_init = wasmExports2["ts_init"];
    Module["_ts_parser_new_wasm"] = _ts_parser_new_wasm = wasmExports2["ts_parser_new_wasm"];
    Module["_ts_parser_enable_logger_wasm"] = _ts_parser_enable_logger_wasm = wasmExports2["ts_parser_enable_logger_wasm"];
    Module["_ts_parser_parse_wasm"] = _ts_parser_parse_wasm = wasmExports2["ts_parser_parse_wasm"];
    Module["_ts_parser_included_ranges_wasm"] = _ts_parser_included_ranges_wasm = wasmExports2["ts_parser_included_ranges_wasm"];
    Module["_ts_language_type_is_named_wasm"] = _ts_language_type_is_named_wasm = wasmExports2["ts_language_type_is_named_wasm"];
    Module["_ts_language_type_is_visible_wasm"] = _ts_language_type_is_visible_wasm = wasmExports2["ts_language_type_is_visible_wasm"];
    Module["_ts_language_metadata_wasm"] = _ts_language_metadata_wasm = wasmExports2["ts_language_metadata_wasm"];
    Module["_ts_language_supertypes_wasm"] = _ts_language_supertypes_wasm = wasmExports2["ts_language_supertypes_wasm"];
    Module["_ts_language_subtypes_wasm"] = _ts_language_subtypes_wasm = wasmExports2["ts_language_subtypes_wasm"];
    Module["_ts_tree_root_node_wasm"] = _ts_tree_root_node_wasm = wasmExports2["ts_tree_root_node_wasm"];
    Module["_ts_tree_root_node_with_offset_wasm"] = _ts_tree_root_node_with_offset_wasm = wasmExports2["ts_tree_root_node_with_offset_wasm"];
    Module["_ts_tree_edit_wasm"] = _ts_tree_edit_wasm = wasmExports2["ts_tree_edit_wasm"];
    Module["_ts_tree_included_ranges_wasm"] = _ts_tree_included_ranges_wasm = wasmExports2["ts_tree_included_ranges_wasm"];
    Module["_ts_tree_get_changed_ranges_wasm"] = _ts_tree_get_changed_ranges_wasm = wasmExports2["ts_tree_get_changed_ranges_wasm"];
    Module["_ts_tree_cursor_new_wasm"] = _ts_tree_cursor_new_wasm = wasmExports2["ts_tree_cursor_new_wasm"];
    Module["_ts_tree_cursor_copy_wasm"] = _ts_tree_cursor_copy_wasm = wasmExports2["ts_tree_cursor_copy_wasm"];
    Module["_ts_tree_cursor_delete_wasm"] = _ts_tree_cursor_delete_wasm = wasmExports2["ts_tree_cursor_delete_wasm"];
    Module["_ts_tree_cursor_reset_wasm"] = _ts_tree_cursor_reset_wasm = wasmExports2["ts_tree_cursor_reset_wasm"];
    Module["_ts_tree_cursor_reset_to_wasm"] = _ts_tree_cursor_reset_to_wasm = wasmExports2["ts_tree_cursor_reset_to_wasm"];
    Module["_ts_tree_cursor_goto_first_child_wasm"] = _ts_tree_cursor_goto_first_child_wasm = wasmExports2["ts_tree_cursor_goto_first_child_wasm"];
    Module["_ts_tree_cursor_goto_last_child_wasm"] = _ts_tree_cursor_goto_last_child_wasm = wasmExports2["ts_tree_cursor_goto_last_child_wasm"];
    Module["_ts_tree_cursor_goto_first_child_for_index_wasm"] = _ts_tree_cursor_goto_first_child_for_index_wasm = wasmExports2["ts_tree_cursor_goto_first_child_for_index_wasm"];
    Module["_ts_tree_cursor_goto_first_child_for_position_wasm"] = _ts_tree_cursor_goto_first_child_for_position_wasm = wasmExports2["ts_tree_cursor_goto_first_child_for_position_wasm"];
    Module["_ts_tree_cursor_goto_next_sibling_wasm"] = _ts_tree_cursor_goto_next_sibling_wasm = wasmExports2["ts_tree_cursor_goto_next_sibling_wasm"];
    Module["_ts_tree_cursor_goto_previous_sibling_wasm"] = _ts_tree_cursor_goto_previous_sibling_wasm = wasmExports2["ts_tree_cursor_goto_previous_sibling_wasm"];
    Module["_ts_tree_cursor_goto_descendant_wasm"] = _ts_tree_cursor_goto_descendant_wasm = wasmExports2["ts_tree_cursor_goto_descendant_wasm"];
    Module["_ts_tree_cursor_goto_parent_wasm"] = _ts_tree_cursor_goto_parent_wasm = wasmExports2["ts_tree_cursor_goto_parent_wasm"];
    Module["_ts_tree_cursor_current_node_type_id_wasm"] = _ts_tree_cursor_current_node_type_id_wasm = wasmExports2["ts_tree_cursor_current_node_type_id_wasm"];
    Module["_ts_tree_cursor_current_node_state_id_wasm"] = _ts_tree_cursor_current_node_state_id_wasm = wasmExports2["ts_tree_cursor_current_node_state_id_wasm"];
    Module["_ts_tree_cursor_current_node_is_named_wasm"] = _ts_tree_cursor_current_node_is_named_wasm = wasmExports2["ts_tree_cursor_current_node_is_named_wasm"];
    Module["_ts_tree_cursor_current_node_is_missing_wasm"] = _ts_tree_cursor_current_node_is_missing_wasm = wasmExports2["ts_tree_cursor_current_node_is_missing_wasm"];
    Module["_ts_tree_cursor_current_node_id_wasm"] = _ts_tree_cursor_current_node_id_wasm = wasmExports2["ts_tree_cursor_current_node_id_wasm"];
    Module["_ts_tree_cursor_start_position_wasm"] = _ts_tree_cursor_start_position_wasm = wasmExports2["ts_tree_cursor_start_position_wasm"];
    Module["_ts_tree_cursor_end_position_wasm"] = _ts_tree_cursor_end_position_wasm = wasmExports2["ts_tree_cursor_end_position_wasm"];
    Module["_ts_tree_cursor_start_index_wasm"] = _ts_tree_cursor_start_index_wasm = wasmExports2["ts_tree_cursor_start_index_wasm"];
    Module["_ts_tree_cursor_end_index_wasm"] = _ts_tree_cursor_end_index_wasm = wasmExports2["ts_tree_cursor_end_index_wasm"];
    Module["_ts_tree_cursor_current_field_id_wasm"] = _ts_tree_cursor_current_field_id_wasm = wasmExports2["ts_tree_cursor_current_field_id_wasm"];
    Module["_ts_tree_cursor_current_depth_wasm"] = _ts_tree_cursor_current_depth_wasm = wasmExports2["ts_tree_cursor_current_depth_wasm"];
    Module["_ts_tree_cursor_current_descendant_index_wasm"] = _ts_tree_cursor_current_descendant_index_wasm = wasmExports2["ts_tree_cursor_current_descendant_index_wasm"];
    Module["_ts_tree_cursor_current_node_wasm"] = _ts_tree_cursor_current_node_wasm = wasmExports2["ts_tree_cursor_current_node_wasm"];
    Module["_ts_node_symbol_wasm"] = _ts_node_symbol_wasm = wasmExports2["ts_node_symbol_wasm"];
    Module["_ts_node_field_name_for_child_wasm"] = _ts_node_field_name_for_child_wasm = wasmExports2["ts_node_field_name_for_child_wasm"];
    Module["_ts_node_field_name_for_named_child_wasm"] = _ts_node_field_name_for_named_child_wasm = wasmExports2["ts_node_field_name_for_named_child_wasm"];
    Module["_ts_node_children_by_field_id_wasm"] = _ts_node_children_by_field_id_wasm = wasmExports2["ts_node_children_by_field_id_wasm"];
    Module["_ts_node_first_child_for_byte_wasm"] = _ts_node_first_child_for_byte_wasm = wasmExports2["ts_node_first_child_for_byte_wasm"];
    Module["_ts_node_first_named_child_for_byte_wasm"] = _ts_node_first_named_child_for_byte_wasm = wasmExports2["ts_node_first_named_child_for_byte_wasm"];
    Module["_ts_node_grammar_symbol_wasm"] = _ts_node_grammar_symbol_wasm = wasmExports2["ts_node_grammar_symbol_wasm"];
    Module["_ts_node_child_count_wasm"] = _ts_node_child_count_wasm = wasmExports2["ts_node_child_count_wasm"];
    Module["_ts_node_named_child_count_wasm"] = _ts_node_named_child_count_wasm = wasmExports2["ts_node_named_child_count_wasm"];
    Module["_ts_node_child_wasm"] = _ts_node_child_wasm = wasmExports2["ts_node_child_wasm"];
    Module["_ts_node_named_child_wasm"] = _ts_node_named_child_wasm = wasmExports2["ts_node_named_child_wasm"];
    Module["_ts_node_child_by_field_id_wasm"] = _ts_node_child_by_field_id_wasm = wasmExports2["ts_node_child_by_field_id_wasm"];
    Module["_ts_node_next_sibling_wasm"] = _ts_node_next_sibling_wasm = wasmExports2["ts_node_next_sibling_wasm"];
    Module["_ts_node_prev_sibling_wasm"] = _ts_node_prev_sibling_wasm = wasmExports2["ts_node_prev_sibling_wasm"];
    Module["_ts_node_next_named_sibling_wasm"] = _ts_node_next_named_sibling_wasm = wasmExports2["ts_node_next_named_sibling_wasm"];
    Module["_ts_node_prev_named_sibling_wasm"] = _ts_node_prev_named_sibling_wasm = wasmExports2["ts_node_prev_named_sibling_wasm"];
    Module["_ts_node_descendant_count_wasm"] = _ts_node_descendant_count_wasm = wasmExports2["ts_node_descendant_count_wasm"];
    Module["_ts_node_parent_wasm"] = _ts_node_parent_wasm = wasmExports2["ts_node_parent_wasm"];
    Module["_ts_node_child_with_descendant_wasm"] = _ts_node_child_with_descendant_wasm = wasmExports2["ts_node_child_with_descendant_wasm"];
    Module["_ts_node_descendant_for_index_wasm"] = _ts_node_descendant_for_index_wasm = wasmExports2["ts_node_descendant_for_index_wasm"];
    Module["_ts_node_named_descendant_for_index_wasm"] = _ts_node_named_descendant_for_index_wasm = wasmExports2["ts_node_named_descendant_for_index_wasm"];
    Module["_ts_node_descendant_for_position_wasm"] = _ts_node_descendant_for_position_wasm = wasmExports2["ts_node_descendant_for_position_wasm"];
    Module["_ts_node_named_descendant_for_position_wasm"] = _ts_node_named_descendant_for_position_wasm = wasmExports2["ts_node_named_descendant_for_position_wasm"];
    Module["_ts_node_start_point_wasm"] = _ts_node_start_point_wasm = wasmExports2["ts_node_start_point_wasm"];
    Module["_ts_node_end_point_wasm"] = _ts_node_end_point_wasm = wasmExports2["ts_node_end_point_wasm"];
    Module["_ts_node_start_index_wasm"] = _ts_node_start_index_wasm = wasmExports2["ts_node_start_index_wasm"];
    Module["_ts_node_end_index_wasm"] = _ts_node_end_index_wasm = wasmExports2["ts_node_end_index_wasm"];
    Module["_ts_node_to_string_wasm"] = _ts_node_to_string_wasm = wasmExports2["ts_node_to_string_wasm"];
    Module["_ts_node_children_wasm"] = _ts_node_children_wasm = wasmExports2["ts_node_children_wasm"];
    Module["_ts_node_named_children_wasm"] = _ts_node_named_children_wasm = wasmExports2["ts_node_named_children_wasm"];
    Module["_ts_node_descendants_of_type_wasm"] = _ts_node_descendants_of_type_wasm = wasmExports2["ts_node_descendants_of_type_wasm"];
    Module["_ts_node_is_named_wasm"] = _ts_node_is_named_wasm = wasmExports2["ts_node_is_named_wasm"];
    Module["_ts_node_has_changes_wasm"] = _ts_node_has_changes_wasm = wasmExports2["ts_node_has_changes_wasm"];
    Module["_ts_node_has_error_wasm"] = _ts_node_has_error_wasm = wasmExports2["ts_node_has_error_wasm"];
    Module["_ts_node_is_error_wasm"] = _ts_node_is_error_wasm = wasmExports2["ts_node_is_error_wasm"];
    Module["_ts_node_is_missing_wasm"] = _ts_node_is_missing_wasm = wasmExports2["ts_node_is_missing_wasm"];
    Module["_ts_node_is_extra_wasm"] = _ts_node_is_extra_wasm = wasmExports2["ts_node_is_extra_wasm"];
    Module["_ts_node_parse_state_wasm"] = _ts_node_parse_state_wasm = wasmExports2["ts_node_parse_state_wasm"];
    Module["_ts_node_next_parse_state_wasm"] = _ts_node_next_parse_state_wasm = wasmExports2["ts_node_next_parse_state_wasm"];
    Module["_ts_query_matches_wasm"] = _ts_query_matches_wasm = wasmExports2["ts_query_matches_wasm"];
    Module["_ts_query_captures_wasm"] = _ts_query_captures_wasm = wasmExports2["ts_query_captures_wasm"];
    Module["_memset"] = _memset = wasmExports2["memset"];
    Module["_memcpy"] = _memcpy = wasmExports2["memcpy"];
    Module["_memmove"] = _memmove = wasmExports2["memmove"];
    Module["_iswalpha"] = _iswalpha = wasmExports2["iswalpha"];
    Module["_iswblank"] = _iswblank = wasmExports2["iswblank"];
    Module["_iswdigit"] = _iswdigit = wasmExports2["iswdigit"];
    Module["_iswlower"] = _iswlower = wasmExports2["iswlower"];
    Module["_iswpunct"] = _iswpunct = wasmExports2["iswpunct"];
    Module["_iswupper"] = _iswupper = wasmExports2["iswupper"];
    Module["_iswxdigit"] = _iswxdigit = wasmExports2["iswxdigit"];
    Module["_memchr"] = _memchr = wasmExports2["memchr"];
    Module["_strcmp"] = _strcmp = wasmExports2["strcmp"];
    Module["_strncat"] = _strncat = wasmExports2["strncat"];
    Module["_strncpy"] = _strncpy = wasmExports2["strncpy"];
    Module["_towlower"] = _towlower = wasmExports2["towlower"];
    Module["_towupper"] = _towupper = wasmExports2["towupper"];
    _setThrew = wasmExports2["setThrew"];
    __emscripten_stack_restore = wasmExports2["_emscripten_stack_restore"];
    __emscripten_stack_alloc = wasmExports2["_emscripten_stack_alloc"];
    _emscripten_stack_get_current = wasmExports2["emscripten_stack_get_current"];
    ___wasm_apply_data_relocs = wasmExports2["__wasm_apply_data_relocs"];
  }
  __name(assignWasmExports, "assignWasmExports");
  var wasmImports = {
    /** @export */
    __heap_base: ___heap_base,
    /** @export */
    __indirect_function_table: wasmTable,
    /** @export */
    __memory_base: ___memory_base,
    /** @export */
    __stack_high: ___stack_high,
    /** @export */
    __stack_low: ___stack_low,
    /** @export */
    __stack_pointer: ___stack_pointer,
    /** @export */
    __table_base: ___table_base,
    /** @export */
    _abort_js: __abort_js,
    /** @export */
    emscripten_resize_heap: _emscripten_resize_heap,
    /** @export */
    fd_close: _fd_close,
    /** @export */
    fd_seek: _fd_seek,
    /** @export */
    fd_write: _fd_write,
    /** @export */
    memory: wasmMemory,
    /** @export */
    tree_sitter_log_callback: _tree_sitter_log_callback,
    /** @export */
    tree_sitter_parse_callback: _tree_sitter_parse_callback,
    /** @export */
    tree_sitter_progress_callback: _tree_sitter_progress_callback,
    /** @export */
    tree_sitter_query_progress_callback: _tree_sitter_query_progress_callback
  };
  function callMain(args2 = []) {
    var entryFunction = resolveGlobalSymbol("main").sym;
    if (!entryFunction) return;
    args2.unshift(thisProgram);
    var argc = args2.length;
    var argv = stackAlloc((argc + 1) * 4);
    var argv_ptr = argv;
    args2.forEach((arg) => {
      LE_HEAP_STORE_U32((argv_ptr >> 2) * 4, stringToUTF8OnStack(arg));
      argv_ptr += 4;
    });
    LE_HEAP_STORE_U32((argv_ptr >> 2) * 4, 0);
    try {
      var ret = entryFunction(argc, argv);
      exitJS(
        ret,
        /* implicit = */
        true
      );
      return ret;
    } catch (e) {
      return handleException(e);
    }
  }
  __name(callMain, "callMain");
  function run(args2 = arguments_) {
    if (runDependencies > 0) {
      dependenciesFulfilled = run;
      return;
    }
    preRun();
    if (runDependencies > 0) {
      dependenciesFulfilled = run;
      return;
    }
    function doRun() {
      Module["calledRun"] = true;
      if (ABORT) return;
      initRuntime();
      preMain();
      readyPromiseResolve?.(Module);
      Module["onRuntimeInitialized"]?.();
      var noInitialRun = Module["noInitialRun"] || false;
      if (!noInitialRun) callMain(args2);
      postRun();
    }
    __name(doRun, "doRun");
    if (Module["setStatus"]) {
      Module["setStatus"]("Running...");
      setTimeout(() => {
        setTimeout(() => Module["setStatus"](""), 1);
        doRun();
      }, 1);
    } else {
      doRun();
    }
  }
  __name(run, "run");
  var wasmExports;
  wasmExports = await createWasm();
  run();
  if (runtimeInitialized) {
    moduleRtn = Module;
  } else {
    moduleRtn = new Promise((resolve3, reject) => {
      readyPromiseResolve = resolve3;
      readyPromiseReject = reject;
    });
  }
  return moduleRtn;
}
__name(Module22, "Module");
var web_tree_sitter_default = Module22;
var Module32 = null;
async function initializeBinding(moduleOptions) {
  return Module32 ??= await web_tree_sitter_default(moduleOptions);
}
__name(initializeBinding, "initializeBinding");
function checkModule() {
  return !!Module32;
}
__name(checkModule, "checkModule");
var TRANSFER_BUFFER;
var LANGUAGE_VERSION;
var MIN_COMPATIBLE_VERSION;
var finalizer4 = newFinalizer((addresses) => {
  C._ts_parser_delete(addresses[0]);
  C._free(addresses[1]);
});
var Parser2 = class {
  static {
    __name(this, "Parser");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  [1] = 0;
  // Internal handle for Wasm
  /** @internal */
  logCallback = null;
  /** The parser's current language. */
  language = null;
  /**
   * This must always be called before creating a Parser.
   *
   * You can optionally pass in options to configure the Wasm module, the most common
   * one being `locateFile` to help the module find the `.wasm` file.
   */
  static async init(moduleOptions) {
    setModule(await initializeBinding(moduleOptions));
    TRANSFER_BUFFER = C._ts_init();
    LANGUAGE_VERSION = C.getValue(TRANSFER_BUFFER, "i32");
    MIN_COMPATIBLE_VERSION = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
  }
  /**
   * Create a new parser.
   */
  constructor() {
    this.initialize();
    finalizer4?.register(this, [this[0], this[1]], this);
  }
  /** @internal */
  initialize() {
    if (!checkModule()) {
      throw new Error("cannot construct a Parser before calling `init()`");
    }
    C._ts_parser_new_wasm();
    this[0] = C.getValue(TRANSFER_BUFFER, "i32");
    this[1] = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
  }
  /** Delete the parser, freeing its resources. */
  delete() {
    finalizer4?.unregister(this);
    C._ts_parser_delete(this[0]);
    C._free(this[1]);
    this[0] = 0;
    this[1] = 0;
  }
  /**
   * Set the language that the parser should use for parsing.
   *
   * If the language was not successfully assigned, an error will be thrown.
   * This happens if the language was generated with an incompatible
   * version of the Tree-sitter CLI. Check the language's version using
   * {@link Language#version} and compare it to this library's
   * {@link LANGUAGE_VERSION} and {@link MIN_COMPATIBLE_VERSION} constants.
   */
  setLanguage(language) {
    let address;
    if (!language) {
      address = 0;
      this.language = null;
    } else if (language.constructor === Language) {
      address = language[0];
      const version = C._ts_language_abi_version(address);
      if (version < MIN_COMPATIBLE_VERSION || LANGUAGE_VERSION < version) {
        throw new Error(
          `Incompatible language version ${version}. Compatibility range ${MIN_COMPATIBLE_VERSION} through ${LANGUAGE_VERSION}.`
        );
      }
      this.language = language;
    } else {
      throw new Error("Argument must be a Language");
    }
    C._ts_parser_set_language(this[0], address);
    return this;
  }
  /**
   * Parse a slice of UTF8 text.
   *
   * @param {string | ParseCallback} callback - The UTF8-encoded text to parse or a callback function.
   *
   * @param {Tree | null} [oldTree] - A previous syntax tree parsed from the same document. If the text of the
   *   document has changed since `oldTree` was created, then you must edit `oldTree` to match
   *   the new text using {@link Tree#edit}.
   *
   * @param {ParseOptions} [options] - Options for parsing the text.
   *  This can be used to set the included ranges, or a progress callback.
   *
   * @returns {Tree | null} A {@link Tree} if parsing succeeded, or `null` if:
   *  - The parser has not yet had a language assigned with {@link Parser#setLanguage}.
   *  - The progress callback returned true.
   */
  parse(callback, oldTree, options) {
    if (typeof callback === "string") {
      C.currentParseCallback = (index) => callback.slice(index);
    } else if (typeof callback === "function") {
      C.currentParseCallback = callback;
    } else {
      throw new Error("Argument must be a string or a function");
    }
    if (options?.progressCallback) {
      C.currentProgressCallback = options.progressCallback;
    } else {
      C.currentProgressCallback = null;
    }
    if (this.logCallback) {
      C.currentLogCallback = this.logCallback;
      C._ts_parser_enable_logger_wasm(this[0], 1);
    } else {
      C.currentLogCallback = null;
      C._ts_parser_enable_logger_wasm(this[0], 0);
    }
    let rangeCount = 0;
    let rangeAddress = 0;
    if (options?.includedRanges) {
      rangeCount = options.includedRanges.length;
      rangeAddress = C._calloc(rangeCount, SIZE_OF_RANGE);
      let address = rangeAddress;
      for (let i2 = 0; i2 < rangeCount; i2++) {
        marshalRange(address, options.includedRanges[i2]);
        address += SIZE_OF_RANGE;
      }
    }
    const treeAddress = C._ts_parser_parse_wasm(
      this[0],
      this[1],
      oldTree ? oldTree[0] : 0,
      rangeAddress,
      rangeCount
    );
    if (!treeAddress) {
      C.currentParseCallback = null;
      C.currentLogCallback = null;
      C.currentProgressCallback = null;
      return null;
    }
    if (!this.language) {
      throw new Error("Parser must have a language to parse");
    }
    const result = new Tree(INTERNAL, treeAddress, this.language, C.currentParseCallback);
    C.currentParseCallback = null;
    C.currentLogCallback = null;
    C.currentProgressCallback = null;
    return result;
  }
  /**
   * Instruct the parser to start the next parse from the beginning.
   *
   * If the parser previously failed because of a callback, 
   * then by default, it will resume where it left off on the
   * next call to {@link Parser#parse} or other parsing functions.
   * If you don't want to resume, and instead intend to use this parser to
   * parse some other document, you must call `reset` first.
   */
  reset() {
    C._ts_parser_reset(this[0]);
  }
  /** Get the ranges of text that the parser will include when parsing. */
  getIncludedRanges() {
    C._ts_parser_included_ranges_wasm(this[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = unmarshalRange(address);
        address += SIZE_OF_RANGE;
      }
      C._free(buffer);
    }
    return result;
  }
  /** Set the logging callback that a parser should use during parsing. */
  setLogger(callback) {
    if (!callback) {
      this.logCallback = null;
    } else if (typeof callback !== "function") {
      throw new Error("Logger callback must be a function");
    } else {
      this.logCallback = callback;
    }
    return this;
  }
  /** Get the parser's current logger. */
  getLogger() {
    return this.logCallback;
  }
};
var PREDICATE_STEP_TYPE_CAPTURE = 1;
var PREDICATE_STEP_TYPE_STRING = 2;
var QUERY_WORD_REGEX = /[\w-]+/g;
var CaptureQuantifier = {
  Zero: 0,
  ZeroOrOne: 1,
  ZeroOrMore: 2,
  One: 3,
  OneOrMore: 4
};
var isCaptureStep = /* @__PURE__ */ __name((step) => step.type === "capture", "isCaptureStep");
var isStringStep = /* @__PURE__ */ __name((step) => step.type === "string", "isStringStep");
var QueryErrorKind = {
  Syntax: 1,
  NodeName: 2,
  FieldName: 3,
  CaptureName: 4,
  PatternStructure: 5
};
var QueryError = class _QueryError extends Error {
  constructor(kind, info2, index, length) {
    super(_QueryError.formatMessage(kind, info2));
    this.kind = kind;
    this.info = info2;
    this.index = index;
    this.length = length;
    this.name = "QueryError";
  }
  kind;
  info;
  index;
  length;
  static {
    __name(this, "QueryError");
  }
  /** Formats an error message based on the error kind and info */
  static formatMessage(kind, info2) {
    switch (kind) {
      case QueryErrorKind.NodeName:
        return `Bad node name '${info2.word}'`;
      case QueryErrorKind.FieldName:
        return `Bad field name '${info2.word}'`;
      case QueryErrorKind.CaptureName:
        return `Bad capture name @${info2.word}`;
      case QueryErrorKind.PatternStructure:
        return `Bad pattern structure at offset ${info2.suffix}`;
      case QueryErrorKind.Syntax:
        return `Bad syntax at offset ${info2.suffix}`;
    }
  }
};
function parseAnyPredicate(steps2, index, operator, textPredicates) {
  if (steps2.length !== 3) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected 2, got ${steps2.length - 1}`
    );
  }
  if (!isCaptureStep(steps2[1])) {
    throw new Error(
      `First argument of \`#${operator}\` predicate must be a capture. Got "${steps2[1].value}"`
    );
  }
  const isPositive = operator === "eq?" || operator === "any-eq?";
  const matchAll = !operator.startsWith("any-");
  if (isCaptureStep(steps2[2])) {
    const captureName1 = steps2[1].name;
    const captureName2 = steps2[2].name;
    textPredicates[index].push((captures) => {
      const nodes1 = [];
      const nodes2 = [];
      for (const c of captures) {
        if (c.name === captureName1) nodes1.push(c.node);
        if (c.name === captureName2) nodes2.push(c.node);
      }
      const compare = /* @__PURE__ */ __name((n1, n2, positive) => {
        return positive ? n1.text === n2.text : n1.text !== n2.text;
      }, "compare");
      return matchAll ? nodes1.every((n1) => nodes2.some((n2) => compare(n1, n2, isPositive))) : nodes1.some((n1) => nodes2.some((n2) => compare(n1, n2, isPositive)));
    });
  } else {
    const captureName = steps2[1].name;
    const stringValue2 = steps2[2].value;
    const matches = /* @__PURE__ */ __name((n) => n.text === stringValue2, "matches");
    const doesNotMatch = /* @__PURE__ */ __name((n) => n.text !== stringValue2, "doesNotMatch");
    textPredicates[index].push((captures) => {
      const nodes = [];
      for (const c of captures) {
        if (c.name === captureName) nodes.push(c.node);
      }
      const test = isPositive ? matches : doesNotMatch;
      return matchAll ? nodes.every(test) : nodes.some(test);
    });
  }
}
__name(parseAnyPredicate, "parseAnyPredicate");
function parseMatchPredicate(steps2, index, operator, textPredicates) {
  if (steps2.length !== 3) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected 2, got ${steps2.length - 1}.`
    );
  }
  if (steps2[1].type !== "capture") {
    throw new Error(
      `First argument of \`#${operator}\` predicate must be a capture. Got "${steps2[1].value}".`
    );
  }
  if (steps2[2].type !== "string") {
    throw new Error(
      `Second argument of \`#${operator}\` predicate must be a string. Got @${steps2[2].name}.`
    );
  }
  const isPositive = operator === "match?" || operator === "any-match?";
  const matchAll = !operator.startsWith("any-");
  const captureName = steps2[1].name;
  const regex = new RegExp(steps2[2].value);
  textPredicates[index].push((captures) => {
    const nodes = [];
    for (const c of captures) {
      if (c.name === captureName) nodes.push(c.node.text);
    }
    const test = /* @__PURE__ */ __name((text, positive) => {
      return positive ? regex.test(text) : !regex.test(text);
    }, "test");
    if (nodes.length === 0) return !isPositive;
    return matchAll ? nodes.every((text) => test(text, isPositive)) : nodes.some((text) => test(text, isPositive));
  });
}
__name(parseMatchPredicate, "parseMatchPredicate");
function parseAnyOfPredicate(steps2, index, operator, textPredicates) {
  if (steps2.length < 2) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected at least 1. Got ${steps2.length - 1}.`
    );
  }
  if (steps2[1].type !== "capture") {
    throw new Error(
      `First argument of \`#${operator}\` predicate must be a capture. Got "${steps2[1].value}".`
    );
  }
  const isPositive = operator === "any-of?";
  const captureName = steps2[1].name;
  const stringSteps = steps2.slice(2);
  if (!stringSteps.every(isStringStep)) {
    throw new Error(
      `Arguments to \`#${operator}\` predicate must be strings.".`
    );
  }
  const values = stringSteps.map((s) => s.value);
  textPredicates[index].push((captures) => {
    const nodes = [];
    for (const c of captures) {
      if (c.name === captureName) nodes.push(c.node.text);
    }
    if (nodes.length === 0) return !isPositive;
    return nodes.every((text) => values.includes(text)) === isPositive;
  });
}
__name(parseAnyOfPredicate, "parseAnyOfPredicate");
function parseIsPredicate(steps2, index, operator, assertedProperties, refutedProperties) {
  if (steps2.length < 2 || steps2.length > 3) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected 1 or 2. Got ${steps2.length - 1}.`
    );
  }
  if (!steps2.every(isStringStep)) {
    throw new Error(
      `Arguments to \`#${operator}\` predicate must be strings.".`
    );
  }
  const properties = operator === "is?" ? assertedProperties : refutedProperties;
  if (!properties[index]) properties[index] = {};
  properties[index][steps2[1].value] = steps2[2]?.value ?? null;
}
__name(parseIsPredicate, "parseIsPredicate");
function parseSetDirective(steps2, index, setProperties) {
  if (steps2.length < 2 || steps2.length > 3) {
    throw new Error(`Wrong number of arguments to \`#set!\` predicate. Expected 1 or 2. Got ${steps2.length - 1}.`);
  }
  if (!steps2.every(isStringStep)) {
    throw new Error(`Arguments to \`#set!\` predicate must be strings.".`);
  }
  if (!setProperties[index]) setProperties[index] = {};
  setProperties[index][steps2[1].value] = steps2[2]?.value ?? null;
}
__name(parseSetDirective, "parseSetDirective");
function parsePattern(index, stepType, stepValueId, captureNames, stringValues, steps2, textPredicates, predicates, setProperties, assertedProperties, refutedProperties) {
  if (stepType === PREDICATE_STEP_TYPE_CAPTURE) {
    const name2 = captureNames[stepValueId];
    steps2.push({ type: "capture", name: name2 });
  } else if (stepType === PREDICATE_STEP_TYPE_STRING) {
    steps2.push({ type: "string", value: stringValues[stepValueId] });
  } else if (steps2.length > 0) {
    if (steps2[0].type !== "string") {
      throw new Error("Predicates must begin with a literal value");
    }
    const operator = steps2[0].value;
    switch (operator) {
      case "any-not-eq?":
      case "not-eq?":
      case "any-eq?":
      case "eq?":
        parseAnyPredicate(steps2, index, operator, textPredicates);
        break;
      case "any-not-match?":
      case "not-match?":
      case "any-match?":
      case "match?":
        parseMatchPredicate(steps2, index, operator, textPredicates);
        break;
      case "not-any-of?":
      case "any-of?":
        parseAnyOfPredicate(steps2, index, operator, textPredicates);
        break;
      case "is?":
      case "is-not?":
        parseIsPredicate(steps2, index, operator, assertedProperties, refutedProperties);
        break;
      case "set!":
        parseSetDirective(steps2, index, setProperties);
        break;
      default:
        predicates[index].push({ operator, operands: steps2.slice(1) });
    }
    steps2.length = 0;
  }
}
__name(parsePattern, "parsePattern");
function indexForByteOffset(source, byteOffset) {
  return new TextEncoder().encodeInto(source, new Uint8Array(byteOffset)).read;
}
__name(indexForByteOffset, "indexForByteOffset");
var finalizer5 = newFinalizer((address) => {
  C._ts_query_delete(address);
});
var Query = class {
  static {
    __name(this, "Query");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  exceededMatchLimit;
  /** @internal */
  textPredicates;
  /** @internal */
  source;
  /** The names of the captures used in the query. */
  captureNames;
  /** The quantifiers of the captures used in the query. */
  captureQuantifiers;
  /**
   * The other user-defined predicates associated with the given index.
   *
   * This includes predicates with operators other than:
   * - `match?`
   * - `eq?` and `not-eq?`
   * - `any-of?` and `not-any-of?`
   * - `is?` and `is-not?`
   * - `set!`
   */
  predicates;
  /** The properties for predicates with the operator `set!`. */
  setProperties;
  /** The properties for predicates with the operator `is?`. */
  assertedProperties;
  /** The properties for predicates with the operator `is-not?`. */
  refutedProperties;
  /** The maximum number of in-progress matches for this cursor. */
  matchLimit;
  /**
   * Create a new query from a string containing one or more S-expression
   * patterns.
   *
   * The query is associated with a particular language, and can only be run
   * on syntax nodes parsed with that language. References to Queries can be
   * shared between multiple threads.
   *
   * @link {@see https://tree-sitter.github.io/tree-sitter/using-parsers/queries}
   */
  constructor(language, source) {
    const sourceLength = C.lengthBytesUTF8(source);
    const sourceAddress = C._malloc(sourceLength + 1);
    C.stringToUTF8(source, sourceAddress, sourceLength + 1);
    const address = C._ts_query_new(
      language[0],
      sourceAddress,
      sourceLength,
      TRANSFER_BUFFER,
      TRANSFER_BUFFER + SIZE_OF_INT
    );
    if (!address) {
      const errorId = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
      const errorByte = C.getValue(TRANSFER_BUFFER, "i32");
      const errorIndex = C.UTF8ToString(sourceAddress, errorByte).length;
      const suffix = source.slice(errorIndex, errorIndex + 100).split("\n")[0];
      const word = suffix.match(QUERY_WORD_REGEX)?.[0] ?? "";
      C._free(sourceAddress);
      switch (errorId) {
        case QueryErrorKind.Syntax:
          throw new QueryError(QueryErrorKind.Syntax, { suffix: `${errorIndex}: '${suffix}'...` }, errorIndex, 0);
        case QueryErrorKind.NodeName:
          throw new QueryError(errorId, { word }, errorIndex, word.length);
        case QueryErrorKind.FieldName:
          throw new QueryError(errorId, { word }, errorIndex, word.length);
        case QueryErrorKind.CaptureName:
          throw new QueryError(errorId, { word }, errorIndex, word.length);
        case QueryErrorKind.PatternStructure:
          throw new QueryError(errorId, { suffix: `${errorIndex}: '${suffix}'...` }, errorIndex, 0);
      }
    }
    const stringCount = C._ts_query_string_count(address);
    const captureCount = C._ts_query_capture_count(address);
    const patternCount = C._ts_query_pattern_count(address);
    const captureNames = new Array(captureCount);
    const captureQuantifiers = new Array(patternCount);
    const stringValues = new Array(stringCount);
    for (let i2 = 0; i2 < captureCount; i2++) {
      const nameAddress = C._ts_query_capture_name_for_id(
        address,
        i2,
        TRANSFER_BUFFER
      );
      const nameLength = C.getValue(TRANSFER_BUFFER, "i32");
      captureNames[i2] = C.UTF8ToString(nameAddress, nameLength);
    }
    for (let i2 = 0; i2 < patternCount; i2++) {
      const captureQuantifiersArray = new Array(captureCount);
      for (let j = 0; j < captureCount; j++) {
        const quantifier = C._ts_query_capture_quantifier_for_id(address, i2, j);
        captureQuantifiersArray[j] = quantifier;
      }
      captureQuantifiers[i2] = captureQuantifiersArray;
    }
    for (let i2 = 0; i2 < stringCount; i2++) {
      const valueAddress = C._ts_query_string_value_for_id(
        address,
        i2,
        TRANSFER_BUFFER
      );
      const nameLength = C.getValue(TRANSFER_BUFFER, "i32");
      stringValues[i2] = C.UTF8ToString(valueAddress, nameLength);
    }
    const setProperties = new Array(patternCount);
    const assertedProperties = new Array(patternCount);
    const refutedProperties = new Array(patternCount);
    const predicates = new Array(patternCount);
    const textPredicates = new Array(patternCount);
    for (let i2 = 0; i2 < patternCount; i2++) {
      const predicatesAddress = C._ts_query_predicates_for_pattern(address, i2, TRANSFER_BUFFER);
      const stepCount = C.getValue(TRANSFER_BUFFER, "i32");
      predicates[i2] = [];
      textPredicates[i2] = [];
      const steps2 = new Array();
      let stepAddress = predicatesAddress;
      for (let j = 0; j < stepCount; j++) {
        const stepType = C.getValue(stepAddress, "i32");
        stepAddress += SIZE_OF_INT;
        const stepValueId = C.getValue(stepAddress, "i32");
        stepAddress += SIZE_OF_INT;
        parsePattern(
          i2,
          stepType,
          stepValueId,
          captureNames,
          stringValues,
          steps2,
          textPredicates,
          predicates,
          setProperties,
          assertedProperties,
          refutedProperties
        );
      }
      Object.freeze(textPredicates[i2]);
      Object.freeze(predicates[i2]);
      Object.freeze(setProperties[i2]);
      Object.freeze(assertedProperties[i2]);
      Object.freeze(refutedProperties[i2]);
    }
    C._free(sourceAddress);
    this[0] = address;
    this.captureNames = captureNames;
    this.captureQuantifiers = captureQuantifiers;
    this.textPredicates = textPredicates;
    this.source = source;
    this.predicates = predicates;
    this.setProperties = setProperties;
    this.assertedProperties = assertedProperties;
    this.refutedProperties = refutedProperties;
    this.exceededMatchLimit = false;
    finalizer5?.register(this, address, this);
  }
  /** Delete the query, freeing its resources. */
  delete() {
    finalizer5?.unregister(this);
    C._ts_query_delete(this[0]);
    this[0] = 0;
  }
  /**
   * Iterate over all of the matches in the order that they were found.
   *
   * Each match contains the index of the pattern that matched, and a list of
   * captures. Because multiple patterns can match the same set of nodes,
   * one match may contain captures that appear *before* some of the
   * captures from a previous match.
   *
   * @param {Node} node - The node to execute the query on.
   *
   * @param {QueryOptions} options - Options for query execution.
   */
  matches(node, options = {}) {
    const startPosition = options.startPosition ?? ZERO_POINT;
    const endPosition = options.endPosition ?? ZERO_POINT;
    const startIndex = options.startIndex ?? 0;
    const endIndex2 = options.endIndex ?? 0;
    const startContainingPosition = options.startContainingPosition ?? ZERO_POINT;
    const endContainingPosition = options.endContainingPosition ?? ZERO_POINT;
    const startContainingIndex = options.startContainingIndex ?? 0;
    const endContainingIndex = options.endContainingIndex ?? 0;
    const matchLimit = options.matchLimit ?? 4294967295;
    const maxStartDepth = options.maxStartDepth ?? 4294967295;
    const progressCallback = options.progressCallback;
    if (typeof matchLimit !== "number") {
      throw new Error("Arguments must be numbers");
    }
    this.matchLimit = matchLimit;
    if (endIndex2 !== 0 && startIndex > endIndex2) {
      throw new Error("`startIndex` cannot be greater than `endIndex`");
    }
    if (endPosition !== ZERO_POINT && (startPosition.row > endPosition.row || startPosition.row === endPosition.row && startPosition.column > endPosition.column)) {
      throw new Error("`startPosition` cannot be greater than `endPosition`");
    }
    if (endContainingIndex !== 0 && startContainingIndex > endContainingIndex) {
      throw new Error("`startContainingIndex` cannot be greater than `endContainingIndex`");
    }
    if (endContainingPosition !== ZERO_POINT && (startContainingPosition.row > endContainingPosition.row || startContainingPosition.row === endContainingPosition.row && startContainingPosition.column > endContainingPosition.column)) {
      throw new Error("`startContainingPosition` cannot be greater than `endContainingPosition`");
    }
    if (progressCallback) {
      C.currentQueryProgressCallback = progressCallback;
    }
    marshalNode(node);
    C._ts_query_matches_wasm(
      this[0],
      node.tree[0],
      startPosition.row,
      startPosition.column,
      endPosition.row,
      endPosition.column,
      startIndex,
      endIndex2,
      startContainingPosition.row,
      startContainingPosition.column,
      endContainingPosition.row,
      endContainingPosition.column,
      startContainingIndex,
      endContainingIndex,
      matchLimit,
      maxStartDepth
    );
    const rawCount = C.getValue(TRANSFER_BUFFER, "i32");
    const startAddress = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const didExceedMatchLimit = C.getValue(TRANSFER_BUFFER + 2 * SIZE_OF_INT, "i32");
    const result = new Array(rawCount);
    this.exceededMatchLimit = Boolean(didExceedMatchLimit);
    let filteredCount = 0;
    let address = startAddress;
    for (let i2 = 0; i2 < rawCount; i2++) {
      const patternIndex = C.getValue(address, "i32");
      address += SIZE_OF_INT;
      const captureCount = C.getValue(address, "i32");
      address += SIZE_OF_INT;
      const captures = new Array(captureCount);
      address = unmarshalCaptures(this, node.tree, address, patternIndex, captures);
      if (this.textPredicates[patternIndex].every((p) => p(captures))) {
        result[filteredCount] = { patternIndex, captures };
        const setProperties = this.setProperties[patternIndex];
        result[filteredCount].setProperties = setProperties;
        const assertedProperties = this.assertedProperties[patternIndex];
        result[filteredCount].assertedProperties = assertedProperties;
        const refutedProperties = this.refutedProperties[patternIndex];
        result[filteredCount].refutedProperties = refutedProperties;
        filteredCount++;
      }
    }
    result.length = filteredCount;
    C._free(startAddress);
    C.currentQueryProgressCallback = null;
    return result;
  }
  /**
   * Iterate over all of the individual captures in the order that they
   * appear.
   *
   * This is useful if you don't care about which pattern matched, and just
   * want a single, ordered sequence of captures.
   *
   * @param {Node} node - The node to execute the query on.
   *
   * @param {QueryOptions} options - Options for query execution.
   */
  captures(node, options = {}) {
    const startPosition = options.startPosition ?? ZERO_POINT;
    const endPosition = options.endPosition ?? ZERO_POINT;
    const startIndex = options.startIndex ?? 0;
    const endIndex2 = options.endIndex ?? 0;
    const startContainingPosition = options.startContainingPosition ?? ZERO_POINT;
    const endContainingPosition = options.endContainingPosition ?? ZERO_POINT;
    const startContainingIndex = options.startContainingIndex ?? 0;
    const endContainingIndex = options.endContainingIndex ?? 0;
    const matchLimit = options.matchLimit ?? 4294967295;
    const maxStartDepth = options.maxStartDepth ?? 4294967295;
    const progressCallback = options.progressCallback;
    if (typeof matchLimit !== "number") {
      throw new Error("Arguments must be numbers");
    }
    this.matchLimit = matchLimit;
    if (endIndex2 !== 0 && startIndex > endIndex2) {
      throw new Error("`startIndex` cannot be greater than `endIndex`");
    }
    if (endPosition !== ZERO_POINT && (startPosition.row > endPosition.row || startPosition.row === endPosition.row && startPosition.column > endPosition.column)) {
      throw new Error("`startPosition` cannot be greater than `endPosition`");
    }
    if (endContainingIndex !== 0 && startContainingIndex > endContainingIndex) {
      throw new Error("`startContainingIndex` cannot be greater than `endContainingIndex`");
    }
    if (endContainingPosition !== ZERO_POINT && (startContainingPosition.row > endContainingPosition.row || startContainingPosition.row === endContainingPosition.row && startContainingPosition.column > endContainingPosition.column)) {
      throw new Error("`startContainingPosition` cannot be greater than `endContainingPosition`");
    }
    if (progressCallback) {
      C.currentQueryProgressCallback = progressCallback;
    }
    marshalNode(node);
    C._ts_query_captures_wasm(
      this[0],
      node.tree[0],
      startPosition.row,
      startPosition.column,
      endPosition.row,
      endPosition.column,
      startIndex,
      endIndex2,
      startContainingPosition.row,
      startContainingPosition.column,
      endContainingPosition.row,
      endContainingPosition.column,
      startContainingIndex,
      endContainingIndex,
      matchLimit,
      maxStartDepth
    );
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const startAddress = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const didExceedMatchLimit = C.getValue(TRANSFER_BUFFER + 2 * SIZE_OF_INT, "i32");
    const result = new Array();
    this.exceededMatchLimit = Boolean(didExceedMatchLimit);
    const captures = new Array();
    let address = startAddress;
    for (let i2 = 0; i2 < count; i2++) {
      const patternIndex = C.getValue(address, "i32");
      address += SIZE_OF_INT;
      const captureCount = C.getValue(address, "i32");
      address += SIZE_OF_INT;
      const captureIndex = C.getValue(address, "i32");
      address += SIZE_OF_INT;
      captures.length = captureCount;
      address = unmarshalCaptures(this, node.tree, address, patternIndex, captures);
      if (this.textPredicates[patternIndex].every((p) => p(captures))) {
        const capture = captures[captureIndex];
        const setProperties = this.setProperties[patternIndex];
        capture.setProperties = setProperties;
        const assertedProperties = this.assertedProperties[patternIndex];
        capture.assertedProperties = assertedProperties;
        const refutedProperties = this.refutedProperties[patternIndex];
        capture.refutedProperties = refutedProperties;
        result.push(capture);
      }
    }
    C._free(startAddress);
    C.currentQueryProgressCallback = null;
    return result;
  }
  /** Get the predicates for a given pattern. */
  predicatesForPattern(patternIndex) {
    return this.predicates[patternIndex];
  }
  /**
   * Disable a certain capture within a query.
   *
   * This prevents the capture from being returned in matches, and also
   * avoids any resource usage associated with recording the capture.
   */
  disableCapture(captureName) {
    const captureNameLength = C.lengthBytesUTF8(captureName);
    const captureNameAddress = C._malloc(captureNameLength + 1);
    C.stringToUTF8(captureName, captureNameAddress, captureNameLength + 1);
    C._ts_query_disable_capture(this[0], captureNameAddress, captureNameLength);
    C._free(captureNameAddress);
  }
  /**
   * Disable a certain pattern within a query.
   *
   * This prevents the pattern from matching, and also avoids any resource
   * usage associated with the pattern. This throws an error if the pattern
   * index is out of bounds.
   */
  disablePattern(patternIndex) {
    if (patternIndex >= this.predicates.length) {
      throw new Error(
        `Pattern index is ${patternIndex} but the pattern count is ${this.predicates.length}`
      );
    }
    C._ts_query_disable_pattern(this[0], patternIndex);
  }
  /**
   * Check if, on its last execution, this cursor exceeded its maximum number
   * of in-progress matches.
   */
  didExceedMatchLimit() {
    return this.exceededMatchLimit;
  }
  /** Get the index where the given pattern starts in the query's source. */
  startIndexForPattern(patternIndex) {
    if (patternIndex >= this.predicates.length) {
      throw new Error(
        `Pattern index is ${patternIndex} but the pattern count is ${this.predicates.length}`
      );
    }
    const byteOffset = C._ts_query_start_byte_for_pattern(this[0], patternIndex);
    return indexForByteOffset(this.source, byteOffset);
  }
  /** Get the index where the given pattern ends in the query's source. */
  endIndexForPattern(patternIndex) {
    if (patternIndex >= this.predicates.length) {
      throw new Error(
        `Pattern index is ${patternIndex} but the pattern count is ${this.predicates.length}`
      );
    }
    const byteOffset = C._ts_query_end_byte_for_pattern(this[0], patternIndex);
    return indexForByteOffset(this.source, byteOffset);
  }
  /** Get the number of patterns in the query. */
  patternCount() {
    return C._ts_query_pattern_count(this[0]);
  }
  /** Get the index for a given capture name. */
  captureIndexForName(captureName) {
    return this.captureNames.indexOf(captureName);
  }
  /** Check if a given pattern within a query has a single root node. */
  isPatternRooted(patternIndex) {
    return C._ts_query_is_pattern_rooted(this[0], patternIndex) === 1;
  }
  /** Check if a given pattern within a query has a single root node. */
  isPatternNonLocal(patternIndex) {
    return C._ts_query_is_pattern_non_local(this[0], patternIndex) === 1;
  }
  /**
   * Check if the step at the given index in the query's source is 'definite'.
   *
   * A query step is 'definite' if its parent pattern will be guaranteed to
   * match successfully once it reaches the step.
   */
  isPatternGuaranteedAtStep(index) {
    const byteOffset = C.lengthBytesUTF8(this.source.slice(0, index));
    return C._ts_query_is_pattern_guaranteed_at_step(this[0], byteOffset) === 1;
  }
};

// ../pi/call-analysis/unknown.ts
function utf8Range(text, start3, end) {
  const first = Buffer.byteLength(text.slice(0, start3));
  return [first, first + Buffer.byteLength(text.slice(start3, end))];
}

// ../pi/call-analysis/shell/arithmetic.ts
function readsValue(text) {
  return /[A-Za-z$]/.test(text.replace(/\$[#?$!]/g, ""));
}
function subscriptReadsValue(name2) {
  const index = /\[([\s\S]*)\]/.exec(name2)?.[1];
  return index !== void 0 && readsValue(index);
}
function formatTakesArithmetic(format) {
  const directives = format.replaceAll("%%", "");
  if (directives.includes("$")) return true;
  return [...directives.matchAll(/%([^A-Za-z]*)([A-Za-z]?)/g)].some(([, spec, conversion]) => spec.includes("*") || !/^[sbcq]$/.test(conversion));
}

// ../pi/call-analysis/shell/parse.ts
var PARSE_TIMEOUT_MS = 1e3;
var runtimes = /* @__PURE__ */ new Map();
var parsers = /* @__PURE__ */ new Map();
function loadGrammar(wasmDir, grammar) {
  const key = `${wasmDir}/${grammar}`;
  let parser = parsers.get(key);
  if (!parser) {
    parser = (async () => {
      let runtime = runtimes.get(wasmDir);
      if (!runtime) {
        runtime = Parser2.init({ locateFile: (name2) => `${wasmDir}/${name2}` });
        runtimes.set(wasmDir, runtime);
        runtime.catch(() => runtimes.delete(wasmDir));
      }
      await runtime;
      const loaded = new Parser2();
      loaded.setLanguage(await Language.load(key));
      return loaded;
    })();
    parsers.set(key, parser);
    parser.catch(() => parsers.delete(key));
  }
  return parser;
}
var loadZsh = (wasmDir) => loadGrammar(wasmDir, "zsh.wasm");
var loadPython = (wasmDir) => loadGrammar(wasmDir, "grammars/python.wasm");
function parse(parser, src, timeoutMs = PARSE_TIMEOUT_MS) {
  const start3 = Date.now();
  const tree = parser.parse(src, null, { progressCallback: () => Date.now() - start3 > timeoutMs });
  if (!tree) return { ok: false, unknown: misparseUnknown("unparsed", src, 0, src.length, "the parse timed out") };
  const refusal = misparse(tree.rootNode, src);
  if (refusal) {
    tree.delete();
    return { ok: false, unknown: refusal };
  }
  return { ok: true, tree };
}
function misparseUnknown(code, src, start3, end, detail) {
  return { code, range: utf8Range(src, start3, end), ...detail ? { detail } : {} };
}
function descendants(root) {
  const nodes = [];
  const cursor = root.walk();
  for (; ; ) {
    nodes.push(cursor.currentNode);
    if (cursor.gotoFirstChild()) continue;
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) {
        cursor.delete();
        return nodes;
      }
    }
  }
}
function misparse(root, src) {
  const nodes = descendants(root);
  if (root.hasError) {
    const bad = nodes.find((n) => n.isError || n.isMissing) ?? root;
    return misparseUnknown("unparsed", src, bad.startIndex, bad.endIndex);
  }
  const glued = nodes.find(isGluedRedirect);
  if (glued) return misparseUnknown("redirect", src, glued.startIndex, glued.endIndex, "a redirect glued to a glob or brace");
  if (/[`\\]/.test(src)) {
    const literal2 = literalSpans(nodes);
    const hidden = hiddenBacktick(nodes, src, literal2);
    if (hidden !== void 0) {
      return misparseUnknown("unparsed", src, hidden, hidden + 1, "a backtick substitution the parse does not show");
    }
    const continuation = continuationInWord(nodes, src, literal2);
    if (continuation !== void 0) {
      return misparseUnknown("unparsed", src, continuation, continuation + 2, "a line continuation inside a word");
    }
  }
  const effect = nodes.find((n) => hasSideEffect(n, src));
  if (effect) return misparseUnknown("unparsed", src, effect.startIndex, effect.endIndex, "an expansion that runs code or assigns a parameter");
  return void 0;
}
function isGluedRedirect(node) {
  if (node.type !== "glob_pattern" && node.type !== "brace_expression") return false;
  const text = node.text.replace(/<\d*-\d*>/g, "");
  let quote;
  for (let i2 = 0; i2 < text.length; i2++) {
    const c = text[i2];
    if (quote) {
      if (c === quote) quote = void 0;
      else if (c === "\\" && quote === '"') i2++;
    } else if (c === "\\") i2++;
    else if (c === "'" || c === '"') quote = c;
    else if (c === ">" || c === "<") return true;
  }
  return false;
}
function ascendingCover(spans) {
  const merged = [];
  for (const [s, e] of spans) {
    const last = merged.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  let k = 0;
  return (i2) => {
    while (k < merged.length && merged[k][1] <= i2) k++;
    return k < merged.length && i2 >= merged[k][0];
  };
}
function isEscaped(src, i2) {
  let n = 0;
  while (i2 - n > 0 && src[i2 - n - 1] === "\\") n++;
  return n % 2 === 1;
}
function heredocIsLiteral(body2) {
  const start3 = body2.parent?.children.find((c) => c.type === "heredoc_start");
  return start3 !== void 0 && /['"\\]/.test(start3.text);
}
function literalSpans(nodes) {
  return nodes.filter(
    (n) => n.type === "raw_string" || n.type === "ansi_c_string" || n.type === "comment" || n.type === "heredoc_body" && heredocIsLiteral(n)
  ).map((n) => [n.startIndex, n.endIndex]);
}
function hiddenBacktick(nodes, src, literal2) {
  if (!src.includes("`")) return void 0;
  const delimiters = /* @__PURE__ */ new Set();
  const bodies = [];
  for (const n of nodes) {
    if (n.type === "command_substitution" && src[n.startIndex] === "`") {
      delimiters.add(n.startIndex);
      delimiters.add(n.endIndex - 1);
      bodies.push([n.startIndex + 1, n.endIndex - 1]);
    }
  }
  const inBody = ascendingCover(bodies);
  const inLiteral = ascendingCover(literal2);
  for (let i2 = src.indexOf("`"); i2 >= 0; i2 = src.indexOf("`", i2 + 1)) {
    if (inBody(i2)) return i2;
    if (!delimiters.has(i2) && !inLiteral(i2) && !isEscaped(src, i2)) return i2;
  }
  return void 0;
}
function continuationInWord(nodes, src, literal2) {
  if (!src.includes("\\\n")) return void 0;
  const inLiteral = ascendingCover(literal2);
  const inQuoted = ascendingCover(
    nodes.filter((n) => n.type === "string_content" || n.type === "heredoc_body").map((n) => [n.startIndex, n.endIndex])
  );
  for (let i2 = src.indexOf("\\\n"); i2 >= 0; i2 = src.indexOf("\\\n", i2 + 1)) {
    if (i2 > 0 && (!/[\s|&;]/.test(src[i2 - 1]) || isEscaped(src, i2 - 1)) && !isEscaped(src, i2) && !inLiteral(i2) && !inQuoted(i2)) return i2;
  }
  return void 0;
}
function subscriptReadsValue2(node, src) {
  let open;
  for (const child of node.children) {
    if (child.type === "[" && !child.isNamed) open = child.endIndex;
    else if (child.type === "]" && !child.isNamed && open !== void 0) {
      if (readsValue(src.slice(open, child.startIndex))) return true;
      open = void 0;
    }
  }
  return false;
}
var ARITHMETIC_TEST_OPERATORS = /* @__PURE__ */ new Set(["-eq", "-ne", "-lt", "-le", "-gt", "-ge"]);
function comparisonReadsValue(node) {
  let test = node.parent;
  while (test && test.type !== "test_command") test = test.parent;
  if (test?.child(0)?.type !== "[[") return false;
  let arithmetic = false;
  let reads = false;
  for (const child of node.children) {
    if (child.type === "test_operator") arithmetic = ARITHMETIC_TEST_OPERATORS.has(child.text);
    else if (child.isNamed && readsValue(child.text)) reads = true;
  }
  return arithmetic && reads;
}
var SIDE_EFFECT_SYNTAX = {
  // `e` re-expands the value, `P` reads it as a parameter name (whose subscript
  // runs substitutions), `#`/`l`/`r`/`I` evaluate arithmetic, and `%`
  // prompt-expands, which runs substitutions under PROMPT_SUBST.
  expansion_flags: (n) => /[ePlrI#%]/.test(n.text),
  // `+cmd`, `e…` and `oe…` run code, `[…]` evaluates arithmetic, and zsh
  // substitutes a `$` or backtick in an argument (`P:…:`, `:s/…/…/`).
  zsh_glob_qualifier: (n) => /[e[$`]|\+[A-Za-z_]/.test(n.text),
  // `~` (GLOB_SUBST) applies glob qualifiers in the value, code-running ones included.
  expansion_style: (n) => n.text.includes("~"),
  arithmetic_expansion: (n) => readsValue(n.text.slice(1)),
  expansion_substring: (n) => ["offset", "length"].some((field) => {
    const part = n.childForFieldName(field);
    return part !== null && readsValue(part.text);
  }),
  // An element's `[key]=` index, which the grammar parses as a glob.
  array: (n) => n.children.some((c) => {
    const key = /^\[(.*?)\]=/.exec(c.text)?.[1];
    return key !== void 0 && readsValue(key);
  }),
  binary_expression: comparisonReadsValue,
  // `[[ -v name[sub] ]]` evaluates the subscript as arithmetic, `[[ -t fd ]]` the operand.
  unary_expression: (n) => {
    const operands = n.namedChildren.filter((c) => c.type !== "test_operator");
    if (n.child(0)?.text === "-t") return operands.some((c) => readsValue(c.text));
    return n.child(0)?.text === "-v" && operands.some((c) => readsValue(/\[(.*)\]/s.exec(c.text)?.[1] ?? ""));
  },
  // `=`, `:=` and `::=` assign the parameter, and the name may be one that
  // changes execution (`${path::=…}`).
  expansion_default: (n) => n.children.some((c) => c.type === "=" || c.type === ":=" || c.type === "::=")
};
function hasSideEffect(node, src) {
  const t = node.type;
  if (SIDE_EFFECT_SYNTAX[t]?.(node)) return true;
  return (t === "subscript" || t === "variable_ref" || t.startsWith("expansion")) && subscriptReadsValue2(node, src);
}

// ../pi/call-analysis/shell/readers/index.ts
import { spawnSync } from "node:child_process";
import { closeSync, fstatSync, openSync, readdirSync, readSync, realpathSync, statSync as statSync2 } from "node:fs";
import { posix as posix2 } from "node:path";

// ../pi/call-analysis/shell/special.ts
import { homedir } from "node:os";
import { posix } from "node:path";

// ../pi/call-analysis/shell/zsh-special-params.ts
var ZSH_SPECIAL_PARAMS = /* @__PURE__ */ new Set([
  "_",
  "aliases",
  "argv",
  "builtins",
  "cdpath",
  "commands",
  "dirstack",
  "dis_aliases",
  "dis_builtins",
  "dis_functions",
  "dis_functions_source",
  "dis_galiases",
  "dis_patchars",
  "dis_reswords",
  "dis_saliases",
  "epochtime",
  "errnos",
  "fignore",
  "fpath",
  "funcfiletrace",
  "funcsourcetrace",
  "funcstack",
  "functions",
  "functions_source",
  "functrace",
  "galiases",
  "histchars",
  "history",
  "historywords",
  "jobdirs",
  "jobstates",
  "jobtexts",
  "keymaps",
  "langinfo",
  "mailpath",
  "manpath",
  "mapfile",
  "module_path",
  "modules",
  "nameddirs",
  "options",
  "parameters",
  "patchars",
  "path",
  "pipestatus",
  "prompt",
  "psvar",
  "reswords",
  "saliases",
  "status",
  "sysparams",
  "termcap",
  "terminfo",
  "userdirs",
  "usergroups",
  "watch",
  "widgets",
  "zcurses_attrs",
  "zcurses_colors",
  "zcurses_keycodes",
  "zcurses_windows",
  "zgdbm_tied",
  "zsh_eval_context",
  "zsh_scheduled_events"
]);

// ../pi/call-analysis/shell/special.ts
var SAFE_ENV_NAMES = /* @__PURE__ */ new Set([
  "PYTHONUNBUFFERED",
  "PYTHONIOENCODING",
  "PYTHONHASHSEED",
  "NODE_NO_WARNINGS",
  "LANG",
  "LANGUAGE",
  "TZ",
  "TERM",
  "NO_COLOR",
  "FORCE_COLOR",
  "CLICOLOR",
  "CLICOLOR_FORCE",
  "COLUMNS",
  "LINES",
  "GREP_COLOR",
  "GREP_COLORS"
]);
var ENV_READ_PATTERNS = [/_proxy$/, /^npm_config_/];
var ZSH_HOOK_FUNCTIONS = ["chpwd", "periodic", "precmd", "preexec", "zshaddhistory", "zshexit"];
var ZSH_HOOK_ARRAYS = new Set(ZSH_HOOK_FUNCTIONS.map((hook) => `${hook}_functions`));
function runsWithoutCall(name2) {
  return ZSH_HOOK_FUNCTIONS.includes(name2) || name2 === "command_not_found_handler" || name2 === "zsh_directory_name" || name2.startsWith("TRAP");
}
function isSafeVarName(name2) {
  const base = /^[^[]*/.exec(name2)[0];
  if (SAFE_ENV_NAMES.has(base) || /^LC_[A-Z_]+$/.test(base) || /^[A-Z]$/.test(base)) return true;
  return /^_*[a-z]/.test(base) && !ZSH_SPECIAL_PARAMS.has(base) && !ZSH_HOOK_ARRAYS.has(base) && !ENV_READ_PATTERNS.some((p) => p.test(base));
}
var SYSTEM_BIN_DIRS = ["/usr/local/bin/", "/opt/homebrew/bin/", "/usr/bin/", "/usr/sbin/", "/bin/", "/sbin/"];
function stripCommandPath(name2) {
  const dir = SYSTEM_BIN_DIRS.find((d) => name2.startsWith(d));
  return dir === void 0 ? name2 : name2.slice(dir.length);
}
var CODE_TAKING_BUILTINS = /* @__PURE__ */ new Set(["eval", "source", "."]);
var SHELL_C_COMMANDS = /* @__PURE__ */ new Set(["zsh", "bash", "sh", "dash"]);
var isStatic2 = (word) => word.knowledge === "static";
var anyNonStatic = (words2, n) => words2.slice(0, n).some((w) => !isStatic2(w));
var BUILTIN_VALUE_OPTIONS = /* @__PURE__ */ new Map([
  ["print", { C: "value", f: "value", u: "value", v: "value", x: "value", X: "value" }],
  ["read", { d: "value", u: "value", k: "number", t: "number" }]
]);
function builtinOptions(words2, spec) {
  const values = {};
  let i2 = 0;
  while (i2 < words2.length) {
    const word = words2[i2].text;
    if (!word.startsWith("-")) return { values, iOperand: i2, terminated: false };
    i2++;
    if (word === "--" || word === "-") return { values, iOperand: i2, terminated: true };
    for (let j = 1; j < word.length; j++) {
      const letter = word[j];
      const kind = Object.hasOwn(spec, letter) ? spec[letter] : void 0;
      if (kind === "value") {
        let value = word.slice(j + 1);
        if (value === "" && i2 < words2.length) value = words2[i2++].text;
        values[letter] = [...values[letter] ?? [], value];
        break;
      }
      if (kind === "number") {
        const digits = /^\d*/.exec(word.slice(j + 1))[0];
        j += digits.length;
        if (digits === "" && j === word.length - 1 && /^\d+$/.test(words2[i2]?.text ?? "")) i2++;
      }
    }
  }
  return { values, iOperand: i2, terminated: false };
}
function printfOptions(words2) {
  const targets = [];
  let i2 = 0;
  while (i2 < words2.length && words2[i2].text.startsWith("-v")) {
    let name2 = words2[i2].text.slice(2);
    if (name2 === "") name2 = words2[++i2]?.text ?? "";
    targets.push(name2);
    i2++;
  }
  return { targets, iOperand: i2 };
}
function builtinBindTargets(name2, words2) {
  if (name2 === "printf") {
    const { targets, iOperand: iOperand2 } = printfOptions(words2);
    return anyNonStatic(words2, iOperand2 + 1) ? void 0 : targets;
  }
  const spec = BUILTIN_VALUE_OPTIONS.get(name2);
  if (!spec) return [];
  const { values, iOperand, terminated } = builtinOptions(words2, spec);
  if (name2 === "print") {
    return anyNonStatic(words2, terminated ? iOperand : iOperand + 1) ? void 0 : values.v ?? [];
  }
  if (anyNonStatic(words2, words2.length)) return void 0;
  return words2.slice(iOperand).map((w) => w.text.replace(/\?[\s\S]*/, ""));
}
var ARITHMETIC_ARG_BUILTINS = /* @__PURE__ */ new Set(["shift", "return", "exit", "logout", "break", "continue", "let"]);
function wordReadsValue(word) {
  return isStatic2(word) ? readsValue(word.text) : !/^(?:\$[#?$!]|\d|")*$/.test(word.text);
}
var wordTakesArithmetic = (word, format) => !isStatic2(word) || formatTakesArithmetic(format);
var nameReadsValue = (word, name2) => !isStatic2(word) || subscriptReadsValue(name2);
function builtinArgsReadValue(name2, words2) {
  if (ARITHMETIC_ARG_BUILTINS.has(name2)) return words2.some(wordReadsValue);
  if (name2 === "printf") {
    const { targets, iOperand } = printfOptions(words2);
    if (anyNonStatic(words2, iOperand) || targets.some(subscriptReadsValue)) return true;
    const iFormat = words2[iOperand]?.text === "--" ? iOperand + 1 : iOperand;
    const format = words2[iFormat];
    return format !== void 0 && wordTakesArithmetic(format, format.text) && words2.slice(iFormat + 1).some(wordReadsValue);
  }
  if (name2 === "read") {
    return words2.some((word, i2) => {
      if (!isStatic2(word)) return true;
      if (word.text.includes("[") && subscriptReadsValue(word.text)) return true;
      const timeout = /^-[A-Za-z]*?t([\s\S]*)$/.exec(word.text)?.[1];
      if (timeout === void 0) return false;
      const value = timeout === "" ? words2[i2 + 1] : { text: timeout, knowledge: "static" };
      return value !== void 0 && wordReadsValue(value);
    });
  }
  if (name2 === "test" || name2 === "[") return words2.some((word, i2) => words2[i2 - 1]?.text === "-t" && wordReadsValue(word));
  if (name2 !== "print") return false;
  return words2.some((word, i2) => {
    const target = /^-[A-Za-z]*?v([\s\S]*)$/.exec(word.text)?.[1];
    const targetWord = target === "" ? words2[i2 + 1] : word;
    if (target !== void 0 && targetWord && nameReadsValue(targetWord, target || targetWord.text)) return true;
    const format = /^-[A-Za-z]*?f([\s\S]*)$/.exec(word.text)?.[1];
    if (format === void 0) return false;
    const iFormat = format === "" ? i2 + 1 : i2;
    const formatWord = words2[iFormat];
    return formatWord !== void 0 && wordTakesArithmetic(formatWord, format || formatWord.text) && words2.slice(iFormat + 1).some(wordReadsValue);
  });
}
var SHELL_LONG_VALUE_OPTIONS = /* @__PURE__ */ new Set(["--emulate", "--rcfile", "--init-file"]);
function shellCodeIndex(name2, words2) {
  if (!SHELL_C_COMMANDS.has(name2)) return void 0;
  let code = false;
  for (let i2 = 0; i2 < words2.length; i2++) {
    const word = words2[i2];
    if (!isStatic2(word)) return i2;
    if (word.text === "--" || word.text === "-") {
      return code && i2 + 1 < words2.length ? i2 + 1 : void 0;
    }
    let takesValue = SHELL_LONG_VALUE_OPTIONS.has(word.text);
    if (!word.text.startsWith("--")) {
      const cluster = /^([-+])([A-Za-z]+)$/.exec(word.text);
      if (!cluster) return code ? i2 : void 0;
      const letters = cluster[2];
      if (letters.includes("c")) {
        if (cluster[1] === "+") return void 0;
        code = true;
      }
      const iValue = letters.search(/[oO]/);
      if (iValue !== -1 && iValue !== letters.length - 1) return void 0;
      takesValue = iValue !== -1;
    }
    if (takesValue && words2[++i2] && !isStatic2(words2[i2])) return i2;
  }
  return void 0;
}
var EXEC_WRAPPERS = /* @__PURE__ */ new Map([
  // [OPTION]... DURATION COMMAND
  [
    "timeout",
    {
      valueOpts: ["-s", "--signal", "-k", "--kill-after"],
      flagOpts: ["--preserve-status", "--foreground", "-v", "--verbose"],
      attached: [/^--signal=/, /^--kill-after=/],
      positionals: 1
    }
  ],
  // [-p] only: a write option (-o, --output, -a, -f) is unknown, so the skip stops.
  ["time", { flagOpts: ["-p"] }],
  // (-i/-o/-e MODE | --input/--output/--error=MODE)...: none write.
  [
    "stdbuf",
    {
      valueOpts: ["-i", "-o", "-e", "--input", "--output", "--error"],
      attached: [/^-[ioe]./s, /^--input=/, /^--output=/, /^--error=/]
    }
  ],
  // Bare only, so -p, -v and -V stop the skip. It runs the external COMMAND with the same PATH.
  ["command", {}],
  [
    "xargs",
    {
      valueOpts: ["-I", "-n", "-P", "-a", "-L", "--arg-file", "--replace", "--max-args", "--max-procs", "--max-lines"],
      flagOpts: ["-0", "-r", "-t", "--null", "--no-run-if-empty", "--verbose"],
      attached: [/^-I/, /^-i/, /^-n\d/, /^-P\d/, /^-L\d/, /^--arg-file=/, /^--replace=/, /^--max-args=/, /^--max-procs=/, /^--max-lines=/]
    }
  ]
]);
var VISIBLE_WRAPPERS = new Map([
  ...EXEC_WRAPPERS,
  [
    "sudo",
    {
      valueOpts: [
        ...["-u", "-g", "-h", "-p", "-C", "-D", "-r", "-t", "-U"],
        ...["--user", "--group", "--host", "--prompt", "--close-from", "--chdir", "--role", "--type", "--other-user"]
      ],
      flagOpts: [
        ...["-A", "-b", "-E", "-H", "-k", "-n", "-P", "-S"],
        ...["--askpass", "--background", "--preserve-env", "--set-home", "--reset-timestamp", "--non-interactive", "--preserve-groups", "--stdin"]
      ],
      attached: [/^--[A-Za-z0-9-]+=/, /^-[ugpCDrtUh]./s]
    }
  ],
  // [OPTION]... [NAME=VALUE]... COMMAND; -S splits a string into words and stops the skip.
  [
    "env",
    {
      valueOpts: ["-u", "-C", "--unset", "--chdir"],
      flagOpts: ["-", "-i", "-0", "--ignore-environment", "--null"],
      attached: [/^--unset=/, /^--chdir=/, /^-[uC]./s],
      assignments: true
    }
  ],
  ["nice", { valueOpts: ["-n", "--adjustment"], attached: [/^--adjustment=/, /^-n./s, /^-\d+$/] }],
  ["nohup", {}],
  ["exec", { valueOpts: ["-a"], flagOpts: ["-c", "-l"] }],
  ["builtin", {}],
  ["noglob", {}],
  ["nocorrect", {}],
  // BSD `[-adeFkpqr] [-T fmt] [file [command …]]`, util-linux `[options]
  // [-c command] [file]`. -t stops the skip: BSD's takes a value,
  // util-linux's an optional attached one.
  [
    "script",
    {
      valueOpts: [
        ...["-T", "-B", "-I", "-O", "-E", "-m", "-o"],
        ...["--log-io", "--log-in", "--log-out", "--log-timing", "--logging-format", "--output-limit", "--echo"]
      ],
      flagOpts: [
        ...["-a", "-d", "-e", "-F", "-f", "-k", "-p", "-q", "-r"],
        ...["--append", "--return", "--flush", "--force", "--quiet"]
      ],
      attached: [/^--log-io=/, /^--log-in=/, /^--log-out=/, /^--log-timing=/, /^--logging-format=/, /^--output-limit=/, /^--echo=/],
      codeOpts: ["-c", "--command"],
      positionals: 1
      // the transcript file
    }
  ],
  [
    "uv",
    {
      subcommand: "run",
      valueOpts: ["--with", "-w", "--with-requirements", "--with-editable", "--python", "-p", "--project"],
      flagOpts: ["--no-project", "--quiet", "-q", "--no-sync", "--frozen", "--locked", "--offline", "--isolated"],
      attached: [/^--with=/, /^--python=/, /^--project=/, /^--with-requirements=/, /^--with-editable=/]
    }
  ]
]);
function isCodeOption(opt, spec) {
  if (!spec.codeOpts) return false;
  if (spec.codeOpts.includes(opt)) return true;
  const cluster = /^-([A-Za-z]+)([A-Za-z])$/.exec(opt);
  return cluster !== null && spec.codeOpts.includes(`-${cluster[2]}`) && [...cluster[1]].every((c) => spec.flagOpts?.includes(`-${c}`));
}
function skipOptions(words2, i2, spec) {
  while (i2 < words2.length && words2[i2].text.startsWith("-")) {
    const opt = words2[i2].text;
    if (opt === "--") return { i: i2 + 1, code: false };
    if (isCodeOption(opt, spec)) return { i: i2 + 1, code: true };
    if (spec.valueOpts?.includes(opt)) i2 += 2;
    else if (spec.flagOpts?.includes(opt) || spec.attached?.some((p) => p.test(opt))) i2++;
    else return void 0;
  }
  return { i: i2, code: false };
}
function wrapperOperands(name2, words2, visible = false) {
  const spec = (visible ? VISIBLE_WRAPPERS : EXEC_WRAPPERS).get(name2);
  if (!spec) return void 0;
  let options = skipOptions(words2, 0, spec);
  if (options && !options.code && spec.subcommand !== void 0) {
    if (words2[options.i]?.text !== spec.subcommand) return void 0;
    options = skipOptions(words2, options.i + 1, spec);
  }
  if (!options) return void 0;
  let i2 = options.i;
  const assignments = [];
  if (!options.code) {
    while (spec.assignments && i2 < words2.length && /^[A-Za-z_]\w*=/.test(words2[i2].text)) assignments.push(i2++);
    i2 += spec.positionals ?? 0;
  }
  if (words2.slice(0, i2).some((w) => w.knowledge === "dynamic")) return void 0;
  return { inner: i2, code: options.code, assignments };
}
var ACTION_HOSTS = /* @__PURE__ */ new Map([
  [
    "find",
    {
      opts: ["-exec", "-execdir", "-ok", "-okdir"],
      flagOpts: [
        // options
        ...["-H", "-L", "-P", "-E", "-X", "-d", "-s", "-x", "-depth", "-xdev", "-mount", "-follow", "-noleaf", "-daystart"],
        ...["-ignore_readdir_race", "-noignore_readdir_race", "-warn", "-nowarn"],
        // tests and actions
        ...["-empty", "-executable", "-readable", "-writable", "-nouser", "-nogroup", "-true", "-false"],
        ...["-prune", "-quit", "-delete", "-print", "-print0", "-ls"],
        // operators
        ...["-not", "-a", "-and", "-o", "-or"]
      ],
      pairOpts: ["-fprintf"],
      foreignCwdOpts: ["-execdir", "-okdir"],
      chdirOpts: [],
      plusEnds: true,
      openEnded: false,
      placeholders: ["{}"],
      escapes: [],
      appendsPath: false
    }
  ],
  [
    "fd",
    {
      opts: ["-x", "--exec", "-X", "--exec-batch"],
      flagOpts: [
        ...["-H", "--hidden", "-I", "--no-ignore", "--no-ignore-vcs", "--no-require-git", "--no-ignore-parent", "-u", "--unrestricted"],
        ...["-s", "--case-sensitive", "-i", "--ignore-case", "-g", "--glob", "--regex", "-F", "--fixed-strings", "--exact"],
        ...["-a", "--absolute-path", "-l", "--list-details", "-L", "--follow", "-p", "--full-path", "-0", "--print0", "--prune"],
        ...["-1", "-q", "--quiet", "--show-errors", "--hyperlink", "--strip-cwd-prefix", "--one-file-system"]
      ],
      pairOpts: [],
      foreignCwdOpts: [],
      chdirOpts: ["-C", "--base-directory"],
      plusEnds: false,
      openEnded: true,
      placeholders: ["{}", "{/}", "{//}", "{.}", "{/.}"],
      escapes: ["{{", "}}"],
      appendsPath: true
    }
  ]
]);
var EXEC_PATH = "$__exec_path";
function actionSpans(words2, spec) {
  const spans = [];
  let i2 = 0;
  while (i2 < words2.length) {
    const opt = words2[i2].text;
    if (!spec.opts.includes(opt)) {
      i2++;
      continue;
    }
    const prev = words2[i2 - 1];
    if (prev && !isStatic2(prev) || prev?.text.startsWith("-") && !spec.flagOpts.includes(prev.text) && !/^--[^=]+=/.test(prev.text) || spec.pairOpts.includes(words2[i2 - 2]?.text ?? "")) {
      return void 0;
    }
    const first = i2 + 1;
    let j = first;
    let ended = false;
    for (; j < words2.length; j++) {
      const word = words2[j];
      const plusEnds = spec.plusEnds && words2[j - 1].text === "{}";
      if (word.text === ";" || plusEnds && word.text === "+") {
        ended = true;
        break;
      }
      if (!isStatic2(word) || word.text.startsWith(";") || plusEnds && word.text.startsWith("+") || spec.escapes.some((e) => word.text.includes(e))) {
        return void 0;
      }
    }
    if (j === first || !(ended || spec.openEnded)) return void 0;
    spans.push({ first, last: j - 1, opt });
    i2 = j + 1;
  }
  return spans;
}
function setsOption(word, opts) {
  return opts.some((opt) => opt.startsWith("--") ? word === opt || word.startsWith(`${opt}=`) : /^-[^-]/.test(word) && word.includes(opt.slice(1), 1));
}
function hostActions(name2, words2) {
  const spec = ACTION_HOSTS.get(name2);
  const spans = spec && actionSpans(words2, spec);
  if (!spec || !spans?.length) return void 0;
  const lines = [];
  const actionIndices = /* @__PURE__ */ new Set();
  let foreignCwd = false;
  for (const span of spans) {
    const parts2 = words2.slice(span.first, span.last + 1).map((w) => spec.placeholders.some((p) => w.text.includes(p)) ? EXEC_PATH : `'${w.text.replaceAll("'", "'\\''")}'`);
    if (spec.appendsPath && !parts2.includes(EXEC_PATH)) parts2.push(EXEC_PATH);
    lines.push(parts2.join(" "));
    for (let k = span.first - 1; k <= span.last + 1; k++) actionIndices.add(k);
    foreignCwd ||= spec.foreignCwdOpts.includes(span.opt);
  }
  const own2 = words2.filter((_, k) => !actionIndices.has(k));
  foreignCwd ||= own2.some((w) => setsOption(w.text, spec.chdirOpts) || spec.chdirOpts.length > 0 && w.knowledge === "dynamic");
  return { inner: lines.join("\n"), words: own2, foreignCwd };
}
function cdTarget(name2, words2) {
  if (words2.length === 0) return name2 !== "pushd" && homedir();
  const word = words2[0];
  if (words2.length > 1 || !isStatic2(word)) return false;
  const dir = word.text;
  if (dir.startsWith("/")) return posix.normalize(dir).replace(/(?<=.)\/$/, "");
  if (dir.startsWith("./") || dir.startsWith("../")) return dir;
  return false;
}
function scriptFileSource(name2, words2) {
  const isSource = name2 === "source" || name2 === ".";
  if (!SHELL_C_COMMANDS.has(name2) && !isSource) return void 0;
  const word = words2[0];
  if (!word || !isStatic2(word) || word.text.startsWith("-") || !isSource && word.text.startsWith("+")) return void 0;
  return word.text;
}
var PYTHON_NAME = /^python(3(\.\d+)?)?$/;
function pythonSource(name2, words2) {
  if (!PYTHON_NAME.test(name2)) return void 0;
  for (let i2 = 0; i2 < words2.length; ) {
    const text = words2[i2].text;
    if (text === "-") break;
    if (text === "--") {
      const operand = words2[i2 + 1];
      if (operand !== void 0 && operand.text !== "-") return void 0;
      break;
    }
    if (!text.startsWith("-")) return void 0;
    if (text === "--check-hash-based-pycs") {
      i2 += 2;
      continue;
    }
    if (text.startsWith("--")) {
      i2 += 1;
      continue;
    }
    const at = text.slice(1).search(/[cmWX]/) + 1;
    if (at === 0) {
      i2 += 1;
      continue;
    }
    const attached = at + 1 < text.length;
    const word = attached ? i2 : i2 + 1;
    if (text[at] === "c") return word < words2.length ? { kind: "c", word, offset: attached ? at + 1 : 0 } : void 0;
    if (text[at] === "m") return void 0;
    i2 = word + 1;
  }
  return { kind: "stdin" };
}

// ../pi/node_modules/smol-toml/dist/error.js
function getLineColFromPtr(string, ptr) {
  let lines = string.slice(0, ptr).split(/\r?\n/);
  return [lines.length, lines.pop().length + 1];
}
function makeCodeBlock(string, line, column) {
  let lines = string.split(/\r?\n/);
  let codeblock = "";
  let numberLen = (Math.log10(line + 1) | 0) + 1;
  for (let i2 = line - 1; i2 <= line + 1; i2++) {
    let l = lines[i2 - 1];
    if (!l)
      continue;
    codeblock += i2.toString().padEnd(numberLen, " ");
    codeblock += ":  ";
    codeblock += l;
    codeblock += "\n";
    if (i2 === line) {
      codeblock += " ".repeat(numberLen + column + 2);
      codeblock += "^\n";
    }
  }
  return codeblock;
}
var TomlError = class _TomlError extends Error {
  line;
  column;
  codeblock;
  constructor(message, options) {
    const [line, column] = getLineColFromPtr(options.toml, options.ptr);
    const codeblock = makeCodeBlock(options.toml, line, column);
    super(`Invalid TOML document: ${message}

${codeblock}`, options);
    this.line = line;
    this.column = column;
    this.codeblock = codeblock;
  }
  /** @internal */
  static x(message, ctx, ptr) {
    throw new _TomlError(message, { toml: ctx.s, ptr: ptr ?? ctx.p });
  }
};

// ../pi/node_modules/smol-toml/dist/primitive.js
function parseString(ctx) {
  let startPtr = ctx.p;
  let c = ctx.s.charCodeAt(ctx.p++);
  let first = c;
  let isLiteral = c === 39;
  let isMultiline = c === ctx.s.charCodeAt(ctx.p) && c === ctx.s.charCodeAt(ctx.p + 1);
  if (isMultiline) {
    if ((c = ctx.s.charCodeAt(ctx.p += 2)) === 10)
      ctx.p++;
    else if (c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)
      ctx.p += 2;
  }
  let parsed = "";
  let sliceStart = ctx.p;
  let state = 0;
  for (; ctx.p < ctx.s.length; ctx.p++) {
    c = ctx.s.charCodeAt(ctx.p);
    if (isMultiline && (c === 10 || c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)) {
      state = state && 3;
    } else if (c < 32 && c !== 9 || c === 127) {
      TomlError.x("control characters are not allowed in strings", ctx);
    } else if ((!state || state === 3) && c === first && (!isMultiline || ctx.s.charCodeAt(ctx.p + 1) === first && ctx.s.charCodeAt(ctx.p + 2) === first)) {
      if (isMultiline) {
        if (ctx.s.charCodeAt(ctx.p + 3) === first)
          ctx.p++;
        if (ctx.s.charCodeAt(ctx.p + 3) === first)
          ctx.p++;
      }
      if (!state) {
        let s = ctx.s.slice(sliceStart, ctx.p);
        parsed = parsed ? parsed + s : s;
      }
      ctx.p += isMultiline ? 3 : 1;
      return parsed;
    } else if (!state) {
      if (!isLiteral && c === 92) {
        parsed += ctx.s.slice(sliceStart, sliceStart = ctx.p);
        state = 1;
      }
    } else if (state === 1) {
      if (c === 120 || c === 117 || c === 85) {
        let errPtr = ctx.p++ - 1;
        let value = 0;
        let len = c === 120 ? 2 : c === 117 ? 4 : 8;
        for (let j = 0; j < len; j++, ctx.p++) {
          let hex = ctx.s.charCodeAt(ctx.p);
          let digit2 = (
            /* 0-9 */
            hex >= 48 && hex <= 57 ? hex - 48 : (
              /* A-F */
              hex >= 65 && hex <= 70 ? hex - 65 + 10 : (
                /* a-f */
                hex >= 97 && hex <= 102 ? hex - 97 + 10 : -1
              )
            )
          );
          if (digit2 < 0)
            TomlError.x("invalid non-hex character in unicode escape", ctx);
          value = value << 4 | digit2;
        }
        if (value < 0 || value > 1114111 || value >= 55296 && value <= 57343) {
          TomlError.x("invalid unicode escape", ctx, errPtr);
        }
        parsed += String.fromCodePoint(value);
        sliceStart = ctx.p--;
        state = 0;
      } else if (isMultiline && (c === 32 || c === 9)) {
        state = 2;
      } else {
        if (c === 98)
          parsed += "\b";
        else if (c === 116)
          parsed += "	";
        else if (c === 110)
          parsed += "\n";
        else if (c === 102)
          parsed += "\f";
        else if (c === 114)
          parsed += "\r";
        else if (c === 101)
          parsed += "\x1B";
        else if (c === 34)
          parsed += '"';
        else if (c === 92)
          parsed += "\\";
        else
          TomlError.x("unrecognised escape sequence", ctx);
        sliceStart = ctx.p + 1;
        state = 0;
      }
    } else if (c !== 32 && c !== 9) {
      if (state === 2)
        TomlError.x("invalid escape: only line-ending whitespace may be escaped", ctx, sliceStart);
      state = !isLiteral && c === 92 ? 1 : 0;
      sliceStart = ctx.p;
    }
  }
  TomlError.x("unfinished string", ctx, startPtr);
}

// ../pi/node_modules/smol-toml/dist/date.js
var DATE_TIME_RE = /^(\d{4}-\d{2}-\d{2})?[Tt ]?(?:(\d{2}):\d{2}(?::\d{2}(?:\.\d+)?)?)?(Z|z|[-+]\d{2}:\d{2})?$/i;
var TomlDate = class _TomlDate extends Date {
  #hasDate = false;
  #hasTime = false;
  #offset = null;
  constructor(date, fasttype, unsafeDelim) {
    let hasDate = true;
    let hasTime = true;
    let offset = "Z";
    let c;
    if (typeof date === "string") {
      if (fasttype)
        prep: {
          if (fasttype < 3) {
            if (+date.slice(11, 13) > 23) {
              date = "";
              break prep;
            }
            if (fasttype === 2) {
              offset = null;
              date += "Z";
            } else if ((c = date.charCodeAt(date.length - 1)) !== 90 && c !== 122) {
              offset = date.slice(date.length - 6);
            }
            if (unsafeDelim)
              date = date.slice(0, 10) + "T" + date.slice(11);
          } else if (fasttype === 4) {
            date = +date.slice(0, 2) > 23 ? "" : `0000-01-01T${date}Z`;
          }
          hasDate = fasttype !== 4;
          hasTime = fasttype !== 3;
        }
      else {
        let match2 = date.match(DATE_TIME_RE);
        if (match2) {
          if (!match2[1]) {
            hasDate = false;
            date = `0000-01-01T${date}`;
          }
          hasTime = !!match2[2];
          hasTime && date[10] === " " && (date = date.replace(" ", "T"));
          if (match2[2] && +match2[2] > 23) {
            date = "";
          } else {
            offset = match2[3] || null;
            if (!offset && hasTime)
              date += "Z";
          }
        } else {
          date = "";
        }
      }
    }
    super(date);
    if (!isNaN(this.getTime())) {
      this.#hasDate = hasDate;
      this.#hasTime = hasTime;
      this.#offset = offset;
    }
  }
  isDateTime() {
    return this.#hasDate && this.#hasTime;
  }
  isLocal() {
    return !this.#hasDate || !this.#hasTime || !this.#offset;
  }
  isDate() {
    return this.#hasDate && !this.#hasTime;
  }
  isTime() {
    return this.#hasTime && !this.#hasDate;
  }
  isValid() {
    return this.#hasDate || this.#hasTime;
  }
  toISOString() {
    let iso = super.toISOString();
    if (this.isDate())
      return iso.slice(0, 10);
    if (this.isTime())
      return iso.slice(11, 23);
    if (this.#offset === null)
      return iso.slice(0, -1);
    if (this.#offset === "Z" || this.#offset === "z")
      return iso;
    let offset = +this.#offset.slice(1, 3) * 60 + +this.#offset.slice(4, 6);
    offset = this.#offset[0] === "-" ? offset : -offset;
    let offsetDate = new Date(this.getTime() - offset * 6e4);
    return offsetDate.toISOString().slice(0, -1) + this.#offset;
  }
  static wrapAsOffsetDateTime(jsDate, offset = "Z") {
    let date = new _TomlDate(jsDate);
    date.#offset = offset;
    return date;
  }
  static wrapAsLocalDateTime(jsDate) {
    let date = new _TomlDate(jsDate);
    date.#offset = null;
    return date;
  }
  static wrapAsLocalDate(jsDate) {
    let date = new _TomlDate(jsDate);
    date.#hasTime = false;
    date.#offset = null;
    return date;
  }
  static wrapAsLocalTime(jsDate) {
    let date = new _TomlDate(jsDate);
    date.#hasDate = false;
    date.#offset = null;
    return date;
  }
};

// ../pi/node_modules/smol-toml/dist/extract.js
function isDigit(char, base = 10) {
  return base === 16 ? char > 47 && char < 58 || char > 64 && char < 71 || char > 96 && char < 103 : char > 47 && char < 48 + base;
}
function isEndOfValue(char, delim) {
  return char === 32 || char === 9 || char === 10 || char === 13 || // Structure end or next value delimiter
  delim && (char === delim || char === 44) || // Comment
  char === 35;
}
function extractValue(ctx, end) {
  let errPtr = ctx.p;
  let c = ctx.s.charCodeAt(ctx.p);
  if (c === 91 || c === 123) {
    ctx.d-- || TomlError.x("document contains excessively nested structures. aborting.", ctx);
    let value = c === 91 ? parseArray(ctx) : parseInlineTable(ctx);
    ctx.d++;
    return value;
  }
  if (c === 34 || c === 39) {
    return parseString(ctx);
  }
  if (c === 116) {
    if (ctx.s.charCodeAt(++ctx.p) !== 114 || ctx.s.charCodeAt(++ctx.p) !== 117 || ctx.s.charCodeAt(++ctx.p) !== 101)
      TomlError.x("invalid value", ctx, errPtr);
    return ctx.p++, true;
  }
  if (c === 102) {
    if (ctx.s.charCodeAt(++ctx.p) !== 97 || ctx.s.charCodeAt(++ctx.p) !== 108 || ctx.s.charCodeAt(++ctx.p) !== 115 || ctx.s.charCodeAt(++ctx.p) !== 101)
      TomlError.x("invalid value", ctx, errPtr);
    return ctx.p++, false;
  }
  if (c === 43 || c === 45) {
    return parseNumber(ctx, ctx.p, ctx.s.charCodeAt(++ctx.p), 44 - c, end);
  }
  if (ctx.s.charCodeAt(ctx.p + 4) === 45 && ctx.s.charCodeAt(ctx.p + 7) === 45) {
    return parseDate(ctx, c, end);
  }
  if (ctx.s.charCodeAt(ctx.p + 2) === 58) {
    return parseTime(ctx, c, end);
  }
  return parseNumber(ctx, ctx.p, c, 0, end);
}
function parseNumber(ctx, startPtr, startChr, sign, endChr) {
  let c = startChr;
  let state = 0;
  let hasUnderscores = false;
  if (c === 105) {
    if (ctx.s.charCodeAt(++ctx.p) !== 110 || ctx.s.charCodeAt(++ctx.p) !== 102)
      TomlError.x("invalid value", ctx, startPtr);
    return ctx.p++, (sign || 1) / 0;
  }
  if (c === 110) {
    if (ctx.s.charCodeAt(++ctx.p) !== 97 || ctx.s.charCodeAt(++ctx.p) !== 110)
      TomlError.x("invalid value", ctx, startPtr);
    return ctx.p++, NaN;
  }
  if (c === 48) {
    if (++ctx.p >= ctx.s.length || isEndOfValue(c = ctx.s.charCodeAt(ctx.p), endChr))
      return ctx.bi === true ? 0n : 0;
    if (!sign) {
      if (c === 120)
        return parseIntegerBaseN(ctx, startPtr, 16, endChr);
      else if (c === 98)
        return parseIntegerBaseN(ctx, startPtr, 2, endChr);
      else if (c === 111)
        return parseIntegerBaseN(ctx, startPtr, 8, endChr);
    }
    if (c === 46)
      state = 2;
    else if (c === 101 || c === 69)
      state = 4;
    else
      TomlError.x("illegal leading zero", ctx, startPtr);
  } else if (!isDigit(c))
    TomlError.x("invalid value", ctx, startPtr);
  while (++ctx.p < ctx.s.length && (c = ctx.s.charCodeAt(ctx.p), !isEndOfValue(c, endChr))) {
    if (!state)
      state = 1;
    if (c === 95) {
      if (!(state & 1))
        TomlError.x("illegal underscore", ctx);
      state += 11;
      hasUnderscores = true;
    } else if (state === 1 && c === 46)
      state = 2;
    else if ((state === 1 || state === 3) && (c === 101 || c === 69))
      state = 4;
    else if (state === 4 && (c === 43 || c === 45)) {
      state = 6;
    } else if (!isDigit(c))
      TomlError.x(`illegal character in numeric literal`, ctx);
    else if (state > 9)
      state -= 11;
    else if (!(state & 1))
      state++;
  }
  if (!state) {
    let val = (startChr - 48) * (sign || 1);
    return ctx.bi === true ? BigInt(val) : val;
  }
  if (!(state & 1))
    TomlError.x("unfinished numeric value", ctx, startPtr);
  let str = ctx.s.slice(startPtr, ctx.p);
  if (hasUnderscores)
    str = str.replaceAll("_", "");
  return state > 1 ? parseFloat(str) : parseInteger(ctx, str, 10, startPtr);
}
function parseIntegerBaseN(ctx, startPtr, base, endChr) {
  let c, underscore = 1;
  while (++ctx.p < ctx.s.length && (c = ctx.s.charCodeAt(ctx.p), !isEndOfValue(c, endChr))) {
    if (c === 95) {
      if (underscore & 1)
        TomlError.x("illegal underscore", ctx);
      underscore = 3;
    } else if (!isDigit(c, base))
      TomlError.x(`illegal character in numeric literal`, ctx);
    else if (underscore & 1)
      underscore--;
  }
  if (underscore & 1)
    TomlError.x("unfinished numeric value", ctx);
  let str = ctx.s.slice(startPtr + 2, ctx.p);
  if (underscore)
    str = str.replaceAll("_", "");
  return parseInteger(ctx, str, base, startPtr);
}
function parseInteger(ctx, str, base, startPtr) {
  if (ctx.bi !== true)
    int: {
      let val = parseInt(str, base);
      if (!Number.isSafeInteger(val)) {
        if (ctx.bi)
          break int;
        TomlError.x("integer value cannot be represented losslessly", ctx, startPtr);
      }
      return val;
    }
  return base === 10 ? BigInt(str) : BigInt((base === 2 ? "0b" : base === 8 ? "0o" : "0x") + str);
}
function parseDate(ctx, c, endChr) {
  let startPtr = ctx.p++, unsafeSeparator;
  if (!isDigit(c) || !isDigit(ctx.s.charCodeAt(ctx.p++)) || !isDigit(ctx.s.charCodeAt(ctx.p++)) || !isDigit(ctx.s.charCodeAt(ctx.p++))) {
    return parseNumber(ctx, ctx.p = startPtr, c, 0, endChr);
  }
  ctx.p += 5;
  if (!isDigit(ctx.s.charCodeAt(ctx.p++)))
    TomlError.x("invalid date-time: date part is malformed", ctx, startPtr);
  if (ctx.p >= ctx.s.length || ((c = ctx.s.charCodeAt(ctx.p)) !== 32 || (unsafeSeparator = true, !isDigit(ctx.s.charCodeAt(ctx.p + 1)))) && c !== 84 && c !== 116) {
    let t2 = ctx.s.slice(startPtr, ctx.p);
    return readDate(ctx, t2, 3, false, startPtr);
  }
  if (ctx.s.charCodeAt(ctx.p += 3) !== 58)
    TomlError.x("invalid date-time: time part is malformed", ctx, startPtr);
  if (ctx.s.charCodeAt(ctx.p += 3) === 58)
    ctx.p += 3;
  if (ctx.s.charCodeAt(ctx.p) === 46)
    while (isDigit(ctx.s.charCodeAt(++ctx.p)))
      ;
  if (c = ctx.s.charCodeAt(ctx.p)) {
    if (c === 90 || c === 122) {
      let t2 = ctx.s.slice(startPtr, ++ctx.p);
      return readDate(ctx, t2, 1, unsafeSeparator, startPtr, "[+00:00]");
    }
    if (c === 43 || c === 45) {
      let t2 = ctx.s.slice(startPtr, ctx.p += 6);
      return readDate(ctx, t2, 1, unsafeSeparator, startPtr, !ctx.ld && "[" + ctx.s.slice(ctx.p - 6, ctx.p) + "]");
    }
  }
  let t = ctx.s.slice(startPtr, ctx.p);
  return readDate(ctx, t, 2, unsafeSeparator, startPtr);
}
function parseTime(ctx, c, endChr) {
  let start3 = ctx.p;
  if (!isDigit(c) || !isDigit(ctx.s.charCodeAt(++ctx.p))) {
    return parseNumber(ctx, --ctx.p, c, 0, endChr);
  }
  if (ctx.s.charCodeAt(ctx.p += 4) === 58)
    ctx.p += 3;
  if (ctx.s.charCodeAt(ctx.p) === 46)
    while (isDigit(ctx.s.charCodeAt(++ctx.p)))
      ;
  let t = ctx.s.slice(start3, ctx.p);
  return readDate(ctx, t, 4, false, start3);
}
function readDate(ctx, str, type, unsafeDelim, errPtr, temporalSuffix) {
  if (ctx.ld) {
    let date = new TomlDate(str, type, unsafeDelim);
    if (!date.isValid())
      TomlError.x("invalid date", ctx, errPtr);
    return date;
  }
  try {
    if (temporalSuffix)
      str += temporalSuffix;
    switch (type) {
      case 1:
        return Temporal.ZonedDateTime.from(str);
      case 2:
        return Temporal.PlainDateTime.from(str);
      case 3:
        return Temporal.PlainDate.from(str);
      case 4:
        return Temporal.PlainTime.from(str);
    }
  } catch (e) {
    TomlError.x(e instanceof Error ? e.message : "" + e, ctx, errPtr);
  }
}

// ../pi/node_modules/smol-toml/dist/util.js
function skipComment(ctx) {
  for (; ctx.p < ctx.s.length; ctx.p++) {
    let c = ctx.s.charCodeAt(ctx.p);
    if (c === 10)
      break;
    if (c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10) {
      ctx.p++;
      break;
    }
    if (c < 32 && c !== 9 || c === 127) {
      TomlError.x("control characters are not allowed in comments", ctx);
    }
  }
}
function skipVoid(ctx, banNewLines, banComments) {
  let c;
  while (ctx.p < ctx.s.length) {
    while (ctx.p < ctx.s.length && ((c = ctx.s.charCodeAt(ctx.p)) === 32 || c === 9 || !banNewLines && (c === 10 || c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)))
      ctx.p++;
    if (banComments || c !== 35)
      break;
    skipComment(ctx);
  }
}

// ../pi/node_modules/smol-toml/dist/struct.js
function parseKey(ctx, end = 61) {
  let startPtr;
  let state = 0;
  let parsed = [];
  let sliceStart;
  let c = ctx.s.charCodeAt(startPtr = ctx.p);
  do {
    if (c === end) {
      if (!state)
        TomlError.x("unexpected end of key", ctx);
      if (state === 1)
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
      return ctx.p++, parsed;
    } else if (c === 46) {
      if (!state)
        TomlError.x("illegal empty bare key", ctx);
      if (state === 1)
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
      state = 0;
    } else if (!state && (c === 34 || c === 39)) {
      if (c === ctx.s.charCodeAt(ctx.p + 1) && c === ctx.s.charCodeAt(ctx.p + 2))
        TomlError.x("illegal quoted key: multiline strings are not allowed", ctx);
      parsed.push(parseString(ctx));
      state = 2;
      ctx.p--;
    } else if (c === 32 || c === 9) {
      if (state === 1) {
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
        state = 2;
      }
    } else if (state === 2 || c < 48 && c !== 45 || c > 57 && c < 65 || c > 90 && c < 97 && c !== 95 || c > 122) {
      TomlError.x("illegal character in key", ctx);
    } else if (!state) {
      state = 1;
      sliceStart = ctx.p;
    }
  } while (c = ctx.s.charCodeAt(++ctx.p));
  TomlError.x("incomplete key-value: cannot find end of key", ctx, startPtr);
}
function parseInlineTable(ctx) {
  let startPtr = ctx.p++;
  let res = /* @__PURE__ */ Object.create(null);
  let seen = /* @__PURE__ */ new Set();
  let c;
  while (ctx.p < ctx.s.length) {
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p)) === 125) {
      ctx.p++;
      return res;
    }
    let k;
    let t = res;
    let hasOwn = false;
    let errPtr = ctx.p;
    let key = parseKey(ctx);
    for (let i2 = 0; i2 < key.length; i2++) {
      if (i2)
        t = hasOwn ? t[k] : t[k] = /* @__PURE__ */ Object.create(null);
      k = key[i2];
      if ((hasOwn = Object.hasOwn(t, k)) && (typeof t[k] !== "object" || seen.has(t[k]))) {
        TomlError.x("trying to redefine an already defined value", ctx, errPtr);
      }
      let unsafe = k === "__proto__";
      if (ctx.uk && (unsafe || k === "constructor")) {
        t = ctx.uk !== 1 && TomlError.x("document contains an unsafe property", ctx, errPtr);
        break;
      }
      if (!hasOwn && unsafe) {
        Object.defineProperty(t, k, { enumerable: true, configurable: true, writable: true });
      }
    }
    if (hasOwn) {
      TomlError.x("trying to redefine an already defined value", ctx, errPtr);
    }
    skipVoid(ctx, true, true);
    let value = extractValue(
      ctx,
      125
      /* } */
    );
    if (t && typeof (t[k] = value) === "object")
      seen.add(value);
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p++)) === 125) {
      return res;
    }
    if (c !== 44)
      TomlError.x("expected comma or end of structure", ctx, ctx.p - 1);
  }
  TomlError.x("unfinished table", ctx, startPtr);
}
function parseArray(ctx) {
  let startPtr = ctx.p++;
  let res = [];
  let c;
  while (ctx.p < ctx.s.length) {
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p)) === 93) {
      ctx.p++;
      return res;
    }
    res.push(extractValue(
      ctx,
      93
      /* ] */
    ));
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p++)) === 93) {
      return res;
    }
    if (c !== 44)
      TomlError.x("expected comma or end of structure", ctx, ctx.p - 1);
  }
  TomlError.x("unfinished array", ctx, startPtr);
}

// ../pi/node_modules/smol-toml/dist/parse.js
function peekTable(ctx, key, table, meta, type) {
  let t = table;
  let m = meta;
  let k;
  let hasOwn = false;
  let state;
  for (let i2 = 0; i2 < key.length; i2++) {
    if (i2) {
      t = hasOwn ? t[k] : t[k] = /* @__PURE__ */ Object.create(null);
      m = (state = m[k]).c;
      if (type === 0 && (state.t === 1 || state.t === 2)) {
        return null;
      }
      if (state.t === 2) {
        let l = t.length - 1;
        t = t[l];
        m = m[l].c;
      }
    }
    k = key[i2];
    if ((hasOwn = Object.hasOwn(t, k)) && m[k]?.t === 0 && m[k]?.d) {
      return null;
    }
    if (!hasOwn) {
      let unsafe = k === "__proto__";
      if (ctx.uk && (unsafe || k === "constructor"))
        return false;
      if (unsafe) {
        Object.defineProperty(t, k, { enumerable: true, configurable: true, writable: true });
        Object.defineProperty(m, k, { enumerable: true, configurable: true, writable: true });
      }
      m[k] = {
        t: i2 < key.length - 1 && type === 2 ? 3 : type,
        d: false,
        i: 0,
        c: /* @__PURE__ */ Object.create(null)
      };
    }
  }
  state = m[k];
  if (state.t !== type && !(type === 1 && state.t === 3)) {
    return null;
  }
  if (type === 2) {
    if (!state.d) {
      state.d = true;
      t[k] = [];
    }
    t[k].push(t = /* @__PURE__ */ Object.create(null));
    state.c[state.i++] = state = { t: 1, d: false, i: 0, c: /* @__PURE__ */ Object.create(null) };
  }
  if (state.d) {
    return null;
  }
  state.d = true;
  if (type === 1) {
    t = hasOwn ? t[k] : t[k] = /* @__PURE__ */ Object.create(null);
  } else if (type === 0 && hasOwn) {
    return null;
  }
  return [k, t, state.c];
}
function validateTablePeek(ctx, peek, ptr) {
  if (peek === null || ctx.uk === 2)
    TomlError.x(peek === null ? "trying to redefine an already defined table or value" : "document contains an unsafe property", ctx, ptr);
}
function parse2(toml, options = {}) {
  let ctx = {
    s: toml,
    p: 0,
    d: options.maxDepth ?? 1e3,
    bi: options.integersAsBigInt ?? false,
    ld: options.useLegacyDate ?? true,
    uk: options.unsafeKeyBehaviour === "throw" ? 2 : options.unsafeKeyBehaviour === "drop" ? 1 : 0
  };
  let res = /* @__PURE__ */ Object.create(null);
  let meta = /* @__PURE__ */ Object.create(null);
  let tmp;
  let skipping = false;
  let tbl = res;
  let m = meta;
  if (toml.charCodeAt(0) === 65279)
    ctx.p++;
  skipVoid(ctx);
  while (ctx.p < toml.length) {
    if (toml.charCodeAt(ctx.p) === 91) {
      let isTableArray = toml.charCodeAt(++ctx.p) === 91;
      tmp = ctx.p += +isTableArray;
      skipping = false;
      let k = parseKey(
        ctx,
        93
        /* ] */
      );
      if (isTableArray) {
        if (toml.charCodeAt(ctx.p) !== 93) {
          TomlError.x("expected end of table array declaration", ctx);
        }
        ctx.p++;
      }
      let p = peekTable(
        ctx,
        k,
        res,
        meta,
        isTableArray ? 2 : 1
        /* Type.EXPLICIT */
      );
      if (!p) {
        validateTablePeek(ctx, p, tmp);
        skipping = true;
      } else {
        m = p[2];
        tbl = p[1];
      }
    } else {
      tmp = ctx.p;
      let k = parseKey(ctx);
      let p = peekTable(
        ctx,
        k,
        tbl,
        m,
        0
        /* Type.DOTTED */
      );
      if (!p && !skipping)
        validateTablePeek(ctx, p, tmp);
      skipVoid(ctx, true, true);
      let v = extractValue(ctx, void 0);
      if (p && !skipping)
        p[1][p[0]] = v;
    }
    skipVoid(ctx, true);
    if (ctx.p < toml.length && (tmp = toml.charCodeAt(ctx.p)) !== 10 && (tmp !== 13 || toml.charCodeAt(ctx.p + 1) !== 10)) {
      TomlError.x("each key-value declaration must be followed by an end-of-line", ctx);
    }
    skipVoid(ctx);
  }
  return res;
}

// ../pi/node_modules/smol-toml/dist/stringify.js
var HAS_WELLFORMED = !!"".isWellFormed;

// ../pi/call-analysis/shell/readers/config-keys.ts
function keyPaths(text, format) {
  if (format === "ini") return iniPaths(text);
  const root = format === "toml" ? tomlRoot(text) : jsonRoot(text);
  if (root === void 0) return void 0;
  const paths = new PathSet();
  for (const [key, value] of Object.entries(root)) addLeafPaths(value, [key], paths);
  return paths.paths;
}
var PathSet = class {
  paths = [];
  #seen = /* @__PURE__ */ new Set();
  /** Appends `path` when it is not in the set yet. */
  add(path2) {
    const id = path2.join("\0");
    if (this.#seen.has(id)) return;
    this.#seen.add(id);
    this.paths.push(path2);
  }
};
function isTable(value) {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}
function addLeafPaths(value, path2, paths) {
  if (isTable(value) && Object.keys(value).length > 0) {
    for (const [key, child] of Object.entries(value)) addLeafPaths(child, [...path2, key], paths);
  } else if (Array.isArray(value) && value.length > 0) {
    for (const element of value) addLeafPaths(element, path2, paths);
  } else {
    paths.add(path2);
  }
}
function tomlRoot(text) {
  try {
    return parse2(text);
  } catch {
    return void 0;
  }
}
function jsonRoot(text) {
  const uncommented = withoutJsonComments(text);
  if (uncommented === void 0) return void 0;
  try {
    const root = JSON.parse(uncommented);
    return isTable(root) ? root : void 0;
  } catch {
    return void 0;
  }
}
var JSON_STRING = /"(?:[^"\\]|\\.)*"?/sy;
function withoutJsonComments(text) {
  let out2 = "";
  let i2 = 0;
  while (i2 < text.length) {
    const c = text[i2];
    if (c === '"') {
      JSON_STRING.lastIndex = i2;
      const end = i2 + JSON_STRING.exec(text)[0].length;
      out2 += text.slice(i2, end);
      i2 = end;
    } else if (text.startsWith("//", i2)) {
      const end = text.indexOf("\n", i2);
      out2 += " ";
      i2 = end === -1 ? text.length : end;
    } else if (text.startsWith("/*", i2)) {
      const end = text.indexOf("*/", i2 + 2);
      if (end === -1) return void 0;
      out2 += " ";
      i2 = end + 2;
    } else {
      out2 += c;
      i2 += 1;
    }
  }
  return out2;
}
var SPACE = "[ \\t\\n\\v\\f\\r]";
var TRIM = new RegExp(`^${SPACE}+|${SPACE}+$`, "g");
var INDENT = new RegExp(`^${SPACE}`);
var KEY = new RegExp(`^(.*?)${SPACE}*[=:]`, "s");
function iniPaths(text) {
  const paths = new PathSet();
  const sections = [];
  const keyedSections = /* @__PURE__ */ new Set();
  const defaultKeys = [];
  let section;
  let inValue = false;
  const closeSection = () => {
    if (section !== void 0 && !keyedSections.has(section)) paths.add([section]);
  };
  for (const line of text.split("\n")) {
    const trimmed = line.replace(TRIM, "");
    const indented = INDENT.test(line);
    const header = /^\[(.+)\]$/s.exec(trimmed)?.[1];
    const key = KEY.exec(trimmed)?.[1];
    if (trimmed === "" || /^[#;]/.test(trimmed) || indented && inValue) continue;
    if (indented) return void 0;
    if (header !== void 0) {
      closeSection();
      section = header;
      inValue = false;
      sections.push(header);
    } else if (section !== void 0 && key) {
      const lowered = key.toLowerCase();
      inValue = true;
      keyedSections.add(section);
      paths.add([section, lowered]);
      if (section === "DEFAULT") defaultKeys.push(lowered);
    } else {
      return void 0;
    }
  }
  closeSection();
  for (const name2 of sections) {
    if (name2 !== "DEFAULT") for (const defaultKey of defaultKeys) paths.add([name2, defaultKey]);
  }
  return paths.paths;
}

// ../pi/call-analysis/shell/readers/just.ts
var strict = { additionalProperties: false };
var Empty = build_default.Array(build_default.Unknown(), { maxItems: 0 });
var Any2 = build_default.Optional(build_default.Unknown());
var InertAttribute = build_default.Union([
  build_default.Literal("private"),
  build_default.Literal("no-exit-message"),
  build_default.Literal("default"),
  build_default.Object({ doc: build_default.String() }, strict),
  build_default.Object({ group: build_default.String() }, strict)
]);
var Line = build_default.Array(build_default.Union([build_default.String(), build_default.Tuple([build_default.Unknown()])]));
var PlainRecipe = build_default.Object(
  {
    attributes: build_default.Array(InertAttribute),
    body: build_default.Array(Line),
    dependencies: build_default.Array(build_default.Object({ arguments: Empty, recipe: build_default.String() }, strict)),
    doc: Any2,
    name: Any2,
    parameters: Empty,
    priors: build_default.Integer({ minimum: 0 }),
    private: Any2,
    quiet: Any2,
    namepath: Any2,
    shebang: build_default.Literal(false)
  },
  strict
);
var PlainAlias = build_default.Object({ attributes: build_default.Array(build_default.Literal("private")), name: Any2, target: build_default.String() }, strict);
var PlainDump = build_default.Object(
  {
    assignments: build_default.Record(build_default.String(), build_default.Object({ eager: Any2, export: build_default.Literal(false), name: Any2, private: Any2, value: build_default.Unknown() }, strict)),
    first: Any2,
    doc: Any2,
    groups: Any2,
    module_path: Any2,
    modules: build_default.Object({}, strict),
    aliases: build_default.Record(build_default.String(), build_default.Unknown()),
    recipes: build_default.Record(build_default.String(), build_default.Unknown()),
    settings: build_default.Unknown(),
    source: Any2,
    unexports: Empty,
    warnings: Any2
  },
  strict
);
var DEFAULT_SETTINGS = {
  allow_duplicate_recipes: false,
  allow_duplicate_variables: false,
  default_list: false,
  default_script: false,
  dotenv_command: [],
  dotenv_load: false,
  dotenv_override: false,
  dotenv_required: false,
  export: false,
  fallback: false,
  guards: false,
  ignore_comments: false,
  lazy: false,
  lists: false,
  no_cd: false,
  no_exit_message: false,
  positional_arguments: false,
  quiet: false,
  unstable: false,
  windows_powershell: false
};
function withoutNulls(value) {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== null).map(([k, v]) => [k, withoutNulls(v)])
  );
}
var own = (record, key) => Object.hasOwn(record, key) ? record[key] : void 0;
function evaluate(expression, assignments, values) {
  if (typeof expression === "string") return expression;
  if (!Array.isArray(expression)) return void 0;
  const [op, ...args2] = expression;
  if (op === "variable" && args2.length === 1 && typeof args2[0] === "string") {
    const name2 = args2[0];
    if (values.has(name2)) return values.get(name2);
    const assignment = own(assignments, name2);
    values.set(name2, void 0);
    const value = assignment && evaluate(assignment.value, assignments, values);
    values.set(name2, value);
    return value;
  }
  if (op === "concatenate" && args2.length === 2) {
    const lhs = evaluate(args2[0], assignments, values);
    const rhs = evaluate(args2[1], assignments, values);
    return lhs !== void 0 && rhs !== void 0 ? lhs + rhs : void 0;
  }
  return void 0;
}
function evaluateLine(line, continued, evaluateIn) {
  let text = "";
  for (const [i2, fragment] of line.entries()) {
    let part;
    if (typeof fragment === "string") {
      part = fragment.replaceAll("{{{{", "{{");
      if (continued && i2 === 0) {
        part = part.replace(/^[ \t\n\v\f\r]*/, "");
        if (part.charCodeAt(0) > 127) return void 0;
      }
    } else {
      part = evaluateIn(fragment[0]);
    }
    if (part === void 0) return void 0;
    text += part;
  }
  return text;
}
function bodyCommands(body2, evaluateIn) {
  const commands = [];
  let i2 = 0;
  while (i2 < body2.length) {
    const head2 = body2[i2][0];
    const lead = typeof head2 === "string" ? head2 : "";
    const sigils = Number(/^-?@/.test(lead)) + Number(/^@?-/.test(lead));
    let command = "";
    let continued = false;
    do {
      const line = body2[i2];
      const text = evaluateLine(line, continued, evaluateIn);
      if (text === void 0) return void 0;
      const last = line.at(-1);
      continued = typeof last === "string" && last.endsWith("\\");
      command += continued ? text.slice(0, -1) : text;
      i2++;
    } while (continued && i2 < body2.length);
    command = command.slice(sigils);
    if (command !== "") commands.push(command);
  }
  return commands;
}
function resolveName(dump, name2) {
  if (own(dump.recipes, name2) !== void 0) return name2;
  const alias = own(dump.aliases, name2);
  return value_default.Check(PlainAlias, alias) ? alias.target : void 0;
}
function recipeCommands(dump, names) {
  const value = withoutNulls(dump);
  if (!value_default.Check(PlainDump, value) || !value_default.Equal(value.settings, DEFAULT_SETTINGS)) return void 0;
  const { assignments, recipes } = value;
  const values = /* @__PURE__ */ new Map();
  const evaluateIn = (expression) => evaluate(expression, assignments, values);
  if (Object.values(assignments).some((a) => evaluateIn(a.value) === void 0)) return void 0;
  const commands = [];
  const active = /* @__PURE__ */ new Set();
  const run4 = (name2, ran2) => {
    if (ran2.has(name2)) return true;
    const recipe = own(recipes, name2);
    if (active.has(name2) || !value_default.Check(PlainRecipe, recipe) || recipe.priors > recipe.dependencies.length) return false;
    const body2 = bodyCommands(recipe.body, evaluateIn);
    if (body2 === void 0) return false;
    active.add(name2);
    const prior = recipe.dependencies.slice(0, recipe.priors);
    if (!prior.every((d) => run4(d.recipe, ran2))) return false;
    commands.push(...body2);
    const subsequentRan = /* @__PURE__ */ new Set();
    if (!recipe.dependencies.slice(recipe.priors).every((d) => run4(d.recipe, subsequentRan))) return false;
    active.delete(name2);
    ran2.add(name2);
    return true;
  };
  const operands = names.length > 0 ? names : [value.first];
  const ran = /* @__PURE__ */ new Set();
  for (const name2 of operands) {
    const recipeName = typeof name2 === "string" ? resolveName(value, name2) : void 0;
    if (recipeName === void 0 || !run4(recipeName, ran)) return void 0;
  }
  return commands;
}

// ../pi/call-analysis/shell/readers/make.ts
var DIRECTIVES = /* @__PURE__ */ new Set([
  "include",
  "-include",
  "sinclude",
  "load",
  "-load",
  "ifeq",
  "ifneq",
  "ifdef",
  "ifndef",
  "else",
  "endif",
  "define",
  "endef",
  "export",
  "unexport",
  "override",
  "private",
  "undefine",
  "vpath"
]);
var NAME = /^[A-Za-z0-9_.-]+$/;
var AUTOMATIC = /* @__PURE__ */ new Set(["@", "<", "^"]);
var words = (text) => text.match(/[^ \t\n\v\f\r]+/g) ?? [];
var trim = (text) => text.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, "");
function expand(text, lookup) {
  let expanded = "";
  let i2 = 0;
  for (; ; ) {
    const dollar = text.indexOf("$", i2);
    if (dollar < 0) return expanded + text.slice(i2);
    expanded += text.slice(i2, dollar);
    const open = text[dollar + 1] ?? "";
    let name2;
    if (open === "$") {
      expanded += "$";
      i2 = dollar + 2;
      continue;
    }
    if (open === "(" || open === "{") {
      const close = text.indexOf(open === "(" ? ")" : "}", dollar + 2);
      if (close < 0) return void 0;
      name2 = text.slice(dollar + 2, close);
      i2 = close + 1;
    } else {
      name2 = open;
      i2 = dollar + 2;
    }
    const value = NAME.test(name2) || AUTOMATIC.has(name2) ? lookup(name2) : void 0;
    if (value === void 0) return void 0;
    expanded += value;
  }
}
function scopeLookup(vars, automatic) {
  const active = /* @__PURE__ */ new Set();
  const lookup = (name2) => {
    if (AUTOMATIC.has(name2)) return automatic?.[name2];
    const v = vars.get(name2);
    if (!v?.recursive) return v?.value;
    if (active.has(name2)) return void 0;
    active.add(name2);
    const value = expand(v.value, lookup);
    active.delete(name2);
    return value;
  };
  return lookup;
}
function assigned(base, op, value, lookup) {
  if (op === "=") return { value, recursive: true };
  if (op === ":=") base = void 0;
  else if (op !== "+=" || !base) return void 0;
  if (base?.recursive) return { value: `${base.value} ${value}`, recursive: true };
  const expanded = expand(value, lookup);
  if (expanded === void 0) return void 0;
  return { value: base ? `${base.value} ${expanded}` : expanded, recursive: false };
}
function scopedVars(globals, scopes) {
  const vars = new Map(globals);
  for (const entry of scopes.flat()) {
    if ("var" in entry) {
      vars.set(entry.name, entry.var);
      continue;
    }
    const base = vars.get(entry.name);
    if (!base) return void 0;
    const text = base.recursive ? base.value : base.value.replaceAll("$", () => "$$");
    vars.set(entry.name, { value: `${text} ${entry.append}`, recursive: true });
  }
  return vars;
}
function allExpand(globals, scopes, lookup) {
  const names = [...globals.keys(), ...scopes.flat().map((entry) => entry.name)];
  return names.every((name2) => lookup(name2) !== void 0);
}
function findOutsideRefs(text, chars) {
  for (let i2 = 0; i2 < text.length; ) {
    const c = text[i2];
    const open = text[i2 + 1];
    if (c === "$" && (open === "(" || open === "{")) {
      const close = text.indexOf(open === "(" ? ")" : "}", i2 + 2);
      i2 = close < 0 ? text.length : close + 1;
    } else if (c === "$") {
      i2 += 2;
    } else if (chars.includes(c)) {
      return i2;
    } else {
      i2 += 1;
    }
  }
  return void 0;
}
function splitAssignment(text) {
  const at = findOutsideRefs(text, ":=");
  if (at === void 0) return void 0;
  let op;
  let nameEnd;
  if (text[at] === "=") {
    const prefix2 = text[at - 1] ?? "";
    op = /^[+?!]$/.test(prefix2) ? `${prefix2}=` : "=";
    nameEnd = at - op.length + 1;
  } else {
    const colon = /^::?=/.exec(text.slice(at));
    if (!colon) return void 0;
    op = colon[0];
    nameEnd = at;
  }
  const value = text.slice(nameEnd + op.length).replace(/^[ \t\n\v\f\r]+/, "");
  return { name: trim(text.slice(0, nameEnd)), op, value };
}
function stripDotSlash(name2) {
  while (/^\.\/./.test(name2)) name2 = name2.slice(2).replace(/^\/+/, "");
  return name2;
}
function fileWords(text) {
  if (text === void 0) return void 0;
  const names = words(text).map(stripDotSlash);
  return names.some((name2) => name2 === "" || /[%*?[\]()~:=;|#\\]/.test(name2)) ? void 0 : names;
}
function stripComment(line) {
  let text = "";
  for (let i2 = 0; ; ) {
    const hash = line.indexOf("#", i2);
    if (hash < 0) return text + line.slice(i2);
    const segment = line.slice(i2, hash);
    const nBackslashes = segment.length - segment.replace(/\\+$/, "").length;
    text += line.slice(i2, hash - nBackslashes) + "\\".repeat(Math.floor(nBackslashes / 2));
    if (nBackslashes % 2 === 0) return text;
    text += "#";
    i2 = hash + 1;
  }
}
function continues(line) {
  return (line.length - line.replace(/\\+$/, "").length) % 2 === 1;
}
function readLine(mk, line, makefile, settable) {
  const first = /^[ \t\n\v\f\r]*([^ \t\n\v\f\r]+)/.exec(line)?.[1];
  if (first !== void 0 && DIRECTIVES.has(first)) return void 0;
  const lookup = scopeLookup(mk.vars);
  const assignment = splitAssignment(line);
  if (assignment) {
    const { name: name2, op, value } = assignment;
    const v = settable(name2) ? assigned(mk.vars.get(name2), op, value, lookup) : void 0;
    if (!v) return void 0;
    mk.vars.set(name2, v);
    return {};
  }
  const colon = findOutsideRefs(line, ":");
  if (colon === void 0 || line[colon + 1] === ":") return void 0;
  const targets = fileWords(expand(line.slice(0, colon), lookup));
  if (!targets?.length) return void 0;
  for (const target of targets) {
    const special = target.startsWith(".") && !(target === ".PHONY" && targets.length === 1);
    if (special || target === makefile || target.endsWith("&")) return void 0;
    mk.mentioned.add(target);
  }
  const rest = line.slice(colon + 1);
  const targetAssignment = splitAssignment(rest);
  if (targetAssignment) {
    const { name: name2, op, value } = targetAssignment;
    const v = op === "+=" ? void 0 : assigned(void 0, op, value, lookup);
    const entry = op === "+=" ? { name: name2, append: value } : v && { name: name2, var: v };
    if (!settable(name2) || !entry) return void 0;
    for (const target of targets) mk.targetVars.set(target, [...mk.targetVars.get(target) ?? [], entry]);
    return {};
  }
  if (findOutsideRefs(rest, ":;|") !== void 0) return void 0;
  const prerequisites = fileWords(expand(rest, lookup));
  if (!prerequisites || prerequisites.some((p) => p.startsWith("-l"))) return void 0;
  for (const prerequisite of prerequisites) mk.mentioned.add(prerequisite);
  const rule = { targets, prerequisites };
  mk.rules.push(rule);
  return { rule };
}
function parse3(text, makefile, settable) {
  const mk = { vars: /* @__PURE__ */ new Map(), rules: [], targetVars: /* @__PURE__ */ new Map(), mentioned: /* @__PURE__ */ new Set() };
  const lines = text.split("\n");
  let rule;
  for (let i2 = 0; i2 < lines.length; i2++) {
    let line = lines[i2];
    const recipe = line.startsWith("	");
    if (recipe && !rule) return void 0;
    if (recipe) line = line.slice(1);
    while (continues(line)) {
      const next = lines[++i2];
      if (next === void 0) return void 0;
      line = recipe ? `${line}
${next.replace(/^\t/, "")}` : `${line.slice(0, -1).replace(/[ \t\n\v\f\r]+$/, "")} ${next.replace(/^[ \t\n\v\f\r]+/, "")}`;
    }
    if (recipe && rule) {
      rule.recipe = [...rule.recipe ?? [], line];
      continue;
    }
    line = stripComment(line);
    if (!/[^ \t\n\v\f\r]/.test(line)) continue;
    const read = readLine(mk, line, makefile, settable);
    if (!read) return void 0;
    rule = read.rule;
  }
  return mk;
}
function mergeRules(rules) {
  const merged = /* @__PURE__ */ new Map();
  for (const rule of rules) {
    for (const target of rule.targets) {
      const entry = merged.get(target) ?? { first: [], rest: [] };
      merged.set(target, entry);
      if (rule.recipe && entry.recipe) return void 0;
      if (rule.recipe) {
        entry.recipe = rule.recipe;
        entry.first = rule.prerequisites;
      } else {
        entry.rest.push(...rule.prerequisites);
      }
    }
  }
  const targets = /* @__PURE__ */ new Map();
  for (const [name2, { first, rest, recipe }] of merged) {
    targets.set(name2, { prerequisites: [.../* @__PURE__ */ new Set([...first, ...rest])], recipe });
  }
  return targets;
}
function patternStem(pattern, name2) {
  const percent = pattern.indexOf("%");
  if (percent < 0) return void 0;
  const prefix2 = pattern.slice(0, percent);
  const suffix = pattern.slice(percent + 1);
  if (name2.length <= prefix2.length + suffix.length || !name2.startsWith(prefix2) || !name2.endsWith(suffix)) return void 0;
  return name2.slice(prefix2.length, name2.length - suffix.length);
}
function buildable(path2, patterns, known, inUse = /* @__PURE__ */ new Set(), depth = 0) {
  const slash = path2.lastIndexOf("/") + 1;
  const dir = path2.slice(0, slash);
  return patterns.some((rule, i2) => {
    if (inUse.has(i2) || depth > 0 && rule.target === "%" && !rule.terminal) return false;
    const slashed = rule.target.includes("/");
    const stem = patternStem(rule.target, slashed ? path2 : path2.slice(slash));
    if (stem === void 0) return false;
    inUse.add(i2);
    const applies = rule.prerequisites.every((pattern) => {
      const prerequisite = pattern.includes("%") ? (slashed ? "" : dir) + pattern.replace("%", () => stem) : pattern;
      return known(prerequisite) || !rule.terminal && buildable(prerequisite, patterns, known, inUse, depth + 1);
    });
    inUse.delete(i2);
    return applies;
  });
}
function defaultGoal(mk) {
  if (mk.vars.has(".DEFAULT_GOAL")) {
    const goals = fileWords(scopeLookup(mk.vars)(".DEFAULT_GOAL"));
    return goals?.length === 1 ? goals[0] : void 0;
  }
  return mk.rules.flatMap((rule) => rule.targets).find((target) => !target.startsWith("."));
}
function recipeCommands2(text, targets, builtins, exists, makefile, isSafeName) {
  const makefileName = stripDotSlash(makefile);
  const settable = (name2) => NAME.test(name2) && (name2 === ".DEFAULT_GOAL" || isSafeName(name2));
  const mk = parse3(text, makefileName, settable);
  const rules = mk && mergeRules(mk.rules);
  if (!mk || !rules) return void 0;
  const known = (path2) => mk.mentioned.has(path2) || exists(path2);
  const phonyRule = rules.get(".PHONY");
  if (phonyRule?.recipe || buildable(makefileName, builtins, known)) return void 0;
  const phony = new Set(phonyRule?.prerequisites);
  const commands = [];
  const done = /* @__PURE__ */ new Set();
  const active = /* @__PURE__ */ new Set();
  const build2 = (target, scopes) => {
    if (done.has(target)) return true;
    const rule = rules.get(target);
    const recipe = rule?.recipe;
    const unbuildable = !phony.has(target) && !recipe && (buildable(target, builtins, known) || !(rule || exists(target)));
    if (active.has(target) || unbuildable) return false;
    active.add(target);
    const own2 = mk.targetVars.get(target);
    const inner2 = own2 ? [...scopes, own2] : scopes;
    const prerequisites = rule?.prerequisites ?? [];
    if (!prerequisites.every((prerequisite) => build2(prerequisite, inner2))) return false;
    const vars = scopedVars(mk.vars, inner2);
    if (!vars) return false;
    const lookup = scopeLookup(vars, { "@": target, "<": prerequisites[0] ?? "", "^": prerequisites.join(" ") });
    if (recipe && !allExpand(mk.vars, inner2, lookup)) return false;
    for (const line of recipe ?? []) {
      const command = expand(line, lookup);
      if (command === void 0) return false;
      const prefix2 = /^[ \t\n\v\f\r@+-]*/.exec(command)?.[0] ?? "";
      if (prefix2.includes("+")) return false;
      if (command.length > prefix2.length) commands.push(command.slice(prefix2.length));
    }
    active.delete(target);
    done.add(target);
    return true;
  };
  const goal = defaultGoal(mk);
  const goals = targets.length > 0 ? fileWords(targets.join(" ")) ?? [] : goal === void 0 ? [] : [goal];
  if (goals.length !== Math.max(targets.length, 1)) return void 0;
  return goals.every((g) => build2(g, [])) ? commands : void 0;
}
function suffixRules(name2, suffixes) {
  const rules = [];
  if (suffixes.has(name2)) rules.push({ target: "%", prerequisites: [`%${name2}`], terminal: false });
  for (let k = 1; k < name2.length; k++) {
    const from = name2.slice(0, k);
    const to = name2.slice(k);
    if (suffixes.has(from) && suffixes.has(to)) rules.push({ target: `%${to}`, prerequisites: [`%${from}`], terminal: false });
  }
  return rules;
}
function builtinPatterns(dump) {
  const suffixes = new Set(words(/\n\.SUFFIXES:([^\n]*)/.exec(dump)?.[1] ?? ""));
  const rules = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (rule) => {
    const key = `${rule.target}:${rule.prerequisites.join(" ")}`;
    if (seen.has(key)) return;
    seen.add(key);
    rules.push(rule);
  };
  let header;
  for (const line of dump.split("\n")) {
    if (line.startsWith("	") && header) {
      for (const name2 of words(header.targets)) {
        if (name2.includes("%")) add({ target: name2, prerequisites: words(header.rest), terminal: header.colons === "::" });
        else if (trim(header.rest) === "") suffixRules(name2, suffixes).forEach(add);
      }
      header = void 0;
    } else if (!/^[#\t]/.test(line)) {
      const match2 = /^([^# \t\n\v\f\r=:][^=:]*)(::?)([^=]*)$/.exec(line);
      header = match2 ? { targets: match2[1], colons: match2[2], rest: match2[3] } : void 0;
    }
  }
  return rules;
}

// ../pi/call-analysis/shell/readers/index.ts
var MAX_READ_BYTES = 64 * 1024;
var SUBPROCESS_TIMEOUT_MS = 2e3;
function readRegularFile(path2) {
  let fd;
  try {
    fd = openSync(path2, "r");
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_READ_BYTES) return void 0;
    const buf = Buffer.alloc(st.size);
    const n = readSync(fd, buf, 0, st.size, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return void 0;
  } finally {
    if (fd !== void 0) closeSync(fd);
  }
}
var nodeFileAccess = {
  realpath: (path2) => {
    try {
      return realpathSync(path2);
    } catch {
      return void 0;
    }
  },
  exists: (path2) => statSync2(path2, { throwIfNoEntry: false }) !== void 0,
  readFile: readRegularFile,
  isDirectory: (path2) => statSync2(path2, { throwIfNoEntry: false })?.isDirectory() ?? false,
  isFile: (path2) => statSync2(path2, { throwIfNoEntry: false })?.isFile() ?? false
};
function run2(cmd, args2, cwd) {
  const result = spawnSync(cmd, args2, { cwd, encoding: "utf8", timeout: SUBPROCESS_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) return void 0;
  return { status: result.status, stdout: result.stdout };
}
var hasUnreadWord = (words2) => words2.some((w) => w.knowledge !== "static" || w.text.startsWith("-") || w.text.includes("="));
function searchFile(name2, dirs, cwd, read) {
  for (const dir of dirs) {
    if (!dir.startsWith("/") && cwd === void 0) return void 0;
    const path2 = posix2.join(dir.startsWith("/") ? dir : posix2.join(cwd, dir), name2);
    const bytes = read(path2);
    if (bytes === false) return void 0;
    if (bytes !== void 0) return path2;
  }
  return void 0;
}
function shellReader(name2) {
  const isSource = name2 === "source" || name2 === ".";
  return (words2, cwd, read, _memo, searchPath) => {
    const operand = scriptFileSource(name2, words2);
    if (operand === void 0) return void 0;
    let path2;
    if (isSource && !operand.includes("/")) path2 = searchFile(operand, name2 === "source" ? [".", ...searchPath] : searchPath, cwd, read);
    else if (operand.startsWith("/")) path2 = posix2.normalize(operand);
    else if (cwd !== void 0) path2 = posix2.join(cwd, operand);
    if (path2 === void 0) return void 0;
    if (isSource && read(`${path2}.zwc`) !== void 0) return void 0;
    const text = read(path2);
    return typeof text === "string" ? { dir: cwd, commands: [text] } : void 0;
  };
}
var makeBuiltins;
var MAKEFILE_NAMES = ["GNUmakefile", "makefile", "Makefile"];
var makeReader = (words2, cwd, read) => {
  if (cwd === void 0 || hasUnreadWord(words2)) return void 0;
  for (const name2 of MAKEFILE_NAMES) {
    const text = read(posix2.join(cwd, name2));
    if (text === void 0) continue;
    if (text === false) return void 0;
    if (!makeBuiltins) {
      const dump = run2("make", ["-p", "-f", "/dev/null"]);
      if (!dump?.stdout) return void 0;
      makeBuiltins = builtinPatterns(dump.stdout);
    }
    const commands = recipeCommands2(
      text,
      words2.map((w) => w.text),
      makeBuiltins,
      // A file of unknown bytes may exist.
      (path2) => read(posix2.join(cwd, path2)) !== void 0,
      name2,
      isSafeVarName
    );
    return commands ? { dir: cwd, commands } : void 0;
  }
  return void 0;
};
var justfileHidesText = (text) => /(?<![\w])x['"]/.test(text) || /(^|\n)\s*import[\s?]/.test(text);
var justReader = (words2, cwd, read, memo) => {
  if (cwd === void 0 || hasUnreadWord(words2)) return void 0;
  const key = `just\0${cwd}`;
  if (!memo.has(key)) {
    const result = run2("just", ["--dump", "--dump-format", "json"], cwd);
    let dump2;
    try {
      dump2 = result?.status === 0 ? JSON.parse(result.stdout) : void 0;
    } catch {
      dump2 = void 0;
    }
    memo.set(key, dump2);
  }
  const dump = memo.get(key);
  const source = dump?.source;
  if (typeof source !== "string") return void 0;
  const text = readRegularFile(source);
  if (text === void 0 || read(source) !== text || justfileHidesText(text)) return void 0;
  const commands = recipeCommands(
    dump,
    words2.map((w) => w.text)
  );
  return commands ? { dir: posix2.dirname(source), commands } : void 0;
};
var READERS = new Map([
  ["make", makeReader],
  ["just", justReader],
  ...[...SHELL_C_COMMANDS, "source", "."].map((n) => [n, shellReader(n)])
]);
function globRegExp(glob) {
  let re = "";
  for (let i2 = 0; i2 < glob.length; i2++) {
    const c = glob[i2];
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i2);
      if (end < 0) re += "\\{";
      else {
        re += `(?:${glob.slice(i2 + 1, end).split(",").map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
        i2 = end;
      }
    } else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "is");
}
function underAny(keyPath, prefixes) {
  const dotted = `${keyPath.join(".")}.`;
  return prefixes.some((prefix2) => {
    const pattern = `${prefix2}.`.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^.]+");
    return new RegExp(`^${pattern}`, "s").test(dotted);
  });
}
function fileMatches(item, path2) {
  if (!item.keys && !item.except_keys) return true;
  const text = readRegularFile(path2);
  const paths = text === void 0 || !item.format ? void 0 : keyPaths(text, item.format);
  if (!paths) return true;
  return paths.some((p) => item.keys !== void 0 && underAny(p, item.keys) || item.except_keys !== void 0 && !underAny(p, item.except_keys));
}
function globFiles(dir, glob) {
  const search = posix2.join(dir, posix2.dirname(glob));
  const re = globRegExp(posix2.basename(glob));
  try {
    return readdirSync(search, { withFileTypes: true }).filter((e) => !e.isDirectory() && re.test(e.name)).map((e) => posix2.join(search, e.name));
  } catch {
    return [];
  }
}
function anchorDir(item, words2, cwd) {
  if (item.anchor !== "operand") return cwd;
  const dirs = [];
  for (const w of words2) {
    if (w.knowledge !== "static") return void 0;
    if (w.text.startsWith("-")) continue;
    const path2 = w.text.startsWith("/") ? w.text : posix2.join(cwd, w.text);
    if (nodeFileAccess.isDirectory(path2)) dirs.push(path2);
  }
  return dirs.length === 1 ? dirs[0] : void 0;
}
function runsCode(items, words2, cwd) {
  return items.some((item) => {
    const anchor = anchorDir(item, words2, cwd);
    if (anchor === void 0) return true;
    const dirs = [anchor];
    for (let d = anchor; item.up && d !== "/"; ) {
      d = posix2.dirname(d);
      dirs.push(d);
    }
    return dirs.some((dir) => globFiles(dir, item.path).some((path2) => fileMatches(item, path2)));
  });
}

// ../pi/call-analysis/shell/walk.ts
import { posix as posix3 } from "node:path";

// ../pi/call-analysis/python-writes.ts
var MODULE_OPEN = /* @__PURE__ */ new Set(["gzip", "bz2", "lzma", "io", "codecs"]);
var PARSE_TIMEOUT_MS2 = 1e3;
var MAX_RESOLVE_DEPTH = 4;
function openMode(mode) {
  if (mode.includes("a")) return "append";
  if (mode.includes("w") || mode.includes("x")) return "truncate";
  return "modify";
}
function stringValue(node) {
  if (node?.type !== "string") return void 0;
  const parts2 = node.children.filter((c) => c.type !== "string_start" && c.type !== "string_end");
  if (parts2.length === 0) return "";
  return parts2.length === 1 && parts2[0].type === "string_content" ? parts2[0].text : void 0;
}
function callArgs(call) {
  const positional = [];
  const keyword = /* @__PURE__ */ new Map();
  for (const arg of call.childForFieldName("arguments")?.namedChildren ?? []) {
    if (arg.type === "keyword_argument") {
      const name2 = arg.childForFieldName("name");
      const value = arg.childForFieldName("value");
      if (name2 && value) keyword.set(name2.text, value);
    } else if (arg.type !== "comment") {
      positional.push(arg);
    }
  }
  return { positional, keyword };
}
function callee(call) {
  const fn = call.childForFieldName("function");
  if (fn?.type === "identifier") return { name: fn.text };
  if (fn?.type === "attribute") return { name: fn.childForFieldName("attribute")?.text, object: fn.childForFieldName("object") ?? void 0 };
  return {};
}
function scan(root) {
  const bindings2 = /* @__PURE__ */ new Map();
  const calls = [];
  const bind = (name2, value) => {
    if (name2?.type !== "identifier") return;
    const values = bindings2.get(name2.text) ?? [];
    values.push(value ?? void 0);
    bindings2.set(name2.text, values);
  };
  const stack = [[root, false]];
  while (stack.length) {
    const [node, inFunction] = stack.pop();
    const t = node.type;
    if (t === "assignment" || t === "augmented_assignment") {
      bind(node.childForFieldName("left"), t === "assignment" && !inFunction ? node.childForFieldName("right") : void 0);
    } else if (t === "for_statement") {
      bind(node.childForFieldName("left"));
    } else if (t === "as_pattern_target") {
      bind(node.namedChild(0));
    } else if (t === "function_definition" || t === "lambda") {
      for (const param of node.childForFieldName("parameters")?.namedChildren ?? []) {
        bind(param.type === "identifier" ? param : param.childForFieldName("name") ?? param.namedChild(0));
      }
    } else if (t === "call") {
      calls.push(node);
    }
    const inner2 = inFunction || t === "function_definition" || t === "lambda";
    for (const child of node.namedChildren) stack.push([child, inner2]);
  }
  return { bindings: bindings2, calls };
}
function pythonWrites(parser, code, dynamic) {
  const start3 = Date.now();
  const tree = parser.parse(code, null, { progressCallback: () => Date.now() - start3 > PARSE_TIMEOUT_MS2 });
  if (!tree) return { targets: [], reads: false };
  try {
    if (tree.rootNode.hasError) return { targets: [], reads: false };
    const { bindings: bindings2, calls } = scan(tree.rootNode);
    const resolve3 = (node, depth) => {
      if (!node || depth > MAX_RESOLVE_DEPTH) return void 0;
      if (node.type === "string") return stringValue(node);
      if (node.type === "call") {
        const { name: name2 } = callee(node);
        return name2 === "Path" || name2 === "PurePath" ? resolve3(callArgs(node).positional[0], depth + 1) : void 0;
      }
      if (node.type === "identifier") {
        const values = bindings2.get(node.text);
        return values?.length === 1 ? resolve3(values[0], depth + 1) : void 0;
      }
      return void 0;
    };
    const targets = [];
    let reads = false;
    for (const call of calls.sort((a, b) => a.startIndex - b.startIndex)) {
      const { name: name2, object } = callee(call);
      let target;
      let mode;
      if (name2 === "write_text" || name2 === "write_bytes") {
        target = object;
        mode = "truncate";
      } else if (name2 === "read_text" || name2 === "read_bytes") {
        reads = true;
      } else if (name2 === "open") {
        const { positional, keyword } = callArgs(call);
        const builtin = !object || MODULE_OPEN.has(object.text);
        target = builtin ? positional[0] : object;
        const modeNode = keyword.get("mode") ?? (builtin ? positional[1] : positional[0]);
        const text = stringValue(modeNode);
        const isMode = text !== void 0 && /^[rwaxbtU+]+$/.test(text);
        const writes = isMode && /[wax+]/.test(text);
        if (writes) mode = openMode(text);
        reads ||= !modeNode || isMode && !writes;
      }
      if (mode === void 0) continue;
      let path2 = resolve3(target, 0);
      if (path2 !== void 0 && dynamic && /[$`]/.test(path2)) path2 = void 0;
      if (path2?.startsWith("~")) path2 = `./${path2}`;
      targets.push(path2 === void 0 ? { mode } : { path: path2, mode });
    }
    return { targets, reads };
  } finally {
    tree.delete();
  }
}

// ../pi/call-analysis/shell/words.ts
import { homedir as homedir2 } from "node:os";
function isSafeLiteral(text) {
  return /^[\w\-./=:+@,]+$/.test(text);
}
function deliver(node, env, arithmeticStatic = false) {
  const known = knownValue(node, env);
  if (known !== void 0) return { text: known, knowledge: "static" };
  const lead = leadingWord(node);
  if (lead !== void 0 && (/^~(?![/]|$)/.test(lead) || /^=./.test(lead))) return { text: node.text, knowledge: "dynamic" };
  const t = node.type;
  if (t === "concatenation") {
    const joined = resolvedConcatenation(node, env);
    if (joined !== void 0) return { text: joined, knowledge: "static" };
  }
  if (t === "arithmetic_expansion" || t === "string" || t === "concatenation" || DYNAMIC_TYPES.has(t)) {
    if (isDynamic(node, arithmeticStatic)) {
      return { text: node.text, knowledge: t === "string" && isSingleWord(node) ? "single" : "dynamic" };
    }
    if (node.descendantsOfType("arithmetic_expansion").length > 0) return { text: node.text, knowledge: "static" };
  }
  const text = literalText(node);
  return text === void 0 ? void 0 : { text, knowledge: "static" };
}
function unquotedText(node) {
  switch (node.type) {
    case "word":
      return unescapeUnquoted(node.text);
    case "raw_string":
      return node.text.slice(1, -1);
    case "ansi_c_string":
      return ansiCText(node.text) ?? node.text;
    case "string":
      return node.text.startsWith('"') && node.text.endsWith('"') ? unescapeDoubleQuoted(node.text.slice(1, -1)) : node.text;
    case "concatenation": {
      let text = "";
      let at = node.startIndex;
      for (const part of node.namedChildren) {
        text += node.text.slice(at - node.startIndex, part.startIndex - node.startIndex) + unquotedText(part);
        at = part.endIndex;
      }
      return text + node.text.slice(at - node.startIndex);
    }
    default:
      return node.text;
  }
}
var DYNAMIC_TYPES = /* @__PURE__ */ new Set([
  "glob_pattern",
  "brace_expression",
  "variable_ref",
  "simple_expansion",
  "expansion",
  "command_substitution",
  "process_substitution"
]);
function isDynamic(node, arithmeticStatic) {
  const t = node.type;
  if (t === "arithmetic_expansion") return !arithmeticStatic;
  if (DYNAMIC_TYPES.has(t)) return true;
  if (t === "string") {
    return node.namedChildren.some((c) => !(c.type === "string_content" || c.type === "arithmetic_expansion" && arithmeticStatic));
  }
  if (t === "concatenation") return node.namedChildren.some((c) => isDynamic(c, arithmeticStatic));
  return false;
}
function literalText(node, leading = true) {
  switch (node.type) {
    case "word":
      return leading && /^~(\/|$)/.test(node.text) ? homedir2() + unescapeUnquoted(node.text.slice(1)) : unescapeUnquoted(node.text);
    case "number":
      return node.text;
    case "raw_string":
      return node.text.slice(1, -1);
    case "ansi_c_string":
      return ansiCText(node.text);
    case "string":
      return isStaticString(node) ? staticStringText(node) : void 0;
    case "concatenation": {
      let text = "";
      for (const [i2, part] of node.namedChildren.entries()) {
        const partText = literalText(part, i2 === 0);
        if (partText === void 0) return void 0;
        text += partText;
      }
      return text;
    }
    default:
      return void 0;
  }
}
function leadingWord(node) {
  const first = node.type === "concatenation" ? node.namedChild(0) : node;
  return first?.type === "word" && first.startIndex === node.startIndex ? first.text : void 0;
}
function plainVariableName(node) {
  const t = node.type;
  if (t === "variable_ref" || t === "expansion" || t === "simple_expansion") {
    const only = node.namedChildCount === 1 ? node.namedChild(0) : null;
    return only?.type === "simple_variable_name" ? only.text : void 0;
  }
  if (t === "string" && node.namedChildCount === 1) return plainVariableName(node.namedChild(0));
  return void 0;
}
function knownValue(node, env) {
  const name2 = plainVariableName(node);
  return name2 === void 0 ? void 0 : env.get(name2);
}
function resolvedConcatenation(node, env) {
  let text = "";
  for (const [i2, part] of node.namedChildren.entries()) {
    const partText = literalText(part, i2 === 0) ?? knownValue(part, env);
    if (partText === void 0 || !isSafeLiteral(partText)) return void 0;
    text += partText;
  }
  return text;
}
function isSingleWord(node) {
  if (!node.text.startsWith('"')) return false;
  const first = node.namedChildren.find((c) => c.type !== "string_content");
  if (!first) return false;
  if (!node.namedChildren.every((c) => c.type === "string_content" || plainVariableName(c) !== void 0)) return false;
  const prefix2 = unescapeDoubleQuoted(node.text.slice(1, first.startIndex - node.startIndex));
  return prefix2 !== "" && !prefix2.startsWith("-");
}
function unescapeUnquoted(text) {
  return text.replace(/\\([\s\S])/g, (_, c) => c === "\n" ? "" : c);
}
function unescapeDoubleQuoted(text) {
  return text.replace(/\\([\s\S])/g, (_, c) => c === "\n" ? "" : /[$`"\\]/.test(c) ? c : `\\${c}`);
}
function isStaticString(node) {
  return node.namedChildren.every((c) => c.type === "string_content");
}
function staticStringText(node) {
  const text = node.text;
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return void 0;
  let gapStart = 1;
  for (const child of node.namedChildren) {
    const start3 = child.startIndex - node.startIndex;
    if (!/^[$\s]*$/.test(text.slice(gapStart, start3))) return void 0;
    gapStart = child.endIndex - node.startIndex;
  }
  if (!/^[$\s]*$/.test(text.slice(gapStart, -1))) return void 0;
  return unescapeDoubleQuoted(text.slice(1, -1));
}
var ANSI_C_ESCAPES = {
  a: "\x07",
  b: "\b",
  e: "\x1B",
  E: "\x1B",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "	",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?"
};
function ansiCText(text) {
  const body2 = text.slice(2, -1);
  let out2 = "";
  for (let i2 = 0; i2 < body2.length; ) {
    if (body2[i2] !== "\\") {
      out2 += body2[i2++];
      continue;
    }
    const rest = body2.slice(i2 + 1);
    const single = ANSI_C_ESCAPES[rest[0] ?? ""];
    const octal = /^[0-7]{1,3}/.exec(rest)?.[0];
    const hex = /^x([0-9A-Fa-f]{1,2})/.exec(rest)?.[1];
    if (single !== void 0) {
      out2 += single;
      i2 += 2;
    } else if (octal !== void 0) {
      out2 += String.fromCharCode(Number.parseInt(octal, 8) % 256);
      i2 += 1 + octal.length;
    } else if (hex !== void 0) {
      out2 += String.fromCharCode(Number.parseInt(hex, 16));
      i2 += 2 + hex.length;
    } else {
      return void 0;
    }
  }
  return out2.includes("\0") ? void 0 : out2;
}

// ../pi/call-analysis/shell/redirect.ts
var WRITE_OPERATORS = /* @__PURE__ */ new Map([
  [">", "truncate"],
  [">|", "truncate"],
  ["&>", "truncate"],
  ["&>|", "truncate"],
  [">&", "truncate"],
  [">>", "append"],
  [">>|", "append"],
  ["&>>", "append"],
  ["&>>|", "append"],
  ["<>", "modify"]
]);
var DESCRIPTOR_OPERATORS = /* @__PURE__ */ new Set([">&", "<&"]);
var UNMODELLED = { kind: "unmodelled" };
function classifyRedirect(node, env) {
  if (node.type === "herestring_redirect" || node.type === "heredoc_redirect") return { kind: "safe" };
  if (node.type !== "file_redirect") return UNMODELLED;
  const operator = node.children.find((c) => !c.isNamed)?.type;
  const targets = node.childrenForFieldName("destination");
  if (operator === ">&-" || operator === "<&-") return targets.length === 0 ? { kind: "safe" } : UNMODELLED;
  if (operator === void 0 || targets.length !== 1) return UNMODELLED;
  const target = targets[0];
  if (DESCRIPTOR_OPERATORS.has(operator) && (target.type === "number" || target.type === "file_descriptor")) return { kind: "safe" };
  const word = deliver(target, env);
  const path2 = word?.knowledge === "static" ? word.text : void 0;
  if (operator === "<") return path2 === void 0 ? { kind: "read" } : { kind: "read", path: path2 };
  const mode = WRITE_OPERATORS.get(operator);
  if (mode === void 0 || path2 === void 0) return UNMODELLED;
  if (path2 === "/dev/null") return { kind: "safe" };
  return { kind: "write", path: path2, mode };
}

// ../pi/call-analysis/shell/redirected.ts
var LOOSER_THAN_PIPE = /* @__PURE__ */ new Set(["list", "negated_command"]);
function chainElements(node, op) {
  const elements = [];
  for (const child of node.children) {
    if (!child.isNamed) {
      if (child.type !== op) return void 0;
    } else if (child.type === node.type) {
      const inner2 = chainElements(child, op);
      if (!inner2) return void 0;
      elements.push(...inner2);
    } else if (child.type === "comment" || op === "|" && child.type === "list") {
      return void 0;
    } else {
      elements.push(child);
    }
  }
  return elements;
}
function destinations(redirect) {
  return redirect.childrenForFieldName("destination");
}
function redirectedParts(node) {
  const parts2 = { body: node.childForFieldName("body") ?? void 0, redirects: [], words: [], rest: [], restOp: void 0 };
  const addFileRedirect = (fr) => {
    parts2.redirects.push(fr);
    parts2.words.push(...destinations(fr).slice(1));
  };
  const addHeredocLine = (hr) => {
    let op;
    for (const [i2, child] of hr.children.entries()) {
      const field = hr.fieldNameForChild(i2);
      const t = child.type;
      if (field === "operator") {
        op = t;
      } else if (!child.isNamed || field === "descriptor" || t === "heredoc_start" || t === "heredoc_body" || t === "heredoc_end") {
      } else if (field === "argument") {
        parts2.words.push(child);
      } else if (t === "file_redirect") {
        addFileRedirect(child);
      } else if (t === "herestring_redirect") {
        parts2.redirects.push(child);
      } else if (field === "right" || t === "pipeline") {
        if (child.endPosition.row !== hr.startPosition.row || parts2.rest.length > 0 || field === "right" && op === void 0) return false;
        const restOp = field === "right" ? op : "|";
        if (restOp !== "&&" && restOp !== "||" && restOp !== "|") return false;
        const chainType = field === "right" ? "list" : "pipeline";
        const chain = t === chainType ? chainElements(child, restOp) : [child];
        if (!chain || restOp === "|" && parts2.body && LOOSER_THAN_PIPE.has(parts2.body.type)) return false;
        parts2.restOp = restOp;
        parts2.rest = chain;
      } else {
        return false;
      }
    }
    return true;
  };
  for (const r of node.childrenForFieldName("redirect")) {
    if (r.type === "file_redirect") addFileRedirect(r);
    else parts2.redirects.push(r);
    if (r.type === "heredoc_redirect" && !addHeredocLine(r)) return void 0;
  }
  return parts2;
}
function heredocText(hr, src) {
  const body2 = hr.children.find((c) => c.type === "heredoc_body");
  const end = hr.children.find((c) => c.type === "heredoc_end");
  if (!body2 || !end) return { text: "", dynamic: false };
  return { text: src.slice(body2.startIndex, end.startIndex), dynamic: body2.namedChildCount > 0 };
}

// ../pi/lib/canonical-json.ts
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => omitted(v) ? "null" : canonicalJson(v)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => !omitted(v)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
var omitted = (v) => v === void 0 || typeof v === "function" || typeof v === "symbol";

// ../pi/call-analysis/shell/walk.ts
var NESTED_MAX_DEPTH = 3;
var FOR_UNROLL_CAP = 64;
var MAX_CWDS = 8;
var MAX_STEPS = 5e4;
var XARGS_STDIN = "$__xargs_stdin";
function leafKey(leaf) {
  return JSON.stringify([leaf.name, ...leaf.words.flatMap((w) => [w.text, w.knowledge])]);
}
function analyse(src, options) {
  if (src.trim() === "") return { leaves: [], effects: [], unknowns: [{ code: "unparsed", detail: "an empty command" }] };
  const parsed = parse(options.parser, src);
  if (!parsed.ok) return { leaves: [], effects: [], unknowns: [parsed.unknown] };
  try {
    const shadowed = /* @__PURE__ */ new Set();
    const memo = /* @__PURE__ */ new Map();
    for (; ; ) {
      const n = shadowed.size;
      const walker = new Walker(options, shadowed, memo, src);
      const frame = { src, place: { offset: 0, clip: [0, src.length] }, depth: 0, readCode: false, readFiles: true };
      const start3 = options.cwd === void 0 ? void 0 : [posix3.normalize(options.cwd)];
      walker.sequence(parsed.tree.rootNode, frame, newScope(void 0, FOR_UNROLL_CAP, true), start3);
      if (shadowed.size === n) return walker.analysis();
    }
  } finally {
    parsed.tree.delete();
  }
}
function newScope(env, forBudget = FOR_UNROLL_CAP, pathKnown = false) {
  return { env: new Map(env), funcs: /* @__PURE__ */ new Map(), forBudget, pathKnown };
}
var SEARCH_PATH_PARAMS = /* @__PURE__ */ new Set(["PATH", "path"]);
var keepsCwds = (exit, start3) => sameCwds(exit.ok, start3) && sameCwds(exit.fail, start3);
var isStatic3 = (w) => w.knowledge === "static";
var changes = (e) => e.kind === "write" || e.kind === "run" || e.kind === "sys";
function netTarget(value) {
  const url = URL.canParse(value) ? new URL(value) : void 0;
  if (url && url.hostname !== "") return { url: url.href, host: url.hostname };
  const bare = URL.canParse(`http://${value}`) ? new URL(`http://${value}`).hostname : "";
  return { host: bare === "" ? value : bare };
}
function union(...sets) {
  const dirs = /* @__PURE__ */ new Set();
  for (const set of sets) {
    if (set === void 0) return void 0;
    for (const d of set) dirs.add(d);
  }
  return dirs.size > MAX_CWDS ? void 0 : [...dirs];
}
function sameCwds(a, b) {
  if (a === void 0 || b === void 0) return a === b;
  return a.length === b.length && a.every((d) => b.includes(d));
}
function enter(before, target) {
  if (target === false) return void 0;
  if (target.startsWith("/")) return [target];
  if (before === void 0) return void 0;
  return union(before.map((d) => posix3.normalize(posix3.join(d, target))));
}
var DIR_CHANGERS = /* @__PURE__ */ new Set(["cd", "chdir", "pushd", "popd"]);
var SAME_SHELL_PREFIXES = /* @__PURE__ */ new Set(["builtin", "exec", "noglob", "nocorrect", "time"]);
var SUBSHELL_TYPES = /* @__PURE__ */ new Set(["subshell", "command_substitution", "process_substitution"]);
function substitutionsIn(node) {
  if (SUBSHELL_TYPES.has(node.type) && node.type !== "subshell") return [node];
  return node.namedChildren.flatMap(substitutionsIn);
}
function openedPath(word) {
  return isStatic3(word) && word.text.startsWith("~") ? `./${word.text}` : word.text;
}
function functionNames(node) {
  const nodes = node.childrenForFieldName("name");
  if (nodes.length === 0 || nodes.some((n) => n.type !== "word")) return void 0;
  return nodes.map((n) => n.text.replace(/\\([\s\S])/g, "$1"));
}
var Walker = class _Walker {
  results = { leaves: [], leafIndex: /* @__PURE__ */ new Map(), effects: /* @__PURE__ */ new Map(), unknowns: /* @__PURE__ */ new Map() };
  /** Something that may have changed files has run: no code is read from disk. */
  taint = false;
  /** The bytes that writes earlier in the command leave in each resolved path, false when not known. */
  written = /* @__PURE__ */ new Map();
  options;
  /** Function names that a definition with an unsafe body redefines, for the whole command. */
  shadowed;
  memo;
  /** Statements visited, shared with the walks of function bodies. */
  budget;
  /** The top-level source, which every range indexes. */
  top;
  constructor(options, shadowed, memo, top, budget = { steps: 0 }) {
    this.options = options;
    this.budget = budget;
    this.shadowed = shadowed;
    this.memo = memo;
    this.top = top;
  }
  analysis() {
    return {
      leaves: [...this.results.leaves],
      effects: [...this.results.effects.values()],
      unknowns: [...this.results.unknowns.values()]
    };
  }
  // ── Results ────────────────────────────────────────────────────────────────
  /** The place of a node in the top-level source. */
  range(node, frame) {
    const place = frame.place;
    if ("range" in place) return place.range;
    const clip = (i2) => Math.min(Math.max(place.offset + i2, place.clip[0]), place.clip[1]);
    return utf8Range(this.top, clip(node.startIndex), clip(node.endIndex));
  }
  /** Records an unknown at a node, of the leaf with index `leaf` when given. Equal unknowns are recorded once. */
  addUnknown(code, node, frame, detail, subject, leaf) {
    const u = {
      code,
      range: this.range(node, frame),
      ...detail ? { detail } : {},
      ...subject ? { subject } : {},
      ...leaf === void 0 ? {} : { leaf }
    };
    this.results.unknowns.set(JSON.stringify([u.code, u.range, u.detail, u.subject, u.leaf]), u);
  }
  /**
   * Records an effect on a file (`path`) or directory (`dir`) from each of
   * `cwds`. A relative target stays as written when the cwds are unknown.
   * Equal effects are recorded once. An effect in read code is marked so.
   */
  effect(fields, target, cwds, frame) {
    const key = target === void 0 ? void 0 : "path" in target ? "path" : "dir";
    const value = target === void 0 ? void 0 : "path" in target ? target.path : target.dir;
    const values = value === void 0 ? [void 0] : value.startsWith("/") ? [posix3.normalize(value)] : cwds === void 0 ? [value] : cwds.map((d) => posix3.join(d, value));
    for (const v of values) {
      const effect = { ...fields, ...v === void 0 ? {} : { [key]: v }, ...frame?.readCode ? { readCode: true } : {} };
      this.results.effects.set(canonicalJson(effect), effect);
    }
  }
  /**
   * The canonical form of a path: the parent resolved by the file system, the
   * last component as written. Undefined for a relative path with no cwd.
   */
  resolve(path2, cwd) {
    if (!path2.startsWith("/")) {
      if (cwd === void 0) return void 0;
      path2 = posix3.join(cwd, path2);
    }
    const base = posix3.basename(path2);
    const parent = posix3.dirname(path2);
    if (base === "" || base === "." || base === "..") return this.options.fs.realpath(path2) ?? posix3.normalize(path2);
    const real = this.options.fs.realpath(parent);
    return real === void 0 ? posix3.normalize(path2) : posix3.join(real, base);
  }
  /** Records that `paths` hold `content` after this point; a second write, or a write under several cwds, holds bytes that are not known. */
  recordWrites(paths, content, cwds) {
    for (const path2 of paths) {
      const keys = path2.startsWith("/") ? [this.resolve(path2, void 0)] : cwds === void 0 ? [] : cwds.map((d) => this.resolve(path2, d));
      for (const key of keys) {
        if (key === void 0) continue;
        this.written.set(key, keys.length === 1 && !this.written.has(key) && content !== void 0 ? content : false);
      }
    }
  }
  // ── Statements ─────────────────────────────────────────────────────────────
  /**
   * Walks statements in order (`program`, `list`, a brace group, a `do_group`),
   * with the operators between them. A sequence with a background statement
   * runs unordered.
   */
  sequence(node, frame, scope, cwds) {
    const once = () => {
      let ok = cwds;
      let fail = cwds;
      let op;
      let first = true;
      for (const child of node.children) {
        if (!child.isNamed) {
          op = child.type;
          continue;
        }
        if (child.type === "comment") continue;
        const from = first ? cwds : op === "&&" ? ok : op === "||" ? fail : union(ok, fail);
        const background = isBackground(child);
        const known = background ? new Set(this.results.effects.keys()) : void 0;
        let exit = this.statement(child, frame, scope, from);
        if (known) {
          exit = { ok: from, fail: from };
          if ([...this.results.effects].some(([k, e]) => !known.has(k) && changes(e))) this.addUnknown("background", child, frame, "a statement that may change files after the command returns");
        }
        if (first || op !== "&&" && op !== "||") [ok, fail] = [exit.ok, exit.fail];
        else if (op === "&&") [ok, fail] = [exit.ok, union(fail, exit.fail)];
        else [ok, fail] = [union(ok, exit.ok), exit.fail];
        first = false;
        op = void 0;
        updateEnv(scope, child, this.shadowed);
      }
      return { ok, fail };
    };
    return node.namedChildren.some(isBackground) ? this.unordered(once) : once();
  }
  /**
   * Walks statements that may run after a write that the walk reaches later:
   * loop iterations, pipeline elements, a background statement and the ones
   * after it. When the first walk sets the taint, they are walked again with
   * the taint set from the start.
   */
  unordered(once) {
    const tainted = this.taint;
    const result = once();
    return tainted || !this.taint ? result : once();
  }
  /**
   * Walks one statement. Each statement counts toward `MAX_STEPS`. A node type
   * that the walk does not model is refused, and the commands in it are still
   * walked.
   */
  statement(node, frame, scope, cwds, stdin) {
    if (++this.budget.steps > MAX_STEPS) {
      this.addUnknown("structure", node, frame, "a command too large to check");
      return { ok: void 0, fail: void 0 };
    }
    const same = { ok: cwds, fail: cwds };
    if (node.type === "declaration_command" && this.isPlainExport(node)) {
      for (const child of node.namedChildren) if (child.type === "variable_assignment") this.assignment(child, frame, scope, cwds);
      return same;
    }
    switch (node.type) {
      case "command":
        return this.command(node, frame, scope, cwds, stdin);
      case "redirected_statement":
        return this.redirected(node, frame, scope, cwds);
      case "variable_assignment":
        this.assignment(node, frame, scope, cwds);
        return same;
      case "variable_assignments":
        for (const child of node.namedChildren) this.statement(child, frame, scope, cwds);
        return same;
      case "function_definition":
        return this.functionDefinition(node, frame, scope, cwds);
      case "list":
      case "compound_statement":
        return this.sequence(node, frame, inner(scope), cwds);
      case "subshell":
        this.sequence(node, frame, inner(scope), cwds);
        return same;
      case "negated_command": {
        const exit = this.sequence(node, frame, inner(scope), cwds);
        return { ok: exit.fail, fail: exit.ok };
      }
      case "pipeline":
        return this.pipeline(
          node.namedChildren.filter((c) => c.type !== "comment"),
          frame,
          scope,
          cwds
        );
      case "test_command":
        this.substitutions(node, frame, scope, cwds);
        return same;
      case "if_statement": {
        const after = this.ifStatement(node, frame, scope, cwds);
        return { ok: after, fail: after };
      }
      case "case_statement": {
        const after = this.caseStatement(node, frame, scope, cwds);
        return { ok: after, fail: after };
      }
      case "for_statement":
        return this.loop(node, cwds, (start3) => this.forStatement(node, frame, scope, start3));
      case "while_statement":
        return this.loop(node, cwds, (start3) => this.whileStatement(node, frame, scope, start3));
      default:
        this.addUnknown("structure", node, frame, `a ${node.type.replaceAll("_", " ")}`);
        for (const part of runnableParts(node)) {
          if (SUBSHELL_TYPES.has(part.type)) this.sequence(part, frame, inner(scope), void 0);
          else this.statement(part, frame, inner(scope), void 0);
        }
        return { ok: void 0, fail: void 0 };
    }
  }
  /**
   * Walks a loop from `cwds`. When the body may change directory, walks it
   * once from unknown cwds. When the body ends in other cwds than it started
   * from, walks it again from unknown cwds, and the cwds after the loop are
   * unknown.
   */
  loop(node, cwds, walk) {
    const unknown = { ok: void 0, fail: void 0 };
    if (changesDir(node)) {
      this.unordered(() => walk(void 0));
      return unknown;
    }
    const end = this.unordered(() => walk(cwds));
    if (sameCwds(end, cwds)) return { ok: cwds, fail: cwds };
    this.unordered(() => walk(void 0));
    return unknown;
  }
  /** Walks the elements of a pipeline, each from `cwds`. */
  pipeline(elements, frame, scope, cwds) {
    return this.unordered(() => {
      let exit = { ok: cwds, fail: cwds };
      for (const element of elements) exit = this.statement(element, frame, inner(scope), cwds);
      return { ok: union(cwds, exit.ok), fail: union(cwds, exit.fail) };
    });
  }
  /** Walks every substitution in a subtree. Their output is data; their commands run. */
  substitutions(node, frame, scope, cwds) {
    for (const s of substitutionsIn(node)) this.sequence(s, frame, inner(scope), cwds);
  }
  /**
   * Walks an `if` statement. The bindings of a condition reach its branch and
   * every later clause.
   *
   * @returns The cwds after any branch, and after the last condition fails when
   *          there is no `else`.
   */
  ifStatement(node, frame, scope, cwds) {
    const split = (n) => {
      const condition2 = [];
      const body3 = [];
      const clauses2 = [];
      let part = condition2;
      for (const child of n.children) {
        if (child.type === "then") part = body3;
        else if (child.type === "elif_clause" || child.type === "else_clause") clauses2.push(child);
        else part.push(child);
      }
      return { condition: condition2, body: body3, clauses: clauses2 };
    };
    let reached = inner(scope);
    const run4 = (nodes, start3, into) => this.sequenceOf(nodes, frame, into, start3);
    const { condition, body: body2, clauses } = split(node);
    const cond = run4(condition, cwds, reached);
    let after = union(...Object.values(run4(body2, cond.ok, inner(reached))));
    let failure = cond.fail;
    let hasElse = false;
    for (const clause of clauses) {
      if (clause.type === "else_clause") {
        hasElse = true;
        after = union(after, ...Object.values(run4(clause.children, failure, inner(reached))));
      } else {
        const c = split(clause);
        reached = inner(reached);
        const e = run4(c.condition, failure, reached);
        after = union(after, ...Object.values(run4(c.body, e.ok, inner(reached))));
        failure = e.fail;
      }
    }
    return hasElse ? after : union(after, failure);
  }
  /**
   * Walks statement nodes in order, each from the union of the cwds after the
   * previous statement's success and failure. For the parts of an `if`,
   * `case` or `while` that keywords separate.
   */
  sequenceOf(nodes, frame, scope, cwds) {
    const statements = nodes.filter((n) => n.isNamed && n.type !== "comment");
    let exit = { ok: cwds, fail: cwds };
    for (const s of statements) {
      exit = this.statement(s, frame, scope, union(exit.ok, exit.fail));
      updateEnv(scope, s, this.shadowed);
    }
    return exit;
  }
  /** Walks a `case` statement: the substitutions of the value and the patterns, and each item's body. Returns the cwds after any body or none. */
  caseStatement(node, frame, scope, cwds) {
    let after = cwds;
    for (const [i2, child] of node.children.entries()) {
      if (node.fieldNameForChild(i2) === "value") {
        this.substitutions(child, frame, scope, cwds);
      } else if (child.type === "case_item") {
        const body2 = [];
        for (const [j, part] of child.children.entries()) {
          const field = child.fieldNameForChild(j);
          if (field === "value") this.substitutions(part, frame, scope, cwds);
          else if (field !== "termination" && field !== "fallthrough") body2.push(part);
        }
        after = union(after, ...Object.values(this.sequenceOf(body2, frame, inner(scope), after)));
      } else if (child.isNamed && child.type !== "comment") {
        this.addUnknown("structure", child, frame, "an unknown part of a case statement");
      }
    }
    return after;
  }
  /**
   * Walks a `for` body. A loop over at most `forBudget` literal values is
   * unrolled: the body is walked once for each value.
   *
   * @returns The cwds after the last iteration when the loop is unrolled, else
   *          after one iteration.
   */
  forStatement(node, frame, scope, cwds) {
    const variable = node.childForFieldName("variable");
    const body2 = node.childForFieldName("body");
    const items = node.childrenForFieldName("value").filter((c) => c.isNamed);
    const name2 = variable?.text;
    if (!body2 || name2 === void 0 || !isSafeVarName(name2)) {
      this.addUnknown("structure", variable ?? node, frame, "a loop variable that may change what runs");
      this.substitutions(node, frame, scope, cwds);
      return void 0;
    }
    const values = items.map((item) => deliver(item, scope.env));
    const literal2 = values.every((w) => w !== void 0 && isStatic3(w) && isSafeLiteral(w.text));
    if (/^\w+$/.test(name2) && items.length > 0 && literal2 && values.length <= scope.forBudget) {
      const budget = Math.max(1, Math.floor(scope.forBudget / values.length));
      let end = cwds;
      for (const v of values) {
        const seeded = newScope(void 0, budget);
        seeded.env.set(name2, v.text);
        const exit2 = this.sequence(body2, frame, seeded, end);
        end = union(exit2.ok, exit2.fail);
      }
      return end;
    }
    for (const item of items) this.substitutions(item, frame, scope, cwds);
    const exit = this.sequence(body2, frame, newScope(void 0, scope.forBudget), cwds);
    return union(exit.ok, exit.fail);
  }
  /** Walks a `while` loop: the condition, then the body from the condition's success. Returns the cwds after the condition fails or the body ends. */
  whileStatement(node, frame, scope, cwds) {
    const condition = node.childrenForFieldName("condition").filter((c) => c.isNamed);
    const body2 = node.childForFieldName("body");
    if (condition.length === 0 || !body2) {
      this.addUnknown("structure", node, frame, "a loop without a condition or body");
      this.substitutions(node, frame, scope, cwds);
      return void 0;
    }
    const cond = this.sequenceOf(condition, frame, newScope(void 0, scope.forBudget), cwds);
    const exit = this.sequence(body2, frame, newScope(void 0, scope.forBudget), cond.ok);
    return union(cond.fail, exit.ok, exit.fail);
  }
  /**
   * Whether a declaration command is `export` with no options, whose every
   * argument is an assignment or a safe variable name: it sets and exports
   * variables, as the assignments alone would, and runs nothing else.
   */
  isPlainExport(node) {
    if (node.child(0)?.text !== "export") return false;
    return node.namedChildren.every((c) => c.type === "variable_assignment" || c.type === "word" && isSafeVarName(c.text));
  }
  /** Walks an assignment statement: refuses a name that may change what runs, and walks the substitutions of the value. */
  assignment(node, frame, scope, cwds) {
    const name2 = node.childForFieldName("name");
    if (!name2 || !isSafeVarName(name2.text)) this.addUnknown("structure", node, frame, "an assignment to a variable that may change what runs");
    const value = node.childForFieldName("value");
    if (value) this.substitutions(value, frame, scope, cwds);
  }
  /**
   * Walks a function definition. Defining a named function runs nothing: its
   * body is walked separately, and decides what a later call records. A
   * clean body (no unknown but background statements, no unsafe redirect on
   * the definition) records the name in the sequence with the body's
   * analysis, which each call records; any other body shadows the name for
   * the whole command. An anonymous function runs
   * at once, in the current shell.
   */
  functionDefinition(node, frame, scope, cwds) {
    const body2 = node.childForFieldName("body");
    if (node.childrenForFieldName("name").length === 0) {
      if (!body2) return { ok: void 0, fail: void 0 };
      const writes = node.childrenForFieldName("redirect").flatMap((r) => this.redirect(r, frame, scope, cwds) ?? []);
      this.recordWrites(
        writes.map((w) => w.path),
        void 0,
        cwds
      );
      const exit = this.sequence(body2, frame, inner(scope), cwds);
      this.addWrites(writes, cwds, frame);
      return exit;
    }
    const names = functionNames(node);
    if (!names || names.some(runsWithoutCall)) {
      this.addUnknown("structure", node, frame, "a function that zsh calls by its name, or a name that is not a word");
      return { ok: cwds, fail: cwds };
    }
    const scratch = new _Walker(this.options, this.shadowed, this.memo, this.top, this.budget);
    scratch.taint = true;
    const bodyFrame = { ...frame, readFiles: false };
    if (body2) scratch.sequence(body2, bodyFrame, newScope(), void 0);
    const redirectsSafe = node.childrenForFieldName("redirect").every((r) => {
      const kind = classifyRedirect(r, scope.env).kind;
      return kind === "safe" || kind === "read";
    });
    const result = scratch.analysis();
    const clean = body2 !== null && redirectsSafe && result.unknowns.every((u) => u.code === "background");
    const readOnly = result.effects.every((e) => !changes(e));
    for (const name2 of names) {
      if (clean) scope.funcs.set(name2, { readOnly, ...result });
      else this.shadowed.add(name2);
    }
    const after = body2 && changesDir(body2) ? void 0 : cwds;
    return { ok: after, fail: after };
  }
  // ── Redirected statements ──────────────────────────────────────────────────
  /**
   * Walks the substitutions of one redirect and refuses an unmodelled one.
   * Returns the written path, the mode of the write and the redirect's range,
   * or undefined when it does not write.
   */
  redirect(r, frame, scope, cwds) {
    const expanded = r.type === "heredoc_redirect" ? r.children.filter((c2) => c2.type === "heredoc_body") : [r];
    for (const e of expanded) this.substitutions(e, frame, scope, cwds);
    const c = classifyRedirect(r, scope.env);
    if (c.kind === "unmodelled") this.addUnknown("redirect", r, frame);
    if (c.kind === "read") this.effect({ kind: "read", via: "redirect", range: this.range(r, frame) }, c.path === void 0 ? void 0 : { path: c.path }, cwds, frame);
    return c.kind === "write" ? { path: c.path, mode: c.mode, range: this.range(r, frame) } : void 0;
  }
  /** Adds a write effect for each redirect that writes, and marks the command's files as changed (`taint`) when there is one. */
  addWrites(writes, cwds, frame) {
    for (const w of writes) this.effect({ kind: "write", mode: w.mode, via: "redirect", range: w.range }, { path: w.path }, cwds, frame);
    if (writes.length > 0) this.taint = true;
  }
  /**
   * Walks a `redirected_statement` as zsh reads it (`redirectedParts`): the
   * body with its redirects, then the chain or pipeline that a heredoc's line
   * continues into. A line that zsh may group otherwise is refused, and the
   * commands in it are still walked.
   */
  redirected(node, frame, scope, cwds) {
    const parts2 = redirectedParts(node);
    if (!parts2) {
      this.addUnknown("structure", node, frame, "a heredoc line that zsh may group otherwise");
      for (const part of runnableParts(node)) {
        if (SUBSHELL_TYPES.has(part.type)) this.sequence(part, frame, inner(scope), void 0);
        else this.statement(part, frame, inner(scope), void 0);
      }
      return { ok: void 0, fail: void 0 };
    }
    for (const w of parts2.words) this.addUnknown("redirect", w, frame, "a word after a redirect target");
    const once = () => {
      let exit;
      const body2 = parts2.body;
      const kids = body2?.type === "list" ? body2.namedChildren.filter((c) => c.type !== "comment") : [];
      if (kids.length === 2) {
        const op = body2.children.find((c) => !c.isNamed && (c.type === "&&" || c.type === "||"))?.type;
        const left = this.statement(kids[0], frame, scope, cwds);
        updateEnv(scope, kids[0], this.shadowed);
        const from = op === "&&" ? left.ok : op === "||" ? left.fail : union(left.ok, left.fail);
        const e = this.redirectedBody(parts2, kids[1], frame, scope, from);
        exit = op === "&&" ? { ok: e.ok, fail: union(left.fail, e.fail) } : op === "||" ? { ok: union(left.ok, e.ok), fail: e.fail } : e;
      } else {
        exit = this.redirectedBody(parts2, body2, frame, scope, cwds);
      }
      if (parts2.restOp === "|") return this.pipeline(parts2.rest, frame, scope, cwds);
      for (const element of parts2.rest) {
        if (parts2.restOp === "&&") {
          const e = this.statement(element, frame, scope, exit.ok);
          exit = { ok: e.ok, fail: union(exit.fail, e.fail) };
        } else {
          const e = this.statement(element, frame, scope, exit.fail);
          exit = { ok: union(exit.ok, e.ok), fail: e.fail };
        }
      }
      return exit;
    };
    return parts2.restOp === "|" ? this.unordered(once) : once();
  }
  /**
   * Walks the redirects of a redirected statement, then `body`, which they
   * apply to, with the stdin of its one heredoc or herestring. For
   * `cat > f <<'EOF'`, records the heredoc as the bytes of f.
   */
  redirectedBody(parts2, body2, frame, scope, cwds) {
    const writes = parts2.redirects.flatMap((r) => this.redirect(r, frame, scope, cwds) ?? []);
    const heredocs = parts2.redirects.filter((r) => r.type === "heredoc_redirect");
    const only = heredocs.length === 1 && parts2.redirects.length === 2 && writes.length === 1 ? heredocContent(heredocs[0], frame.src) : void 0;
    const catIsCat = !scope.funcs.has("cat") && !this.shadowed.has("cat");
    const content = only !== void 0 && catIsCat && writes[0].mode === "truncate" && parts2.words.length === 0 && parts2.restOp !== "||" && parts2.restOp !== "|" && isBareCat(body2) ? only : void 0;
    this.recordWrites(
      writes.map((w) => w.path),
      content,
      cwds
    );
    const inputs = parts2.redirects.filter((r) => r.type === "heredoc_redirect" || r.type === "herestring_redirect");
    const stdin = inputs.length === 1 ? stdinOf(inputs[0], frame.src, scope.env) : void 0;
    const exit = body2 ? this.statement(body2, frame, scope, cwds, stdin) : { ok: cwds, fail: cwds };
    this.addWrites(writes, cwds, frame);
    return exit;
  }
  // ── Commands ───────────────────────────────────────────────────────────────
  /**
   * The words of a command's arguments. A substitution argument (`$(…)`,
   * `"$(…)"`, a quoted string of text and substitutions) runs its commands and
   * gives one dynamic word; a process substitution gives the static word
   * `/dev/fd`. Byte-adjacent nodes (`--include=*.{ts,tsx}`) are one dynamic
   * word. A refused argument gives a dynamic word of its text.
   *
   * @returns The words, and the node of each word (the first node of a joined
   *          word). Undefined when a child is not an argument or a prefix
   *          assignment.
   */
  words(node, frame, scope, cwds) {
    let broken = false;
    const words2 = [];
    const nodes = [];
    for (const [i2, child] of node.children.entries()) {
      const field = node.fieldNameForChild(i2);
      if (!child.isNamed || child.type === "comment" || field === "name") continue;
      if (child.type === "variable_assignment") {
        const name2 = child.childForFieldName("name");
        const value = child.childForFieldName("value");
        if (!name2 || !isSafeVarName(name2.text)) this.addUnknown("structure", child, frame, "an assignment to a variable that may change what runs");
        if (value && substitutionsIn(value).length > 0) {
          this.addUnknown("dirty-subst", child, frame, "a substitution in a prefix assignment");
          this.substitutions(value, frame, scope, cwds);
        }
        continue;
      }
      if (field !== "argument") {
        this.addUnknown("structure", child, frame, `a ${child.type.replaceAll("_", " ")} in a command`);
        this.substitutions(child, frame, scope, cwds);
        broken = true;
        continue;
      }
      const subs = substitutionsIn(child);
      if (subs.length > 0) {
        for (const s of subs) this.sequence(s, frame, inner(scope), cwds);
        if (child.type === "process_substitution") words2.push({ text: "/dev/fd", knowledge: "static" });
        else if (isSubstitutionWord(child)) words2.push({ text: child.text, knowledge: "dynamic" });
        else {
          this.addUnknown("dirty-subst", child, frame, "a substitution joined to other text");
          words2.push({ text: child.text, knowledge: "dynamic" });
        }
        nodes.push(child);
        continue;
      }
      const word = deliver(child, scope.env, true);
      if (!word) this.addUnknown("structure", child, frame, "a word whose text the check cannot read");
      words2.push(word ?? { text: child.text, knowledge: "dynamic" });
      nodes.push(child);
    }
    if (broken) return void 0;
    const joinedWords = [];
    const joinedNodes = [];
    for (let i2 = 0; i2 < nodes.length; ) {
      let j = i2;
      while (j + 1 < nodes.length && nodes[j].endIndex === nodes[j + 1].startIndex) j++;
      joinedNodes.push(nodes[i2]);
      joinedWords.push(j === i2 ? words2[i2] : { text: frame.src.slice(nodes[i2].startIndex, nodes[j].endIndex), knowledge: "dynamic" });
      i2 = j + 1;
    }
    return { words: joinedWords, nodes: joinedNodes };
  }
  /**
   * Walks a simple command. Code that it runs (a `-c` body, `eval` code, a
   * wrapped command, code that it reads from a file) is walked in place of
   * the command. A code-taking builtin whose code is not walked is a
   * `code-builtin` unknown. Else the command is judged and recorded as a
   * leaf, after the walk of an action host's actions.
   */
  command(node, frame, scope, cwds, stdin = frame.stdin) {
    const unknown = { ok: void 0, fail: void 0 };
    const nameNode = node.childForFieldName("name")?.namedChild(0) ?? null;
    if (nameNode) this.substitutions(nameNode, frame, scope, cwds);
    const extracted = this.words(node, frame, scope, cwds);
    const nameWord = nameNode ? deliver(nameNode, scope.env) : void 0;
    if (!nameNode || !nameWord || !isStatic3(nameWord)) {
      this.addUnknown("dynamic", nameNode ?? node, frame, "a command name with no value until it runs");
      return unknown;
    }
    const written = nameWord.text;
    const name2 = stripCommandPath(written);
    if (!extracted) return DIR_CHANGERS.has(name2) || CODE_TAKING_BUILTINS.has(name2) ? unknown : { ok: cwds, fail: cwds };
    const { words: words2, nodes } = extracted;
    const text = [written, ...words2.map((w) => w.text)].join(" ");
    const targets = builtinBindTargets(name2, words2);
    if (builtinArgsReadValue(name2, words2) || targets === void 0 || !targets.every(isSafeVarName) || this.shadowed.has(written)) {
      this.addUnknown("code-builtin", node, frame, void 0, text);
      return CODE_TAKING_BUILTINS.has(name2) || DIR_CHANGERS.has(name2) ? unknown : { ok: cwds, fail: cwds };
    }
    const func2 = scope.funcs.get(written);
    if (func2) {
      this.functionCall(func2, node, frame, cwds);
      return { ok: cwds, fail: cwds };
    }
    const prefixPath = node.children.some((c2) => c2.type === "variable_assignment" && SEARCH_PATH_PARAMS.has(assignedName(c2) ?? ""));
    const pathKnown = scope.pathKnown && !prefixPath;
    if (frame.depth < NESTED_MAX_DEPTH) {
      const inner2 = this.innerSource(name2, node, words2, nodes, frame);
      if (inner2) {
        const sameShell = name2 === "time" || name2 === "eval";
        const innerScope = sameShell ? { ...inner2.scope(scope), pathKnown } : newScope();
        const exit = this.nested(inner2.src, inner2.place, frame, node, innerScope, cwds, frame.readFiles, inner2.readsStdin ? stdin : void 0);
        if (name2 === "eval") {
          const after = keepsCwds(exit, cwds) ? cwds : void 0;
          return { ok: after, fail: after };
        }
        return name2 === "time" ? exit : { ok: cwds, fail: cwds };
      }
    }
    const reader = this.options.readers?.get(name2);
    if (reader && frame.readFiles && frame.depth < NESTED_MAX_DEPTH) {
      const bodies = this.readCode(reader, words2, cwds, pathKnown ? this.options.searchPath ?? [] : []);
      if (bodies) {
        const place = { range: this.range(node, frame) };
        const sourced = CODE_TAKING_BUILTINS.has(name2);
        let after = cwds;
        for (const body2 of bodies) {
          const start3 = body2.dir === void 0 ? void 0 : [body2.dir];
          const bodyScope = newScope(void 0, FOR_UNROLL_CAP, sourced && pathKnown);
          const exit = this.nested(body2.src, place, { ...frame, readCode: true }, node, bodyScope, start3, true);
          if (sourced && !keepsCwds(exit, start3)) after = void 0;
        }
        return { ok: after, fail: after };
      }
    }
    if (CODE_TAKING_BUILTINS.has(name2)) {
      this.addUnknown("code-builtin", node, frame, void 0, text);
      return unknown;
    }
    const leaf = { name: name2, words: words2 };
    const key = leafKey(leaf);
    let c = this.options.classify(leaf);
    let hostWords = words2;
    if (frame.depth < NESTED_MAX_DEPTH) {
      const actions = hostActions(name2, words2);
      const tree = actions && parse(this.options.parser, actions.inner);
      if (actions && tree?.ok) {
        tree.tree.delete();
        const effects = this.results.effects.size;
        const place = { range: this.range(node, frame) };
        this.nested(actions.inner, place, frame, node, newScope(), actions.foreignCwd ? void 0 : cwds, frame.readFiles && !actions.foreignCwd);
        if (actions.foreignCwd && this.results.effects.size > effects) this.addUnknown("inner-code", node, frame, "an action that writes outside the current directory");
        hostWords = actions.words;
        c = this.options.classify({ name: name2, words: hostWords });
      }
    }
    const shows = name2 === "uv" ? wrapperOperands(name2, words2, true) : void 0;
    const shown = shows && !shows.code ? words2[shows.inner] : void 0;
    const runs = shown && isStatic3(shown) ? { name: stripCommandPath(shown.text), words: words2.slice(shows.inner + 1), nodes: nodes.slice(shows.inner + 1) } : void 0;
    const range2 = this.range(node, frame);
    const id = JSON.stringify([range2, key]);
    const index = this.results.leafIndex.get(id) ?? this.results.leaves.length;
    const fields = { range: range2, leaf: index };
    this.leafEffects(name2, hostWords, c, hostWords === words2, fields, frame, cwds);
    this.pythonEffects(runs ?? { name: name2, words: words2, nodes }, fields, frame, cwds, stdin);
    this.unknownCall(name2, hostWords, c, node, frame, text, index);
    const record = { name: name2, words: hostWords, class: c, range: range2, readCode: frame.readCode, cwds, key };
    if (runs) record.shows = { name: runs.name, words: runs.words };
    this.results.leaves[index] = record;
    this.results.leafIndex.set(id, index);
    if (name2 === "cd" || name2 === "chdir" || name2 === "pushd") return { ok: enter(cwds, cdTarget(name2, words2)), fail: cwds };
    if (name2 === "popd") return unknown;
    return { ok: cwds, fail: cwds };
  }
  /**
   * Records a call of a function at the call's place: the leaves of its
   * body, with the call's range and cwds, their effects and unknowns, and
   * its background statements. The body was walked with unknown cwds: a
   * relative target resolves against the call's cwds.
   *
   * @param func The function's body, as its definition walked it.
   * @param node The call's node.
   * @param frame The frame of the source that holds the call.
   * @param cwds The directories the call may run in.
   */
  functionCall(func2, node, frame, cwds) {
    const range2 = this.range(node, frame);
    const index = func2.leaves.map((leaf2) => {
      const id = JSON.stringify([range2, leaf2.key]);
      const i2 = this.results.leafIndex.get(id) ?? this.results.leaves.length;
      this.results.leaves[i2] = { ...leaf2, range: range2, readCode: frame.readCode, cwds };
      this.results.leafIndex.set(id, i2);
      return i2;
    });
    const leaf = (i2) => i2 === void 0 ? {} : { leaf: index[i2] };
    for (const { path: path2, dir, leaf: i2, ...e } of func2.effects) {
      this.effect({ ...e, range: range2, ...leaf(i2) }, path2 !== void 0 ? { path: path2 } : dir !== void 0 ? { dir } : void 0, cwds, frame);
    }
    for (const u of func2.unknowns) this.addUnknown(u.code, node, frame, u.detail, u.subject, u.leaf === void 0 ? void 0 : index[u.leaf]);
    if (!func2.readOnly) this.taint = true;
  }
  /**
   * Records what a simple command does by its command data, known or not:
   * one effect per effect of its class, and a possible run effect
   * when a config file of its `runs` items may make it load code. A file
   * target that starts with a literal `~` names a directory `~`. Marks
   * the command's files as changed (`taint`) when it writes, runs code or
   * changes the system, and records the written paths for code that later
   * reads them.
   *
   * @param name The command name.
   * @param words The words that the class is of.
   * @param c The command's class.
   * @param ownWords The class is of the command's own words, not of the host
   *                 words left after `find -exec` actions: a target that the
   *                 actions' words would hide is not known.
   * @param fields The range of the command and its index in the leaves.
   * @param frame The frame of the source that holds the command.
   * @param cwds The directories the command may run in.
   */
  leafEffects(name2, words2, c, ownWords, fields, frame, cwds) {
    const paths = [];
    for (const e of c.effects) {
      const base = {
        kind: e.kind,
        ...e.mode ? { mode: e.mode } : {},
        via: "rule",
        command: name2,
        ...fields,
        ...e.possible ? { possible: true } : {},
        ...e.inPlace ? { inPlace: true } : {},
        ...e.fromInput ? { fromInput: true } : {},
        ...e.unknownTarget || !ownWords && e.target ? { unknownTarget: true } : {}
      };
      const value = ownWords ? e.target?.value : void 0;
      if (e.kind === "net") {
        this.effect({ ...base, ...value === void 0 ? {} : netTarget(value) }, void 0, cwds, frame);
        continue;
      }
      const path2 = value === void 0 ? void 0 : value.startsWith("~") ? `./${value}` : value;
      this.effect(base, path2 === void 0 ? void 0 : { path: path2 }, cwds, frame);
      if (path2 !== void 0 && e.kind === "write" && e.mode !== "delete") paths.push(path2);
    }
    if (c.runs.length > 0 && (this.taint || cwds === void 0 || cwds.some((d) => this.options.runsCode?.(c.runs, words2, d) ?? true))) {
      this.effect({ kind: "run", via: "rule", command: name2, ...fields, possible: true }, void 0, cwds, frame);
      this.taint = true;
    }
    this.recordWrites(paths, void 0, cwds);
    if (c.effects.some(changes)) this.taint = true;
  }
  /**
   * Records the files that a command's inline python writes: a `-c` word, or
   * its stdin. A target that is not a literal counts only when the code also
   * reads a file: code that reads nothing generates its output rather than
   * rewriting an input. Marks the command's files as changed (`taint`) when
   * it writes a known path.
   *
   * @param runs The command that may be python, with the node of each word:
   *             the command itself, or the command that `uv run` runs.
   * @param fields The range of the command and its index in the leaves.
   * @param frame The frame of the source that holds the command.
   * @param cwds The directories the command may run in.
   * @param stdin The command's stdin from a heredoc or herestring.
   */
  pythonEffects(runs, fields, frame, cwds, stdin) {
    const python = this.options.pythonParser ? inlinePython(runs.name, runs.words, runs.nodes, stdin) : void 0;
    if (!python) return;
    const found = pythonWrites(this.options.pythonParser, python.text, python.dynamic);
    const paths = [];
    for (const t of found.targets) {
      if (t.path === void 0 && !found.reads) continue;
      this.effect({ kind: "write", mode: t.mode, via: "python", ...fields }, t.path === void 0 ? void 0 : { path: t.path }, cwds, frame);
      if (t.path !== void 0) paths.push(t.path);
    }
    this.recordWrites(paths, void 0, cwds);
    if (paths.length > 0) this.taint = true;
  }
  /**
   * Records an unknown for a classified simple command that its data do not
   * know. A call that is not known marks the command's files as changed
   * (`taint`): it may do anything.
   *
   * @param name The command name.
   * @param words The words that the class is of.
   * @param c The command's class.
   * @param node The command's node.
   * @param frame The frame of the source that holds the command.
   * @param text The command as written, the subject of the unknown.
   * @param leaf The command's index in the leaves.
   */
  unknownCall(name2, words2, c, node, frame, text, leaf) {
    if (c.known) return;
    this.taint = true;
    this.addUnknown(this.dynamicReason(name2, words2) ? "dynamic" : "unknown-command", node, frame, void 0, text, leaf);
  }
  /**
   * Whether the words that are not static are why a command is not known:
   * read as written, they would match a `calls` pattern.
   *
   * @param name The command name.
   * @param words The command's words.
   */
  dynamicReason(name2, words2) {
    if (words2.every(isStatic3)) return false;
    return this.options.classify({ name: name2, words: words2.map((w) => ({ text: w.text, knowledge: "static" })) }).known;
  }
  /**
   * The code that a shell runs from `-c`, the code that `eval` runs, or the
   * command that an exec-wrapper runs. `eval` joins its arguments with single
   * spaces, as zsh does, after a leading `-` or `--`, and runs them in the
   * current shell. A single-quoted `-c` body or lone `eval` argument and a
   * wrapped command map to their place in the source; any other quoting
   * changes the body's text from the source, so its parts map to the whole
   * command.
   *
   * @returns The source, its place, the scope it runs in, and whether it reads
   *          the command's stdin (`eval` code and a wrapped command). Undefined when the
   *          command runs no such code, a code word is not static, or xargs
   *          replaces a string in the command.
   */
  innerSource(name2, node, words2, nodes, frame) {
    const host = { range: this.range(node, frame) };
    const code = (i2) => {
      const w = i2 === void 0 ? void 0 : words2[i2];
      if (!w || !isStatic3(w)) return void 0;
      const n = nodes[i2];
      const place = n.type === "raw_string" ? this.shift(frame, n.startIndex + 1, node) : host;
      return { src: w.text, place, scope: () => newScope(), readsStdin: false };
    };
    if (name2 === "eval") {
      const skip = words2[0] && isStatic3(words2[0]) && (words2[0].text === "-" || words2[0].text === "--") ? 1 : 0;
      const args2 = words2.slice(skip);
      if (!args2.every(isStatic3)) return void 0;
      const place = args2.length === 1 && nodes[skip].type === "raw_string" ? this.shift(frame, nodes[skip].startIndex + 1, node) : host;
      return { src: args2.map((w) => w.text).join(" "), place, scope: (s) => s, readsStdin: true };
    }
    const shell = shellCodeIndex(name2, words2);
    if (shell !== void 0) return code(shell);
    const operands = wrapperOperands(name2, words2);
    if (!operands) return void 0;
    if (name2 === "xargs" && words2.slice(0, operands.inner).some((w) => /^-[Ii]|^--replace/.test(w.text))) return void 0;
    if (operands.code) return code(operands.inner);
    const first = nodes[operands.inner];
    if (!first) return void 0;
    let src = frame.src.slice(first.startIndex, node.endIndex);
    if (name2 === "xargs") src += ` ${XARGS_STDIN}`;
    return { src, place: this.shift(frame, first.startIndex, node), scope: (s) => inner(s), readsStdin: name2 !== "xargs" };
  }
  /** The place of a nested source that starts at index `start` of the frame's source, clipped to `node`. */
  shift(frame, start3, node) {
    const place = frame.place;
    if ("range" in place) return place;
    const clip = (i2) => Math.min(Math.max(place.offset + i2, place.clip[0]), place.clip[1]);
    return { offset: place.offset + start3, clip: [clip(node.startIndex), clip(node.endIndex)] };
  }
  /**
   * Parses and walks a nested source one level deeper. A source that does not
   * parse is refused at `node`. `stdin`: the stdin of a wrapped command.
   */
  nested(src, place, frame, node, scope, cwds, readFiles, stdin) {
    const parsed = parse(this.options.parser, src);
    if (!parsed.ok) {
      this.addUnknown("unparsed", node, frame, parsed.unknown.detail);
      return { ok: void 0, fail: void 0 };
    }
    try {
      const child = { src, place, depth: frame.depth + 1, readCode: frame.readCode, readFiles, ...stdin ? { stdin } : {} };
      return this.sequence(parsed.tree.rootNode, child, scope, cwds);
    } finally {
      parsed.tree.delete();
    }
  }
  /**
   * The code a command reads, from every directory it may run in. Undefined
   * when the reader declines in some directory or finds no command: zero
   * commands would show nothing unknown with nothing read.
   */
  readCode(reader, words2, cwds, searchPath) {
    const given = words2.map((w) => isStatic3(w) ? { text: openedPath(w), knowledge: w.knowledge } : w);
    const read = this.fileReader();
    const bodies = [];
    const take = (cwd) => {
      const code = reader(given, cwd, read, this.memo, searchPath);
      if (!code) return false;
      for (const src of code.commands) bodies.push({ src, dir: code.dir });
      return true;
    };
    const took = cwds === void 0 ? take(void 0) : cwds.every(take);
    return took && bodies.length > 0 ? bodies : void 0;
  }
  /** A file reader that sees writes earlier in the command, and nothing from disk once the taint is set. */
  fileReader() {
    return (path2) => {
      const key = this.resolve(path2, void 0);
      if (key === void 0) return false;
      const bytes = this.written.get(key);
      if (bytes !== void 0) return bytes;
      if (this.taint) return false;
      if (!this.options.fs.exists(key)) return void 0;
      return this.options.fs.readFile(key) ?? false;
    };
  }
};
function inner(scope) {
  return newScope(scope.env, scope.forBudget, scope.pathKnown);
}
function runnableParts(node) {
  return node.namedChildren.flatMap(
    (c) => c.type === "command" || c.type === "redirected_statement" || SUBSHELL_TYPES.has(c.type) ? [c] : runnableParts(c)
  );
}
function heredocContent(hr, src) {
  const { text, dynamic } = heredocText(hr, src);
  const quoted = /['"\\]/.test(hr.children.find((c) => c.type === "heredoc_start")?.text ?? "");
  if (dynamic || !quoted && text.includes("\\")) return void 0;
  return hr.children.some((c) => c.type === "<<-") ? text.replace(/^\t+/gm, "") : text;
}
function stdinOf(r, src, env) {
  if (r.type === "heredoc_redirect") {
    const heredoc = heredocText(r, src);
    return r.children.some((c) => c.type === "<<-") ? { ...heredoc, text: heredoc.text.replace(/^\t+/gm, "") } : heredoc;
  }
  const word = r.namedChildren.at(-1);
  if (!word) return void 0;
  const delivered = deliver(word, env);
  return delivered?.knowledge === "static" ? { text: `${delivered.text}
`, dynamic: false } : { text: `${unquotedText(word)}
`, dynamic: true };
}
function inlinePython(name2, words2, nodes, stdin) {
  const source = pythonSource(posix3.basename(name2), words2);
  if (source?.kind === "stdin") return stdin;
  if (source === void 0) return void 0;
  const word = words2[source.word];
  if (isStatic3(word)) return { text: word.text.slice(source.offset), dynamic: false };
  const node = nodes[source.word];
  return node.text === word.text ? { text: unquotedText(node).slice(source.offset), dynamic: true } : void 0;
}
function isBackground(node) {
  const next = node.nextSibling;
  return next !== null && (next.type === "&" || next.type === "&|" || next.type === "&!");
}
function isSubstitutionWord(node) {
  if (node.type === "command_substitution") return true;
  if (node.type !== "string") return false;
  const kids = node.namedChildren;
  return kids.some((k) => k.type === "command_substitution") && kids.every((k) => k.type === "string_content" || k.type === "command_substitution");
}
function isBareCat(body2) {
  if (body2?.type !== "command" || body2.namedChildCount !== 1) return false;
  return posix3.basename(body2.childForFieldName("name")?.text ?? "") === "cat";
}
function changesDir(node) {
  if (SUBSHELL_TYPES.has(node.type)) return false;
  if (node.type === "command") {
    const words2 = [node.childForFieldName("name"), ...node.childrenForFieldName("argument")].map((n) => n?.namedChild(0) ?? n);
    for (const w of words2) {
      if (!w || /[$`*?[{]/.test(w.text)) return true;
      const name2 = stripCommandPath(w.text.replace(/^['"]|['"]$/g, ""));
      if (DIR_CHANGERS.has(name2) || name2 === "source" || name2 === "." || name2 === "eval") return true;
      if (!SAME_SHELL_PREFIXES.has(name2)) break;
    }
  }
  return node.namedChildren.some(changesDir);
}
var NAMESPACE_MUTATING = /* @__PURE__ */ new Set([
  "read",
  "print",
  "mapfile",
  "readarray",
  "getopts",
  "set",
  "unset",
  "export",
  "eval",
  "source",
  ".",
  "let",
  "declare",
  "typeset",
  "local",
  "readonly"
]);
var STATEMENT_CONTAINERS = /* @__PURE__ */ new Set([
  "if_statement",
  "elif_clause",
  "else_clause",
  "list",
  "pipeline",
  "do_group",
  "compound_statement",
  "negated_command"
]);
function bindings(node, out2, isFunction) {
  const t = node.type;
  const recurse = (c) => bindings(c, out2, isFunction);
  const fields = (only) => node.children.every((c, i2) => !c.isNamed || c.type === "comment" || only && !only.includes(node.fieldNameForChild(i2) ?? "") || recurse(c));
  if (SUBSHELL_TYPES.has(t) || t === "comment") return true;
  if (t === "test_command") return !node.text.includes("=~");
  if (t === "variable_assignment") {
    const name2 = node.childForFieldName("name")?.text;
    if (name2 === void 0 || !/^\w+$/.test(name2)) return false;
    out2.add(name2);
    return true;
  }
  if (t === "for_statement") {
    const name2 = node.childForFieldName("variable")?.text;
    if (name2 === void 0 || !/^\w+$/.test(name2)) return false;
    out2.add(name2);
    return fields(["body"]);
  }
  if (t === "while_statement") return fields(["condition", "body"]);
  if (t === "case_statement") return node.namedChildren.filter((c) => c.type === "case_item").every(recurse);
  if (t === "case_item") return node.children.every((c, i2) => !c.isNamed || c.type === "comment" || node.fieldNameForChild(i2) === "value" || recurse(c));
  if (t === "redirected_statement") {
    const parts2 = redirectedParts(node);
    return parts2 !== void 0 && [parts2.body, ...parts2.rest].every((s) => s === void 0 || recurse(s));
  }
  if (t === "command") {
    const words2 = [node.childForFieldName("name"), ...node.childrenForFieldName("argument")].map((n) => n?.text);
    let i2 = 0;
    while (words2[i2] !== void 0 && (SAME_SHELL_PREFIXES.has(stripCommandPath(words2[i2])) || words2[i2] === "command" || words2[i2] === "-")) i2++;
    const name2 = words2[i2];
    if (name2 === void 0 || /[$`*?[{'"\\]/.test(name2) || isFunction(name2)) return false;
    const stripped = stripCommandPath(name2);
    if (stripped === "printf") {
      for (let j = i2 + 1; j < words2.length; j++) {
        const a = words2[j];
        if (a === "--" || !a.startsWith("-")) break;
        if (a === "-v") {
          const target = words2[j + 1];
          if (target === void 0 || !/^\w+$/.test(target)) return false;
          out2.add(target);
          j++;
        } else if (a.includes("v")) return false;
      }
      return true;
    }
    return !NAMESPACE_MUTATING.has(stripped);
  }
  if (t === "function_definition") return node.childrenForFieldName("name").length > 0;
  if (STATEMENT_CONTAINERS.has(t)) return fields();
  return false;
}
function assignedName(assignment) {
  return assignment.childForFieldName("name")?.text.replace(/\[.*$/s, "");
}
function updateEnv(scope, node, shadowed) {
  const env = scope.env;
  if (node.type === "variable_assignment") {
    const nameNode = node.childForFieldName("name");
    if (!nameNode) {
      scope.pathKnown = false;
      return;
    }
    const partial = nameNode.type === "subscript" || node.children.some((c) => c.type === "+=");
    const name2 = assignedName(node);
    if (SEARCH_PATH_PARAMS.has(name2)) scope.pathKnown = false;
    const value = node.childForFieldName("value");
    const word = !partial && value ? deliver(value, /* @__PURE__ */ new Map()) : void 0;
    if (word && isStatic3(word) && isSafeLiteral(word.text)) env.set(name2, word.text);
    else env.delete(name2);
    return;
  }
  const names = /* @__PURE__ */ new Set();
  const isFunction = (name2) => scope.funcs.has(name2) || (shadowed?.has(name2) ?? false);
  const listed = bindings(node, names, isFunction);
  if (listed) for (const n of names) env.delete(n);
  else env.clear();
  if (!listed || [...SEARCH_PATH_PARAMS].some((n) => names.has(n))) scope.pathKnown = false;
}

// ../pi/call-analysis/tools.ts
import { homedir as homedir3 } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ../pi/lib/target.ts
var TARGET_CHANNEL = "permission:target";
var AbsolutePath = build_default.String({ pattern: "^/" });
var DeclaredEffect = build_default.Union([
  build_default.Object(
    { kind: build_default.Literal("net"), mode: build_default.Enum(["get", "send"]), host: build_default.Optional(build_default.String({ minLength: 1 })) },
    { additionalProperties: false }
  ),
  build_default.Object({ kind: build_default.Literal("read"), path: AbsolutePath }, { additionalProperties: false }),
  build_default.Object(
    {
      kind: build_default.Literal("write"),
      mode: build_default.Enum(["truncate", "append", "modify", "delete", "format"]),
      paths: build_default.Optional(build_default.Array(AbsolutePath, { minItems: 1 })),
      dirs: build_default.Optional(build_default.Array(AbsolutePath, { minItems: 1 })),
      store: build_default.Optional(build_default.Literal(true))
    },
    { additionalProperties: false }
  )
]);

// ../pi/call-analysis/tools.ts
var PATH_TOOLS = {
  read: { effect: (path2) => ({ kind: "read", path: path2 }), optional: false },
  edit: { effect: (path2, input) => ({ kind: "write", mode: "modify", path: path2, ...replacementsOf(input) }), optional: false },
  write: { effect: (path2) => ({ kind: "write", mode: "truncate", path: path2 }), optional: false },
  grep: { effect: (dir) => ({ kind: "read", dir }), optional: true },
  find: { effect: (dir) => ({ kind: "read", dir }), optional: true },
  ls: { effect: (dir) => ({ kind: "read", dir }), optional: true }
};
var BUNDLED_READERS = /* @__PURE__ */ new Set(["plan_query", "usage_info"]);
function replacementsOf(input) {
  const edits = input.edits;
  const valid = Array.isArray(edits) && edits.length > 0 && edits.every((e) => typeof e === "object" && e !== null && typeof e.oldText === "string" && typeof e.newText === "string");
  return valid ? { replacements: edits } : {};
}
function declaredEffects(declared, bundled) {
  if (!value_default.Check(DeclaredEffect, declared)) return void 0;
  if (declared.kind === "net") return [{ kind: "net", mode: declared.mode, ...declared.host ? { host: declared.host } : {} }];
  if (declared.kind === "read") return [{ kind: "read", path: declared.path }];
  const base = { kind: "write", mode: declared.mode, ...declared.store && bundled ? { store: true } : {} };
  const targets = [...(declared.paths ?? []).map((path2) => ({ path: path2 })), ...(declared.dirs ?? []).map((dir) => ({ dir }))];
  return targets.length > 0 ? targets.map((t) => ({ ...base, ...t })) : [base];
}
function toolEffects(toolName, input, cwd, bundled = false, declared = []) {
  if (toolName === "bash") return typeof input.command === "string" ? { command: input.command, effects: [] } : void 0;
  const tool = Object.hasOwn(PATH_TOOLS, toolName) ? PATH_TOOLS[toolName] : void 0;
  if (tool) {
    const path2 = input.path;
    if (typeof path2 === "string") return { effects: [tool.effect(resolveToolPath(path2, cwd), input)] };
    return path2 === void 0 && tool.optional ? { effects: [tool.effect(cwd, input)] } : void 0;
  }
  if (bundled && BUNDLED_READERS.has(toolName)) return { effects: [{ kind: "read" }] };
  if (declared.length === 0) return void 0;
  const effects = declared.map((d) => declaredEffects(d, bundled));
  return effects.every((e) => e !== void 0) ? { effects: effects.flat() } : void 0;
}
function resolveToolPath(path2, cwd) {
  let normalized = path2.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
  if (normalized.startsWith("@")) normalized = normalized.slice(1);
  if (normalized === "~") normalized = homedir3();
  else if (normalized.startsWith("~/")) normalized = join(homedir3(), normalized.slice(2));
  else if (normalized.startsWith("file://")) normalized = fileURLToPath(normalized);
  return isAbsolute(normalized) ? resolve(normalized) : resolve(cwd, normalized);
}

// ../pi/call-analysis/index.ts
async function createAnalyser(options) {
  const [zsh, python] = await Promise.all([loadZsh(options.distDir), loadPython(options.distDir)]);
  const userPath = options.userCommandsPath;
  let version;
  let loaded;
  const commands = () => {
    const now = userPath === void 0 ? "" : fileVersion(userPath);
    if (!loaded || now !== version) {
      loaded = loadCommands(commands_default, userPath);
      version = now;
    }
    return loaded;
  };
  commands();
  return analyserOf({ zsh, python }, commands, options);
}
function analyserOf(parsers2, commands, shell) {
  const shellMismatch = mismatch(shell.shellPath);
  const prefix2 = shell.shellPrefix ? `${shell.shellPrefix}
` : "";
  return {
    analyse(src, cwd) {
      if (shellMismatch !== void 0) return { leaves: [], effects: [], unknowns: [{ code: "structure", subject: src, detail: shellMismatch }] };
      const data = commands().commands;
      const analysis = analyse(prefix2 + src, {
        parser: parsers2.zsh,
        classify: (leaf) => classify(leaf, data),
        cwd,
        readers: READERS,
        ...shell.searchPath ? { searchPath: shell.searchPath } : {},
        runsCode,
        fs: nodeFileAccess,
        pythonParser: parsers2.python
      });
      return prefix2 ? withoutPrefix(analysis, Buffer.byteLength(prefix2)) : analysis;
    },
    patternHolds: (leaf, pattern) => patternHolds(leaf, pattern, commands().commands),
    shellMismatch,
    get userErrors() {
      return commands().userErrors;
    }
  };
}
function mismatch(shellPath) {
  if (shellPath === void 0 || basename(shellPath) !== "zsh") return `pi runs commands with ${shellPath ?? "its default shell"}, and the analysis models zsh`;
  return void 0;
}
function withoutPrefix(analysis, offset) {
  const shift = (r) => [Math.max(0, r[0] - offset), Math.max(0, r[1] - offset)];
  const index = /* @__PURE__ */ new Map();
  const leaves = analysis.leaves.flatMap((l, i2) => {
    if (l.range[0] < offset) return [];
    index.set(i2, index.size);
    return [{ ...l, range: shift(l.range) }];
  });
  const leaf = (i2) => i2 === void 0 || !index.has(i2) ? {} : { leaf: index.get(i2) };
  return {
    leaves,
    effects: analysis.effects.filter((e) => e.range[0] >= offset).map(({ leaf: i2, ...e }) => ({ ...e, range: shift(e.range), ...leaf(i2) })),
    unknowns: analysis.unknowns.filter((u) => !u.range || u.range[1] > offset).map(({ leaf: i2, ...u }) => ({ ...u, ...u.range ? { range: shift(u.range) } : {}, ...leaf(i2) }))
  };
}

// ../pi/lib/analyser.ts
import { execFile } from "node:child_process";
import { delimiter, join as join2 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { promisify } from "node:util";
import { getAgentDir, getShellConfig } from "@earendil-works/pi-coding-agent";
var PATH_QUERY_TIMEOUT_MS = 2e3;
var WASM_DIR = fileURLToPath2(new URL("../dist/", import.meta.url));
function commandsPath(agentDir) {
  return join2(agentDir, "agentic", "commands.json");
}
function shellEnv() {
  const binDir = join2(getAgentDir(), "bin");
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  const current = process.env[key] ?? "";
  const updated = current.split(delimiter).includes(binDir) ? current : [binDir, current].filter(Boolean).join(delimiter);
  return { ...process.env, [key]: updated };
}
var SEARCH_PATH_MARK = "agentic-search-path:";
var SEARCH_PATH_QUERY = `print -rn -- ${SEARCH_PATH_MARK}; for d in "\${path[@]}"; do print -rn -- "$d"$'\\0'; done`;
function searchPathOf(stdout) {
  const at = stdout.indexOf(SEARCH_PATH_MARK);
  if (at < 0) return void 0;
  const list = stdout.slice(at + SEARCH_PATH_MARK.length);
  return list === "" ? [] : list.slice(0, -1).split("\0");
}
async function shellSearchPath(shellPath) {
  try {
    const { shell, args: args2, commandTransport } = getShellConfig(shellPath);
    if ((commandTransport ?? "argv") !== "argv") return void 0;
    const { stdout } = await promisify(execFile)(shell, [...args2, SEARCH_PATH_QUERY], {
      env: shellEnv(),
      timeout: PATH_QUERY_TIMEOUT_MS,
      encoding: "utf8"
    });
    return searchPathOf(stdout);
  } catch {
    return void 0;
  }
}
function settingsAnalyser(pi) {
  const userCommandsPath = commandsPath(getAgentDir());
  let loaded;
  return () => {
    const { shellPath, shellCommandPrefix } = pi.getSettings();
    const settings2 = JSON.stringify([shellPath, shellCommandPrefix]);
    if (loaded?.settings !== settings2) {
      const promise = shellSearchPath(shellPath).then(
        (searchPath) => createAnalyser({ distDir: WASM_DIR, userCommandsPath, shellPath, shellPrefix: shellCommandPrefix, ...searchPath ? { searchPath } : {} })
      );
      const created = { settings: settings2, promise };
      loaded = created;
      created.promise.catch(() => {
        if (loaded === created) loaded = void 0;
      });
    }
    return loaded.promise;
  };
}

// ../pi/lib/paths.ts
import { execFile as execFile2 } from "node:child_process";
import { existsSync, lstatSync as lstatSync2, readFileSync as readFileSync2, realpathSync as realpathSync2, statSync as statSync3 } from "node:fs";
import { basename as basename2, dirname, join as join3, resolve as resolve2 } from "node:path";
import { promisify as promisify2 } from "node:util";
var execFileAsync = promisify2(execFile2);
function gitRoot(dir) {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join3(at, ".git"))) return at;
    if (dirname(at) === at) return void 0;
  }
}
function isUnder(path2, dir) {
  return path2 === dir || path2.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
}
function sameFile(a, b) {
  try {
    return realpathSync2(a) === realpathSync2(b);
  } catch {
    return false;
  }
}
async function isIgnored(root, path2) {
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name2]) => !name2.startsWith("GIT_")));
    await execFileAsync("git", ["-C", root, "check-ignore", "-q", "--", path2], { env });
    return true;
  } catch (error) {
    return error.code === 1 ? false : void 0;
  }
}

// ../pi/lib/claims.ts
function claim(pi, type, key, toolCallId) {
  pi.appendEntry(type, { key, toolCallId });
}
function claimedOutside(ctx, type, toolCallId) {
  const claims = [];
  let siblings = [];
  for (const entry of ctx.sessionManager.buildContextEntries()) {
    if (entry.type === "custom" && entry.customType === type) {
      const data = entry.data;
      if (data) claims.push(data);
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      const ids = entry.message.content.flatMap((block) => block.type === "toolCall" ? [block.id] : []);
      if (ids.includes(toolCallId)) siblings = ids;
    }
  }
  return new Set(claims.filter((c) => !siblings.includes(c.toolCallId)).map((c) => c.key));
}

// ../pi/lib/ledger.ts
import { relative } from "node:path";

// ../pi/lib/edits.ts
function editableText(raw) {
  return raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

// ../pi/lib/git-commit.ts
import { execFile as execFile3 } from "node:child_process";
var REMOVED = `0 ${"0".repeat(40)}`;
function run3(root, args2, options = {}) {
  return new Promise((done, fail) => {
    const env = { ...process.env, GIT_LITERAL_PATHSPECS: "1", ...options.env };
    const child = execFile3("git", args2, { cwd: root, env, maxBuffer: 64 * 1024 * 1024, timeout: options.timeout }, (error, stdout, stderr) => {
      if (error !== null && typeof error.code !== "number") fail(error);
      else done({ code: error === null ? 0 : error.code, stdout, stderr });
    });
    child.stdin?.on("error", () => {
    });
    child.stdin?.end(options.input ?? "");
  });
}

// ../pi/lib/git-blame.ts
function parseLinePorcelain(out2) {
  const lines = [];
  let current;
  for (const row of out2.split("\n")) {
    if (current === void 0) {
      const [commit, , final] = row.split(" ");
      if (commit) current = { commit, previous: void 0, line: Number(final) };
    } else if (row.startsWith("	")) {
      lines.push({ ...current, content: row.slice(1) });
      current = void 0;
    } else if (row.startsWith("previous ")) {
      current.previous = row.split(" ")[1];
    }
  }
  return lines;
}
async function blame(root, args2, input) {
  const result = await run3(root, ["blame", "--line-porcelain", "--no-textconv", ...args2], { input });
  if (result.code !== 0) throw new Error(`git blame failed: ${result.stderr.trim()}`);
  return parseLinePorcelain(result.stdout);
}
function textLines(text) {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
async function blameCommits(root, rev, path2, text, since) {
  const expected = textLines(text);
  const blamed = await blame(root, ["--contents", "-", ...since === void 0 ? [] : [`^${since}`], rev, "--", path2], text);
  if (blamed.length !== expected.length || blamed.some((b, i2) => b.line !== i2 + 1 || b.content !== expected[i2]))
    throw new Error(`git blame does not give the lines of the text of ${path2}`);
  return blamed.map((b) => /^0+$/.test(b.commit) ? "" : b.commit);
}

// ../pi/lib/ledger.ts
var FILE_ACCESS_ENTRY = "file-access";
function fileRecords(branch) {
  return branch.flatMap((entry) => entry.type === "custom" && entry.customType === FILE_ACCESS_ENTRY ? [entry.data] : []);
}
async function gitTry(root, args2, input) {
  const result = await run3(root, args2, { input });
  return result.code === 0 ? result.stdout.trim() : void 0;
}
var commitsOf = (records, path2, keep = () => true) => records.flatMap((r) => r.path === path2 && r.commit !== void 0 && keep(r) ? [r.commit] : []);
async function ownedLines(records, root, path2, text) {
  const commits = commitsOf(records, path2);
  if (!commits.length) return /* @__PURE__ */ new Set();
  const head2 = await gitTry(root, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
  const blamed = await blameCommits(root, commits.at(-1), relative(root, path2), text, head2);
  const mine = new Set(commits);
  return new Set(blamed.flatMap((commit, i2) => mine.has(commit) ? [i2 + 1] : []));
}

// ../pi/lib/object.ts
function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

// ../pi/permissions/cause.ts
var CAUSE_TEXT = {
  pure: "no command in it has an effect",
  policy: "a policy rule allows its effect",
  "session-allow": "allowed for this session",
  "session-reject": "rejected for this session",
  deny: "a policy rule or a deny check rejects it",
  guard: "a fixed guard of writes refuses it",
  "prompt-allow": "the user allowed it",
  "prompt-reject": "the user rejected it",
  "prompt-cancel": "the prompt closed with no answer",
  "classifier-allow": "the classifier did not flag it",
  "classifier-reject": "the classifier flagged it",
  "unknown-command": "no command data or tool declaration says what it does",
  ask: "a policy rule asks about its effect",
  "may-ask": "no policy rule decides its effect, or the effect is possible only",
  dynamic: "a word in it has no value until it runs",
  "code-builtin": "it runs code the check cannot see (eval, source, a redefined function)",
  "inner-code": "code it runs (-c code, a wrapped command, a script, makefile or config file, find -exec) is not approved",
  "dirty-subst": "a command or process substitution here is not checked",
  redirect: "a redirect, herestring or heredoc here may write a file",
  structure: "the check does not model this shell construct",
  unparsed: "the command, or code it runs, does not parse",
  background: "a statement here may change files after the command returns",
  gate: "a gate of another extension blocked it",
  steer: "prefer the edit tool for editing existing files; retry the command if it is one mechanical substitution across many files",
  error: "the permission check failed"
};
function cause(code, fields = {}) {
  return { code, text: fields.detail ?? CAUSE_TEXT[code], ...fields };
}
function causeOf(unknown) {
  const { code, leaf: _, ...fields } = unknown;
  return cause(code, fields);
}

// ../pi/permissions/config.ts
import { readFileSync as readFileSync4 } from "node:fs";
import { join as join5 } from "node:path";

// ../pi/permissions/policy.ts
import { posix as posix6 } from "node:path";

// ../pi/permissions/facts.ts
import { lstatSync as lstatSync4, readFileSync as readFileSync3 } from "node:fs";
import { homedir as homedir5 } from "node:os";
import { posix as posix5 } from "node:path";

// ../pi/permissions/grants/edits.ts
var lineAt = (text, index) => text.slice(0, index).split("\n").length;
function uniqueIndex(text, needle) {
  const first = needle === "" ? -1 : text.indexOf(needle);
  return first >= 0 && text.indexOf(needle, first + 1) < 0 ? first : void 0;
}
function editParts(text, edits) {
  return edits.map((e) => {
    const at = uniqueIndex(text, e.oldText);
    const range2 = at === void 0 ? void 0 : [lineAt(text, at), lineAt(text, at + e.oldText.length - 1)];
    return { range: range2, insertsOnly: e.oldText !== "" && e.newText.includes(e.oldText) };
  });
}

// ../pi/permissions/grants/recoverable.ts
var isScratch = (s) => s.tmp && !s.tracked && !s.gitUnknown;
var overlaps = (a, b) => !(a[1] < b[0] || b[1] < a[0]);
function overwrittenHunks(part, hunks) {
  const range2 = part.range;
  if (range2 === void 0 || part.insertsOnly) return [];
  return hunks.filter((h) => overlaps(range2, [h.startLine, h.endLine]));
}
function partRisk(part, s) {
  if (!part.range) return "could not locate the edit target";
  for (const h of overwrittenHunks(part, s.hunks)) {
    if (h.count === 0) return "the edit overlaps a deletion of unstaged lines";
    for (let line = h.startLine; line <= h.endLine; line++) if (!s.owned.has(line)) return "the edit overlaps unstaged changes";
  }
  return void 0;
}
function unrecoverableReason(kind, s, parts2 = []) {
  if (s.gitUnknown) return "git cannot tell the file's state";
  if (kind === "delete") {
    if (!s.exists) return "the file does not exist";
    if (s.isDirectory) return "the path is a directory";
  } else if (isScratch(s) || !s.exists) return void 0;
  if (!s.tracked) return "the file is not tracked by git";
  if (s.hunks.length === 0) return void 0;
  if (kind !== "edit") return "the file has unstaged changes";
  for (const part of parts2) {
    const risk = partRisk(part, s);
    if (risk) return risk;
  }
  return void 0;
}

// ../pi/permissions/grants/scope.ts
import { lstatSync as lstatSync3, realpathSync as realpathSync3 } from "node:fs";
import { homedir as homedir4, tmpdir } from "node:os";
import { posix as posix4 } from "node:path";

// ../pi/node_modules/balanced-match/dist/esm/index.js
var balanced = (a, b, str) => {
  const ma = a instanceof RegExp ? maybeMatch(a, str) : a;
  const mb = b instanceof RegExp ? maybeMatch(b, str) : b;
  const r = ma !== null && mb != null && range(ma, mb, str);
  return r && {
    start: r[0],
    end: r[1],
    pre: str.slice(0, r[0]),
    body: str.slice(r[0] + ma.length, r[1]),
    post: str.slice(r[1] + mb.length)
  };
};
var maybeMatch = (reg, str) => {
  const m = str.match(reg);
  return m ? m[0] : null;
};
var range = (a, b, str) => {
  let begs, beg, left, right = void 0, result;
  let ai = str.indexOf(a);
  let bi = str.indexOf(b, ai + 1);
  let i2 = ai;
  if (ai >= 0 && bi > 0) {
    if (a === b) {
      return [ai, bi];
    }
    begs = [];
    left = str.length;
    while (i2 >= 0 && !result) {
      if (i2 === ai) {
        begs.push(i2);
        ai = str.indexOf(a, i2 + 1);
      } else if (begs.length === 1) {
        const r = begs.pop();
        if (r !== void 0)
          result = [r, bi];
      } else {
        beg = begs.pop();
        if (beg !== void 0 && beg < left) {
          left = beg;
          right = bi;
        }
        bi = str.indexOf(b, i2 + 1);
      }
      i2 = ai < bi && ai >= 0 ? ai : bi;
    }
    if (begs.length && right !== void 0) {
      result = [left, right];
    }
  }
  return result;
};

// ../pi/node_modules/brace-expansion/dist/esm/index.js
var escSlash = "\0SLASH" + Math.random() + "\0";
var escOpen = "\0OPEN" + Math.random() + "\0";
var escClose = "\0CLOSE" + Math.random() + "\0";
var escComma = "\0COMMA" + Math.random() + "\0";
var escPeriod = "\0PERIOD" + Math.random() + "\0";
var escSlashPattern = new RegExp(escSlash, "g");
var escOpenPattern = new RegExp(escOpen, "g");
var escClosePattern = new RegExp(escClose, "g");
var escCommaPattern = new RegExp(escComma, "g");
var escPeriodPattern = new RegExp(escPeriod, "g");
var slashPattern = /\\\\/g;
var openPattern = /\\{/g;
var closePattern = /\\}/g;
var commaPattern = /\\,/g;
var periodPattern = /\\\./g;
var EXPANSION_MAX = 1e5;
var EXPANSION_MAX_LENGTH = 4e6;
var EXPANSION_MAX_DEPTH = 1e3;
var EXPANSION_MAX_REWRITES = 1e3;
function numeric(str) {
  return !isNaN(str) ? parseInt(str, 10) : str.charCodeAt(0);
}
function escapeBraces(str) {
  return str.replace(slashPattern, escSlash).replace(openPattern, escOpen).replace(closePattern, escClose).replace(commaPattern, escComma).replace(periodPattern, escPeriod);
}
function unescapeBraces(str) {
  return str.replace(escSlashPattern, "\\").replace(escOpenPattern, "{").replace(escClosePattern, "}").replace(escCommaPattern, ",").replace(escPeriodPattern, ".");
}
function pushAll(target, items) {
  for (let i2 = 0; i2 < items.length; i2++) {
    target.push(items[i2]);
  }
}
function parseCommaParts(str) {
  const parts2 = [];
  let carry = "";
  for (; ; ) {
    const m = balanced("{", "}", str);
    if (!m) {
      const tail = str.split(",");
      tail[0] = carry + tail[0];
      pushAll(parts2, tail);
      return parts2;
    }
    const { pre, body: body2, post } = m;
    const p = pre.split(",");
    p[0] = carry + p[0];
    p[p.length - 1] += "{" + body2 + "}";
    if (!post.length) {
      pushAll(parts2, p);
      return parts2;
    }
    carry = p.pop();
    pushAll(parts2, p);
    str = post;
  }
}
function expand2(str, options = {}) {
  if (!str) {
    return [];
  }
  const { max = EXPANSION_MAX, maxLength = EXPANSION_MAX_LENGTH, maxDepth = EXPANSION_MAX_DEPTH, maxRewrites = EXPANSION_MAX_REWRITES } = options;
  if (str.slice(0, 2) === "{}") {
    str = "\\{\\}" + str.slice(2);
  }
  return expand_(escapeBraces(str), max, maxLength, maxDepth, 0, maxRewrites, true).map(unescapeBraces);
}
function embrace(str) {
  return "{" + str + "}";
}
function isPadded(el) {
  return /^-?0\d/.test(el);
}
function lte(i2, y) {
  return i2 <= y;
}
function gte(i2, y) {
  return i2 >= y;
}
function combine(acc, pre, values, max, maxLength, dropEmpties) {
  const out2 = [];
  let length = 0;
  for (let a = 0; a < acc.length; a++) {
    for (let v = 0; v < values.length; v++) {
      if (out2.length >= max)
        return out2;
      const expansion = acc[a] + pre + values[v];
      if (dropEmpties && !expansion)
        continue;
      if (length + expansion.length > maxLength)
        return out2;
      out2.push(expansion);
      length += expansion.length;
    }
  }
  return out2;
}
function expandSequence(body2, isAlphaSequence, max, maxLength) {
  const n = body2.split(/\.\./);
  const N = [];
  if (n[0] === void 0 || n[1] === void 0) {
    return N;
  }
  const x = numeric(n[0]);
  const y = numeric(n[1]);
  const width = Math.max(n[0].length, n[1].length);
  let incr = n.length === 3 && n[2] !== void 0 ? Math.max(Math.abs(numeric(n[2])), 1) : 1;
  let test = lte;
  const reverse = y < x;
  if (reverse) {
    incr *= -1;
    test = gte;
  }
  const pad = n.some(isPadded);
  let length = 0;
  for (let i2 = x; test(i2, y) && N.length < max; i2 += incr) {
    let c;
    if (isAlphaSequence) {
      c = String.fromCharCode(i2);
      if (c === "\\") {
        c = "";
      }
    } else {
      c = String(i2);
      if (pad) {
        const need = width - c.length;
        if (need > 0) {
          const z = new Array(need + 1).join("0");
          if (i2 < 0) {
            c = "-" + z + c.slice(1);
          } else {
            c = z + c;
          }
        }
      }
    }
    if (length + c.length > maxLength)
      break;
    N.push(c);
    length += c.length;
  }
  return N;
}
function expand_(str, max, maxLength, maxDepth, depth, maxRewrites, isTop) {
  if (depth > maxDepth) {
    return [str];
  }
  let acc = [""];
  let rewrites = 0;
  let dropEmpties = false;
  let firstGroup = true;
  for (; ; ) {
    const m = balanced("{", "}", str);
    if (!m) {
      return combine(acc, str, [""], max, maxLength, dropEmpties);
    }
    const pre = m.pre;
    if (/\$$/.test(pre)) {
      acc = combine(acc, pre + "{" + m.body + "}", [""], max, maxLength, dropEmpties && !m.post.length);
      firstGroup = false;
      if (!m.post.length)
        break;
      str = m.post;
      continue;
    }
    const isNumericSequence = /^-?\d+\.\.-?\d+(?:\.\.-?\d+)?$/.test(m.body);
    const isAlphaSequence = /^[a-zA-Z]\.\.[a-zA-Z](?:\.\.-?\d+)?$/.test(m.body);
    const isSequence = isNumericSequence || isAlphaSequence;
    const isOptions = m.body.indexOf(",") >= 0;
    if (!isSequence && !isOptions) {
      if (rewrites < maxRewrites && m.post.match(/,(?!,).*\}/)) {
        rewrites++;
        str = m.pre + "{" + m.body + escClose + m.post;
        isTop = true;
        continue;
      }
      return combine(acc, pre + "{" + m.body + "}" + m.post, [""], max, maxLength, dropEmpties);
    }
    if (firstGroup) {
      dropEmpties = isTop && !isSequence;
      firstGroup = false;
    }
    let values;
    if (isSequence) {
      values = expandSequence(m.body, isAlphaSequence, max, maxLength);
    } else {
      let n = parseCommaParts(m.body);
      if (n.length === 1 && n[0] !== void 0) {
        n = expand_(n[0], max, maxLength, maxDepth, depth + 1, maxRewrites, false).map(embrace);
        if (n.length === 1) {
          acc = combine(acc, pre + n[0], [""], max, maxLength, dropEmpties && !m.post.length);
          if (!m.post.length)
            break;
          str = m.post;
          continue;
        }
      }
      let dropsEmpties = dropEmpties && !m.post.length && !pre;
      for (let d = 0; dropsEmpties && d < acc.length; d++) {
        if (acc[d]) {
          dropsEmpties = false;
        }
      }
      values = [];
      let valuesLength = 0;
      outer: for (let j = 0; j < n.length; j++) {
        const expanded = expand_(n[j], max, maxLength, maxDepth, depth + 1, maxRewrites, false);
        for (let k = 0; k < expanded.length; k++) {
          const v = expanded[k];
          if (dropsEmpties && !v)
            continue;
          if (values.length >= max || valuesLength + v.length > maxLength) {
            break outer;
          }
          values.push(v);
          valuesLength += v.length;
        }
      }
    }
    acc = combine(acc, pre, values, max, maxLength, dropEmpties && !m.post.length);
    if (!m.post.length)
      break;
    str = m.post;
  }
  return acc;
}

// ../pi/node_modules/@isaacs/nonrecursive-glob-match/dist/esm/numeric-range.js
var digit = (a, b) => a === b ? { t: "lit", ch: String(a) } : { t: "class", re: new RegExp(`^[${a}-${b}]$`) };
var prefix = (d, alts) => alts.map((s) => [digit(d, d), ...s]);
var fixed = (a, b) => {
  if (!a)
    return [[]];
  let lo = +a[0];
  let hi = +b[0];
  const ra = a.slice(1);
  const rb = b.slice(1);
  if (lo === hi)
    return prefix(lo, fixed(ra, rb));
  const zeros = "0".repeat(ra.length);
  const nines = "9".repeat(ra.length);
  const out2 = [];
  if (ra !== zeros)
    out2.push(...prefix(lo++, fixed(ra, nines)));
  const last = rb === nines ? [] : prefix(hi--, fixed(zeros, rb));
  if (lo <= hi) {
    out2.push([digit(lo, hi), ...Array.from(ra, () => digit(0, 9))]);
  }
  out2.push(...last);
  return out2;
};
var nonneg = (a, b, width) => {
  if (width) {
    return fixed(String(a).padStart(width, "0"), String(b).padStart(width, "0"));
  }
  const out2 = [];
  for (let len = String(a).length; len <= String(b).length; len++) {
    const lo = Math.max(a, len === 1 ? 0 : 10 ** (len - 1));
    const hi = Math.min(b, 10 ** len - 1);
    out2.push(...fixed(String(lo), String(hi)));
  }
  return out2;
};
var numericRange = (loStr, hiStr) => {
  let lo = Number(loStr);
  let hi = Number(hiStr);
  if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi))
    return;
  if (lo > hi)
    [lo, hi] = [hi, lo];
  const padded = /^-?0\d/.test(loStr) || /^-?0\d/.test(hiStr);
  const width = padded ? Math.max(loStr.length, hiStr.length) : 0;
  const out2 = [];
  if (lo < 0) {
    const neg = nonneg(Math.max(-hi, 1), -lo, width && width - 1);
    out2.push(...neg.map((s) => [{ t: "lit", ch: "-" }, ...s]));
  }
  if (hi >= 0)
    out2.push(...nonneg(Math.max(lo, 0), hi, width));
  return out2;
};

// ../pi/node_modules/@isaacs/nonrecursive-glob-match/dist/esm/parse-class.js
var posixClasses = {
  "[:alnum:]": ["\\p{L}\\p{Nl}\\p{Nd}"],
  "[:alpha:]": ["\\p{L}\\p{Nl}"],
  "[:ascii:]": ["\\x00-\\x7f"],
  "[:blank:]": ["\\p{Zs}\\t"],
  "[:cntrl:]": ["\\p{Cc}"],
  "[:digit:]": ["\\p{Nd}"],
  "[:graph:]": ["\\p{Z}\\p{C}", true],
  "[:lower:]": ["\\p{Ll}"],
  "[:print:]": ["\\p{C}", true],
  "[:punct:]": ["\\p{P}\\p{S}"],
  "[:space:]": ["\\p{Z}\\t\\r\\n\\v\\f"],
  "[:upper:]": ["\\p{Lu}"],
  "[:word:]": ["\\p{L}\\p{Nl}\\p{Nd}\\p{Pc}"],
  "[:xdigit:]": ["A-Fa-f0-9"]
};
var braceEscape = (s) => s.replace(/[[\]\\-]/g, "\\$&");
var noMatch = /$./;
var parseClass = (glob, position, nocase = false, form) => {
  const norm = (c) => {
    const n = form ? c.normalize(form) : c;
    return [...n].length === 1 ? n : c;
  };
  const pos = position;
  if (glob.charAt(pos) !== "[") {
    throw new Error("not in a brace expression");
  }
  const ranges = [];
  const negs = [];
  let i2 = pos + 1;
  let sawStart = false;
  let escaping = false;
  let negate = false;
  let endPos = pos;
  let rangeStart = "";
  WHILE: while (i2 < glob.length) {
    const c = String.fromCodePoint(glob.codePointAt(i2));
    if ((c === "!" || c === "^") && i2 === pos + 1) {
      negate = true;
      i2++;
      continue;
    }
    if (c === "]" && sawStart && !escaping) {
      endPos = i2 + 1;
      break;
    }
    sawStart = true;
    if (c === "\\") {
      if (!escaping) {
        escaping = true;
        i2++;
        continue;
      }
    }
    if (c === "[" && !escaping) {
      for (const [cls, [unip, neg]] of Object.entries(posixClasses)) {
        if (glob.startsWith(cls, i2)) {
          if (rangeStart) {
            return [noMatch, glob.length - pos];
          }
          i2 += cls.length;
          if (neg)
            negs.push(unip);
          else
            ranges.push(unip);
          continue WHILE;
        }
      }
    }
    escaping = false;
    const n = norm(c);
    if (rangeStart) {
      if (n.codePointAt(0) > rangeStart.codePointAt(0)) {
        ranges.push(braceEscape(rangeStart) + "-" + braceEscape(n));
      } else if (n === rangeStart) {
        ranges.push(braceEscape(n));
      }
      rangeStart = "";
      i2 += c.length;
      continue;
    }
    if (glob.startsWith("-]", i2 + c.length)) {
      ranges.push(braceEscape(n + "-"));
      i2 += c.length + 1;
      continue;
    }
    if (glob.startsWith("-", i2 + c.length)) {
      rangeStart = n;
      i2 += c.length + 1;
      continue;
    }
    ranges.push(braceEscape(n));
    i2 += c.length;
  }
  if (endPos < i2) {
    return [noMatch, 0];
  }
  if (!ranges.length && !negs.length) {
    return [noMatch, glob.length - pos];
  }
  const sranges = "[" + (negate ? "^" : "") + ranges.join("") + "]";
  const snegs = "[" + (negate ? "" : "^") + negs.join("") + "]";
  const comb = "^" + (ranges.length && negs.length ? "(" + sranges + "|" + snegs + ")" : ranges.length ? sranges : snegs);
  return [new RegExp(comb, nocase ? "iu" : "u"), endPos - pos];
};

// ../pi/node_modules/@isaacs/nonrecursive-glob-match/dist/esm/index.js
var MATCH = { t: "match", id: 0 };
var extTypes = "!?+*@";
var lit = (ch) => ({ t: "lit", ch });
var reEscape = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
var newFoldRe = (s) => new RegExp(`^${reEscape(s)}$`, "iu");
var foldCache = /* @__PURE__ */ new Map();
var foldRe = (ch) => {
  let re = foldCache.get(ch);
  if (!re) {
    re = newFoldRe(ch);
    if (foldCache.size >= 1e3)
      foldCache.clear();
    foldCache.set(ch, re);
  }
  return re;
};
var litMatch = (l, c) => {
  if (c === l.ch)
    return true;
  if (!l.re)
    return false;
  const code = c.charCodeAt(0);
  if (code >= 128)
    return l.re.test(c);
  const ascii = l.ascii ??= new Uint8Array(128);
  ascii[code] ||= l.re.test(c) ? 1 : 2;
  return ascii[code] === 1;
};
var tokenize = (p, nocase, noext, form, mark) => {
  const toks = [];
  for (let i2 = 0; i2 < p.length; ) {
    const c = String.fromCodePoint(p.codePointAt(i2));
    if (mark) {
      const m = c === "\\" && p.startsWith(mark, i2 + 1) ? 1 : 0;
      if (m || c === mark) {
        const start3 = i2 + m + mark.length;
        const end = p.indexOf(mark, start3);
        const r = /^(-?\d+)\.\.(-?\d+)$/.exec(p.slice(start3, end));
        const alts = end !== -1 && r && numericRange(r[1], r[2]);
        if (alts) {
          toks.push({ t: "ext", type: "@", alts });
          i2 = end + mark.length;
          continue;
        }
      }
    }
    if (c === "\\") {
      const e = p.codePointAt(i2 + 1);
      const ch = e === void 0 ? c : String.fromCodePoint(e);
      toks.push(lit(ch));
      i2 += 1 + ch.length;
      continue;
    }
    if (c === "[") {
      const [re, consumed] = parseClass(p, i2, nocase, form);
      if (consumed) {
        toks.push({ t: "class", re });
        i2 += consumed;
        continue;
      }
    }
    if (!noext && extTypes.includes(c) && p[i2 + 1] === "(") {
      toks.push({ t: "open", type: c });
      i2 += 2;
      continue;
    }
    toks.push(!noext && c === "|" ? { t: "bar" } : !noext && c === ")" ? { t: "close" } : c === "*" ? { t: "star" } : c === "?" ? { t: "any" } : lit(c));
    i2 += c.length;
  }
  return toks;
};
var pair = (toks) => {
  const pairs = /* @__PURE__ */ new Map();
  const stack = [];
  toks.forEach((tok, i2) => {
    if (tok.t === "open")
      stack.push(i2);
    else if (tok.t === "close" && stack.length)
      pairs.set(stack.pop(), i2);
  });
  return pairs;
};
var build = (toks, pairs, start3, end, top) => {
  let seq = [];
  const alts = [seq];
  for (let i2 = start3; i2 < end; i2++) {
    const tok = toks[i2];
    const close = pairs.get(i2);
    if (tok.t === "open" && close !== void 0) {
      const sub = build(toks, pairs, i2 + 1, close, false);
      seq.push({ t: "ext", type: tok.type, alts: sub });
      i2 = close;
    } else if (tok.t === "bar" && !top) {
      alts.push(seq = []);
    } else if (tok.t === "open") {
      seq.push(lit(tok.type), lit("("));
    } else if (tok.t === "bar") {
      seq.push(lit("|"));
    } else if (tok.t === "close") {
      seq.push(lit(")"));
    } else {
      seq.push(tok);
    }
  }
  return alts;
};
var normalize = (items, form) => {
  const out2 = [];
  let run4 = "";
  const flush = () => {
    for (const ch of run4.normalize(form))
      out2.push(lit(ch));
    run4 = "";
  };
  for (const it of items) {
    if (it.t === "lit") {
      run4 += it.ch;
      continue;
    }
    flush();
    out2.push(it.t === "ext" ? { ...it, alts: it.alts.map((a) => normalize(a, form)) } : it);
  }
  flush();
  return out2;
};
var compile = (items, nocase) => {
  let id = 1;
  const split = (out2) => ({ t: "split", id: id++, out: out2 });
  const seq = (items2, next) => items2.reduceRight((next2, it) => item(it, next2), next);
  const item = (it, next) => {
    switch (it.t) {
      case "lit":
        const re = nocase ? foldRe(it.ch) : void 0;
        return { t: "lit", id: id++, ch: it.ch, re, next };
      case "any":
      case "star":
        return { t: it.t, id: id++, next };
      case "class":
        return { t: "class", id: id++, re: it.re, next };
    }
    const alts = (next2) => it.alts.map((a) => seq(a, next2));
    switch (it.type) {
      case "@":
        return split(alts(next));
      case "?":
        return split([next, ...alts(next)]);
      case "!":
        return { t: "neg", id: id++, sub: split(alts(MATCH)), next };
    }
    const after = split([]);
    const entry = split(alts(after));
    after.out.push(next, entry);
    return it.type === "*" ? after : entry;
  };
  const start3 = seq(items, MATCH);
  return [start3, id];
};
var show = (start3) => {
  const lines = [];
  const seen = /* @__PURE__ */ new Set();
  const ref = (n) => n.t === "match" ? "match" : String(n.id);
  const walk = (n, indent) => {
    if (n.t === "match" || seen.has(n))
      return;
    seen.add(n);
    const line = (desc) => lines.push(`${indent}${n.id}: ${desc}`);
    switch (n.t) {
      case "split":
        line(`split -> ${n.out.map(ref).join(", ")}`);
        for (const o of n.out)
          walk(o, indent);
        return;
      case "neg":
        line(`!(${ref(n.sub)}) -> ${ref(n.next)}`);
        walk(n.sub, indent + "  ");
        return walk(n.next, indent);
      case "lit":
        line(`${JSON.stringify(n.ch)} -> ${ref(n.next)}`);
        break;
      case "class":
        line(`${n.re} -> ${ref(n.next)}`);
        break;
      default:
        line(`${n.t === "any" ? "?" : "*"} -> ${ref(n.next)}`);
    }
    walk(n.next, indent);
  };
  walk(start3, "");
  return [`start -> ${ref(start3)}`, ...lines].join("\n");
};
var State2 = class {
  // set by the Sim, to mark the nodes that this state has
  gen;
  threads = [];
  match = false;
  runs = [];
  // the sorted ids of the threads, with 0 for a match, once the
  // state is done
  ids = [];
  constructor(gen) {
    this.gen = gen;
  }
  // no threads, so nothing more can match
  get dead() {
    return !this.threads.length && !this.match && !this.runs.length;
  }
};
var sameState = (a, b) => {
  if (a.ids.length !== b.ids.length)
    return false;
  if (a.runs.length !== b.runs.length)
    return false;
  if (a.ids.some((id, i2) => id !== b.ids[i2]))
    return false;
  return a.runs.every((r) => b.runs.some((o) => o.neg === r.neg && sameState(o.state, r.state)));
};
var marks = (size) => ({
  has: new Float64Array(size),
  seen: new Float64Array(size),
  gen: 0
});
var Sim = class {
  // `.` and `..` only match literal dots, even with `dot:true`
  dots;
  // the string starts with `.`, and `dot:true` is not set
  dotStart;
  #marks;
  constructor(dots, dotStart, marks2) {
    this.dots = dots;
    this.dotStart = dotStart;
    this.#marks = marks2;
  }
  state() {
    return new State2(++this.#marks.gen);
  }
  // sort the ids of a state, once it has all of its threads
  done(state) {
    state.ids = state.threads.map((n) => n.id).sort((a, b) => a - b);
    if (state.match)
      state.ids.unshift(MATCH.id);
    return state;
  }
  // true the first time that the state walks through the node, so
  // that loops in the graph stop
  #visit(state, node) {
    const { seen } = this.#marks;
    if (seen[node.id] === state.gen)
      return false;
    seen[node.id] = state.gen;
    return true;
  }
  #addThread(state, node) {
    const { has } = this.#marks;
    if (has[node.id] === state.gen)
      return false;
    has[node.id] = state.gen;
    state.threads.push(node);
    return true;
  }
  // wildcards only match a leading dot if `dot:true`. In a negated
  // sub-pattern, this does not apply, because the negation itself
  // can not match a leading dot.
  restricted(i2, top) {
    return top && (this.dots || this.dotStart && i2 === 0);
  }
  add(state, node, i2, top) {
    switch (node.t) {
      case "split":
        if (!this.#visit(state, node))
          return;
        for (const o of node.out)
          this.add(state, o, i2, top);
        return;
      case "neg":
        if (!this.#visit(state, node))
          return;
        const sub = this.state();
        this.add(sub, node.sub, i2, false);
        this.done(sub);
        return this.addRun(state, { t: "run", neg: node, state: sub }, i2, top);
      case "star":
        if (this.restricted(i2, top))
          return;
        if (this.#addThread(state, node))
          this.add(state, node.next, i2, top);
        return;
      case "match":
        state.match = true;
        return;
      default:
        this.#addThread(state, node);
    }
  }
  addRun(state, run4, i2, top) {
    for (const r of state.runs) {
      if (r.neg === run4.neg && sameState(r.state, run4.state))
        return;
    }
    state.runs.push(run4);
    if (!run4.state.match) {
      this.add(state, run4.neg.next, i2, top);
    }
  }
  // the threads after char `c`, at index `i`
  step(state, c, i2, top) {
    const next = this.state();
    for (const th of state.threads) {
      switch (th.t) {
        case "lit":
          if (litMatch(th, c)) {
            this.add(next, th.next, i2 + 1, top);
          }
          break;
        case "any":
          if (!this.restricted(i2, top))
            this.add(next, th.next, i2 + 1, top);
          break;
        case "class":
          if (!this.restricted(i2, top) && th.re.test(c)) {
            this.add(next, th.next, i2 + 1, top);
          }
          break;
        case "star":
          if (!this.restricted(i2, top))
            this.add(next, th, i2 + 1, top);
      }
    }
    if (!this.restricted(i2, top)) {
      for (const run4 of state.runs) {
        if (run4.state.dead) {
          this.addRun(next, run4, i2 + 1, top);
          continue;
        }
        const sub = this.step(run4.state, c, i2, false);
        this.addRun(next, { t: "run", neg: run4.neg, state: sub }, i2 + 1, top);
      }
    }
    return this.done(next);
  }
};
var stateKey2 = (state) => {
  const ids = state.ids.join();
  if (!state.runs.length)
    return ids;
  const runs = state.runs.map((r) => `${r.neg.id}(${stateKey2(r.state)})`);
  return `${ids}|${runs.sort().join("|")}`;
};
var DFA_BUDGET = 1 << 18;
var Dfa = class {
  #start;
  #states = /* @__PURE__ */ new Map();
  #size = 0;
  #plain;
  #dotStart;
  #sim;
  #dotSim;
  constructor(start3, marks2) {
    this.#start = start3;
    this.#sim = new Sim(false, false, marks2);
    this.#dotSim = new Sim(false, true, marks2);
  }
  #make(state) {
    return {
      state,
      match: state.match,
      dead: state.dead,
      next: /* @__PURE__ */ new Map()
    };
  }
  #intern(state) {
    const key = stateKey2(state);
    const found = this.#states.get(key);
    if (found)
      return found;
    if (this.#size > DFA_BUDGET)
      this.#clear();
    const d = this.#make(state);
    this.#states.set(key, d);
    this.#size += key.length + 1;
    return d;
  }
  #clear() {
    this.#states.clear();
    this.#size = 0;
    this.#plain = void 0;
    this.#dotStart = void 0;
  }
  start(dotStart) {
    if (dotStart) {
      if (this.#dotStart)
        return this.#dotStart;
      const state2 = this.#dotSim.state();
      this.#dotSim.add(state2, this.#start, 0, true);
      return this.#dotStart = this.#make(this.#dotSim.done(state2));
    }
    if (this.#plain)
      return this.#plain;
    const state = this.#sim.state();
    this.#sim.add(state, this.#start, 0, true);
    return this.#plain = this.#intern(this.#sim.done(state));
  }
  // the next state, after a miss in `d.ascii`
  next(d, c) {
    const code = c.charCodeAt(0);
    const found = code < 128 ? void 0 : d.next.get(c);
    if (found)
      return found;
    const n = d === this.#dotStart ? this.#intern(this.#dotSim.step(d.state, c, 0, true)) : this.#intern(this.#sim.step(d.state, c, 1, true));
    if (code < 128) {
      if (!d.ascii) {
        d.ascii = new Array(128);
        this.#size += 128;
      }
      d.ascii[code] = n;
    } else {
      d.next.set(c, n);
    }
    this.#size++;
    return n;
  }
};
var linear = (start3) => {
  const nodes = [];
  for (let n = start3; n.t !== "match"; n = n.next) {
    if (n.t === "split" || n.t === "neg")
      return void 0;
    nodes.push(n);
  }
  return nodes;
};
var testLinear = (nodes, chars, start3, end) => {
  let ni = 0;
  let ci = start3;
  let starNi = -1;
  let starCi = 0;
  while (ci < end) {
    const n = nodes[ni];
    if (n?.t === "star") {
      starNi = ni++;
      starCi = ci;
      continue;
    }
    const c = chars[ci];
    if (n && (n.t === "any" || n.t === "lit" && litMatch(n, c) || n.t === "class" && n.re.test(c))) {
      ni++;
      ci++;
      continue;
    }
    if (starNi === -1)
      return false;
    ni = starNi + 1;
    ci = ++starCi;
  }
  while (nodes[ni]?.t === "star")
    ni++;
  return ni === nodes.length;
};
var lengths = (items) => {
  let min = 0;
  let max = 0;
  for (const it of items) {
    const [lo, hi] = itemLengths(it);
    min += lo;
    max += hi;
  }
  return [min, max];
};
var itemLengths = (it) => {
  if (it.t === "star")
    return [0, Infinity];
  if (it.t !== "ext")
    return [1, 1];
  if (it.type === "!")
    return [0, Infinity];
  const alts = it.alts.map(lengths);
  const min = Math.min(...alts.map((a) => a[0]));
  const max = Math.max(...alts.map((a) => a[1]));
  const loop = max === 0 ? 0 : Infinity;
  return it.type === "@" ? [min, max] : it.type === "?" ? [0, max] : it.type === "*" ? [0, loop] : [min, loop];
};
var hasAffix = (lits, chars, start3) => {
  for (let j = 0; j < lits.length; j++) {
    if (!litMatch(lits[j], chars[start3 + j]))
      return false;
  }
  return true;
};
var slashOrSurrogate = /[/\ud800-\udfff]/;
var surrogate = /[\ud800-\udfff]/;
var codePoints = (s) => surrogate.test(s) ? [...s] : s;
var noSlash = (s) => {
  if (s.includes("/")) {
    throw new Error("can only match a single path portion, got: " + s);
  }
};
var Matcher = class {
  pattern;
  options;
  #start;
  // the number of node ids
  #size;
  #marks;
  // the Sim for strings that are only `.` or `..`
  #dotsSim;
  // the string to compare, if the pattern has no magic. With
  // `nocase:true`, the RegExp that folds case is made when it is
  // first used.
  #literal;
  #literalFold = false;
  #literalRe;
  // the nodes between the prefix and suffix, if the graph is a
  // single chain
  #linear;
  // the linear nodes are only `*` and `?`, so the length bounds and
  // the prefix and suffix decide the match
  #wild = false;
  // the least and most chars that a match can have
  #min = 0;
  #max = Infinity;
  // the literals that a match must start and end with. Each one
  // matches exactly one char, and they are distinct items in the
  // pattern, so a string that does not have them can not match.
  #prefix = [];
  #suffix = [];
  // the prefix and suffix as strings, if they do not fold case
  #prefixStr;
  #suffixStr;
  // there is a prefix or suffix to check
  #affix = false;
  #dfa;
  #form;
  constructor(pattern, options = {}) {
    if (pattern.includes("/")) {
      throw new Error("can only match a single path portion, got pattern: " + pattern);
    }
    this.pattern = pattern;
    this.options = options;
    const { nocase = false, noext = false, normalize: n } = options;
    this.#form = n === true ? "NFC" : n || void 0;
    const literal2 = /^[?*+@]\(\)$/.test(pattern);
    const toks = tokenize(pattern, nocase, noext || literal2, this.#form, options.rangeMark);
    let [items] = build(toks, pair(toks), 0, toks.length, true);
    if (this.#form)
      items = normalize(items, this.#form);
    const [start3, size] = compile(items, nocase);
    this.#start = start3;
    this.#size = size;
    if (items.every((it) => it.t === "lit")) {
      this.#literal = items.map((it) => it.ch).join("");
      this.#literalFold = nocase;
    } else {
      const lit2 = (it) => it.t !== "lit" ? void 0 : nocase ? { ch: it.ch, re: foldRe(it.ch) } : { ch: it.ch };
      for (const it of items) {
        const l = lit2(it);
        if (!l)
          break;
        this.#prefix.push(l);
      }
      for (let j = items.length - 1; j >= 0; j--) {
        const l = lit2(items[j]);
        if (!l)
          break;
        this.#suffix.unshift(l);
      }
      this.#affix = !!(this.#prefix.length || this.#suffix.length);
      if (!nocase) {
        this.#prefixStr = this.#prefix.map((l) => l.ch).join("");
        this.#suffixStr = this.#suffix.map((l) => l.ch).join("");
      }
      this.#linear = linear(this.#start)?.slice(this.#prefix.length, -this.#suffix.length || void 0);
      this.#wild = !!this.#linear?.every((n2) => n2.t === "star" || n2.t === "any");
      const [min, max] = lengths(items);
      this.#min = min;
      this.#max = max;
    }
  }
  test(s) {
    if (this.#form) {
      noSlash(s);
      return this.#test(s.normalize(this.#form));
    }
    if (slashOrSurrogate.test(s)) {
      noSlash(s);
      return this.#test(s, [...s]);
    }
    return this.#test(s, s);
  }
  /**
   * The same as {@link Matcher#test}, but the string is not checked
   * for `/` chars, so the result for a string that has one is not
   * defined. Only use it for a string that is known to be one path
   * portion, such as a part of a path that was split on `/`. It can
   * be faster, because some patterns do not need to look at each char
   * of the string.
   */
  testUnchecked(s) {
    return this.#test(this.#form ? s.normalize(this.#form) : s);
  }
  // Test a string that has no `/`. `chars` indexes it by code point.
  // If it is not given, it is only found if a step needs it.
  #test(s, chars) {
    if (this.#literal !== void 0) {
      return this.#literalFold ? (this.#literalRe ??= newFoldRe(this.#literal)).test(s) : s === this.#literal;
    }
    const min = this.#min;
    const max = this.#max;
    if (chars === void 0) {
      const most = s.length;
      const least = most + 1 >> 1;
      if (most < min || least > max)
        return false;
      if (least < min || most > max)
        chars = codePoints(s);
    }
    if (chars !== void 0 && (chars.length < min || chars.length > max)) {
      return false;
    }
    const prefix2 = this.#prefix.length;
    if (this.#affix) {
      if (this.#prefixStr !== void 0 && this.#suffixStr !== void 0) {
        if (!s.startsWith(this.#prefixStr) || !s.endsWith(this.#suffixStr)) {
          return false;
        }
      } else {
        chars ??= codePoints(s);
        const end = chars.length - this.#suffix.length;
        if (!hasAffix(this.#prefix, chars, 0) || !hasAffix(this.#suffix, chars, end)) {
          return false;
        }
      }
    }
    const dotStart = !this.options.dot && s.startsWith(".");
    if (this.#linear) {
      if (s === "." || s === "..")
        return false;
      if (dotStart && !prefix2)
        return false;
      if (this.#wild)
        return true;
      chars ??= codePoints(s);
      const end = chars.length - this.#suffix.length;
      return testLinear(this.#linear, chars, prefix2, end);
    }
    chars ??= codePoints(s);
    if (s === "." || s === "..") {
      this.#marks ??= marks(this.#size);
      const sim = this.#dotsSim ??= new Sim(true, false, this.#marks);
      const start3 = sim.state();
      sim.add(start3, this.#start, 0, true);
      let state = sim.done(start3);
      for (let i2 = 0; i2 < chars.length; i2++) {
        state = sim.step(state, chars[i2], i2, true);
      }
      return state.match;
    }
    this.#marks ??= marks(this.#size);
    const dfa = this.#dfa ??= new Dfa(this.#start, this.#marks);
    let d = dfa.start(dotStart);
    const str = chars === s;
    for (let i2 = 0; i2 < chars.length; i2++) {
      if (d.dead)
        return false;
      const code = str ? s.charCodeAt(i2) : chars[i2].charCodeAt(0);
      d = d.ascii?.[code] ?? dfa.next(d, chars[i2]);
    }
    return d.match;
  }
  /** a readable listing of the state machine */
  toString() {
    return show(this.#start);
  }
};

// ../pi/node_modules/minimatch/dist/esm/assert-valid-pattern.js
var MAX_PATTERN_LENGTH = 1024 * 64;
var assertValidPattern = (pattern) => {
  if (typeof pattern !== "string") {
    throw new TypeError("invalid pattern");
  }
  if (pattern.length > MAX_PATTERN_LENGTH) {
    throw new TypeError("pattern is too long");
  }
};

// ../pi/node_modules/minimatch/dist/esm/escape.js
var escape = (s, { windowsPathsNoEscape = false, magicalBraces = false } = {}) => {
  const e = magicalBraces ? windowsPathsNoEscape ? s.replace(/[?*()[\]{}]/g, "[$&]") : s.replace(/[?*()[\]\\{}]/g, "\\$&") : windowsPathsNoEscape ? s.replace(/[?*()[\]]/g, "[$&]") : s.replace(/[?*()[\]\\]/g, "\\$&");
  const c = e.charAt(0);
  if (c === "#") {
    return (windowsPathsNoEscape ? "[#]" : "\\#") + e.slice(1);
  }
  if (c === "!") {
    return (windowsPathsNoEscape ? "@(!)" : "\\!") + e.slice(1);
  }
  return e;
};

// ../pi/node_modules/minimatch/dist/esm/unescape.js
var unescape = (s, { windowsPathsNoEscape = false, magicalBraces = true } = {}) => {
  if (windowsPathsNoEscape && s.startsWith("@(!)")) {
    return "!" + unescape(s.slice(4), { windowsPathsNoEscape, magicalBraces });
  }
  if (magicalBraces) {
    return windowsPathsNoEscape ? s.replace(/\[([^/\\])\]/g, "$1") : s.replace(/((?!\\).|^)\[([^/\\])\]/g, "$1$2").replace(/\\([^/])/g, "$1");
  }
  return windowsPathsNoEscape ? s.replace(/\[([^/\\{}])\]/g, "$1") : s.replace(/((?!\\).|^)\[([^/\\{}])\]/g, "$1$2").replace(/\\([^/{}])/g, "$1");
};

// ../pi/node_modules/minimatch/dist/esm/index.js
var DEFAULT_BRACE_EXPAND_MAX = 1e5;
var DEFAULT_GLOB_STAR_RECURSION_MAX = 200;
var AWE_KEY = "allowWindowsEscape";
var minimatch = (p, pattern, options) => {
  assertValidPattern(pattern);
  if (!options?.nocomment && pattern.charAt(0) === "#") {
    return false;
  }
  return cachedMinimatch(pattern, options).match(p);
};
var cache = /* @__PURE__ */ new Map();
var oldCache = /* @__PURE__ */ new Map();
var cacheSize = 0;
var cacheTotalWeight = 0;
var cacheMax = 256;
var cacheMaxWeight = 1 << 15;
var cacheMaxEntryWeight = 1 << 12;
var cacheWeight = (mm) => {
  let w = mm.pattern.length;
  for (const s of mm.globSet) {
    w += s.length + 1;
    if (w > cacheMaxEntryWeight)
      break;
  }
  return w;
};
var tri = (v) => v === void 0 ? 0 : v ? 2 : 1;
var booleanWeights = new Map(Object.keys({
  nobrace: 0,
  nocomment: 0,
  nonegate: 0,
  noglobstar: 0,
  noext: 0,
  nonull: 0,
  partial: 0,
  dot: 0,
  nocase: 0,
  nocaseMagicOnly: 0,
  magicalBraces: 0,
  matchBase: 0,
  flipNegate: 0,
  preserveMultipleSlashes: 0,
  windowsNoMagicRoot: 0
}).map((k, i2) => [k, 24 * 3 ** i2]));
var optionsKey = (o) => {
  let n = 0;
  let wpe = false;
  for (const k in o) {
    const v = o[k];
    switch (k) {
      // the same test as the Minimatch constructor
      case "windowsPathsNoEscape":
        if (v)
          wpe = true;
        break;
      case AWE_KEY:
        if (v === false)
          wpe = true;
        break;
      case "platform": {
        const p = v || defaultPlatform;
        if (p === defaultPlatform)
          break;
        if (p === "darwin")
          n += 3;
        else if (p === "win32")
          n += 6;
        else if (p === "linux")
          n += 9;
        else
          return JSON.stringify(o);
        break;
      }
      case "optimizationLevel":
        if (v === void 0)
          break;
        n += v >= 2 ? 1 : v >= 1 ? 0 : 2;
        break;
      case "braceExpandMax":
        if (v !== void 0 && v !== DEFAULT_BRACE_EXPAND_MAX) {
          return JSON.stringify(o);
        }
        break;
      case "maxGlobstarRecursion":
        if (v !== void 0 && v !== DEFAULT_GLOB_STAR_RECURSION_MAX) {
          return JSON.stringify(o);
        }
        break;
      case "normalize":
        if (v !== void 0)
          return JSON.stringify(o);
        break;
      default:
        n += (booleanWeights.get(k) ?? 0) * tri(v);
    }
  }
  return wpe ? n + 12 : n;
};
var copyOptions = (o) => {
  const copy = {};
  for (const k in o)
    copy[k] = o[k];
  return copy;
};
var cachedMinimatch = (pattern, options) => {
  const key = options ? optionsKey(options) : 0;
  let mm = cache.get(key)?.get(pattern);
  if (mm)
    return mm;
  mm = oldCache.get(key)?.get(pattern) ?? new Minimatch(pattern, copyOptions(options));
  const weight = cacheWeight(mm);
  if (weight > cacheMaxEntryWeight)
    return mm;
  if (cacheSize >= cacheMax || cacheTotalWeight + weight > cacheMaxWeight) {
    oldCache = cache;
    cache = /* @__PURE__ */ new Map();
    cacheSize = 0;
    cacheTotalWeight = 0;
  }
  let byPattern = cache.get(key);
  if (!byPattern)
    cache.set(key, byPattern = /* @__PURE__ */ new Map());
  byPattern.set(pattern, mm);
  cacheSize++;
  cacheTotalWeight += weight;
  return mm;
};
var defaultPlatform = typeof process === "object" && process ? process.env?.__MINIMATCH_TESTING_PLATFORM__ || process.platform : "posix";
var path = {
  win32: { sep: "\\" },
  posix: { sep: "/" }
};
var sep = defaultPlatform === "win32" ? path.win32.sep : path.posix.sep;
minimatch.sep = sep;
var GLOBSTAR = /* @__PURE__ */ Symbol("globstar **");
minimatch.GLOBSTAR = GLOBSTAR;
var filter = (pattern, options) => {
  let mm;
  return (p) => (mm ??= cachedMinimatch(pattern, options)).match(p);
};
minimatch.filter = filter;
var ext = (a, b = {}) => Object.assign({}, a, b);
var defaults = (def) => {
  if (!def || typeof def !== "object" || !Object.keys(def).length) {
    return minimatch;
  }
  const orig = minimatch;
  const m = (p, pattern, options = {}) => orig(p, pattern, ext(def, options));
  return Object.assign(m, {
    Minimatch: class Minimatch extends orig.Minimatch {
      constructor(pattern, options = {}) {
        super(pattern, ext(def, options));
      }
      static defaults(options) {
        return orig.defaults(ext(def, options)).Minimatch;
      }
    },
    unescape: (s, options = {}) => orig.unescape(s, ext(def, options)),
    escape: (s, options = {}) => orig.escape(s, ext(def, options)),
    filter: (pattern, options = {}) => orig.filter(pattern, ext(def, options)),
    defaults: (options) => orig.defaults(ext(def, options)),
    braceExpand: (pattern, options = {}) => orig.braceExpand(pattern, ext(def, options)),
    match: (list, pattern, options = {}) => orig.match(list, pattern, ext(def, options)),
    sep: orig.sep,
    GLOBSTAR
  });
};
minimatch.defaults = defaults;
var braceExpand = (pattern, options = {}) => {
  assertValidPattern(pattern);
  if (options.nobrace || !/\{(?:(?!\{).)*\}/.test(pattern)) {
    return [pattern];
  }
  let p = pattern.replace(/\\\\/g, "\\\\\\\\");
  if (options.windowsPathsNoEscape || options[AWE_KEY] === false) {
    p = p.replace(/\[([{}])\]/g, "[\\$1]");
  }
  return expand2(p, { max: options.braceExpandMax });
};
minimatch.braceExpand = braceExpand;
var RANGE_MIN = 100;
var rangeRe = /(?<![\\$])\{(-?\d+)\.\.(-?\d+)\}/g;
var inRepeatOrNegExt = (portion, mark) => {
  const stack = [];
  for (let i2 = 0; i2 < portion.length; i2++) {
    const c = portion.charAt(i2);
    if (c === "\\") {
      i2++;
    } else if (c === mark) {
      if (stack.some((t) => t !== "@" && t !== "?"))
        return true;
    } else if (portion.charAt(i2 + 1) === "(" && "!?+*@".includes(c)) {
      stack.push(c);
      i2++;
    } else if (c === ")") {
      stack.pop();
    }
  }
  return false;
};
var match = (list, pattern, options = {}) => {
  const mm = new Minimatch(pattern, options);
  list = list.filter((f) => mm.match(f));
  if (mm.options.nonull && !list.length) {
    list.push(pattern);
  }
  return list;
};
minimatch.match = match;
var globMagic = /[?*]|[+@!]\(.*?\)|\[|\]/;
var classEnd = (pattern, start3) => {
  let i2 = start3 + 1;
  if (pattern.charAt(i2) === "!" || pattern.charAt(i2) === "^")
    i2++;
  let sawStart = false;
  for (; i2 < pattern.length; i2++) {
    const c = pattern.charAt(i2);
    if (c === "]" && sawStart)
      return i2;
    sawStart = true;
    if (c === "\\")
      i2++;
  }
  return -1;
};
var literal = (pattern, noext) => {
  if (!noext && (pattern === "+()" || pattern === "@()"))
    return pattern;
  let lit2 = "";
  for (let i2 = 0; i2 < pattern.length; i2++) {
    const c = pattern.charAt(i2);
    if (c === "\\") {
      lit2 += pattern.charAt(++i2) || c;
    } else if (c === "*" || c === "?") {
      return void 0;
    } else if (c === "[") {
      const close = classEnd(pattern, i2);
      if (close === -1) {
        lit2 += c;
        continue;
      }
      let body2 = pattern.slice(i2 + 1, close);
      if (body2.startsWith("\\"))
        body2 = body2.slice(1);
      if ([...body2].length !== 1 || "!^".includes(pattern.charAt(i2 + 1))) {
        return void 0;
      }
      lit2 += body2;
      i2 = close;
    } else if (!noext && "+@!".includes(c) && pattern.charAt(i2 + 1) === "(" && pattern.includes(")", i2 + 2)) {
      return void 0;
    } else {
      lit2 += c;
    }
  }
  return lit2;
};
var MAX_EXTGLOBS = 256;
var extglobCount = (pattern) => {
  let n = 0;
  for (let i2 = 0; i2 < pattern.length - 1; i2++) {
    const c = pattern.charAt(i2);
    if (c === "\\") {
      i2++;
    } else if ("+@!?*".includes(c) && pattern.charAt(i2 + 1) === "(") {
      n++;
      i2++;
    }
  }
  return n;
};
var assertValidExtglobs = (pattern) => {
  if (extglobCount(pattern) > MAX_EXTGLOBS) {
    throw new TypeError("pattern has too many extglobs");
  }
};
var extSafe = (pattern) => {
  if (/^[?*+@]\(\)$/.test(pattern) || pattern.includes("[:"))
    return false;
  let depth = 0;
  for (let i2 = 0; i2 < pattern.length; i2++) {
    const c = pattern.charAt(i2);
    if (c === "\\") {
      if (++i2 === pattern.length)
        return false;
    } else if (c === "[") {
      const close = classEnd(pattern, i2);
      if (close !== -1)
        i2 = close;
    } else if ("+@!?*".includes(c) && pattern.charAt(i2 + 1) === "(") {
      depth++;
      i2++;
    } else if (c === ")") {
      if (!depth--)
        return false;
    } else if (c === "|" && !depth) {
      return false;
    }
  }
  return !depth;
};
var lastSplit;
var lastChecked;
var portionMatch = (p, f) => typeof p === "string" ? f === p : f !== "" && p.testUnchecked(f);
var endIndex = (p, last, lastStart, prev, prevStart) => portionMatch(p, last) ? lastStart : prev !== void 0 && portionMatch(p, prev) ? prevStart : -1;
var isDots = (p) => p === "." || p === "..";
var isDrive = (p) => typeof p === "string" && /^[a-z]:$/i.test(p);
var isLongUNC = (p) => typeof p === "string" && /^unc$/i.test(p);
var uncHost = (p) => {
  if (p[0] !== "" || p[1] !== "")
    return -1;
  const h = p[2] !== "?" ? 2 : isLongUNC(p[3]) ? 4 : -1;
  const host = p[h];
  const share = p[h + 1];
  return h !== -1 && host !== void 0 && host !== "" && host !== GLOBSTAR && share !== void 0 && share !== "" && share !== GLOBSTAR ? h : -1;
};
var walkable = (p, dot) => !isDots(p) && (dot || !p.startsWith("."));
var dotPortion = (f, start3, end, dot, sep2) => {
  for (let k = start3; k < end; ) {
    if (f.charCodeAt(k) === 46) {
      if (!dot)
        return true;
      const n = f.charCodeAt(k + 1) === 46 ? k + 2 : k + 1;
      if (n >= end || isSep(f.charCodeAt(n), sep2))
        return true;
    }
    const s = nextSep(f, k, sep2);
    if (s === -1)
      return false;
    k = s + 1;
    while (k < end && isSep(f.charCodeAt(k), sep2))
      k++;
  }
  return false;
};
var isSep = (c, sep2) => sep2 === "/" ? c === 47 : sep2 === "\\" ? c === 92 : c === 47 || c === 92;
var nextSep = (f, from, sep2) => {
  if (sep2 !== "both")
    return f.indexOf(sep2, from);
  const s = f.indexOf("/", from);
  const b = f.indexOf("\\", from);
  return s === -1 ? b : b === -1 ? s : Math.min(s, b);
};
var lastSep = (f, from, sep2) => sep2 !== "both" ? f.lastIndexOf(sep2, from) : Math.max(f.lastIndexOf("/", from), f.lastIndexOf("\\", from));
var PENDING = {};
var Minimatch = class {
  options;
  set;
  pattern;
  windowsPathsNoEscape;
  nonegate;
  negate;
  comment;
  empty;
  preserveMultipleSlashes;
  partial;
  globSet;
  globParts;
  nocase;
  isWindows;
  platform;
  windowsNoMagicRoot;
  maxGlobstarRecursion;
  // the path can be checked against the last portion, and the string
  // portions, of each row before it is split. See #canMatch.
  #endCheck;
  #literalCheck;
  // level 2 resolves `.` and `..` portions in the path
  #level2;
  // the unicode normalization form, if any
  #form;
  // the string portions of each row in the set
  #literals = [];
  // the rows that #canMatch can match without splitting the path
  #shapes = [];
  // the rows whose last portion can be checked against the path's
  #endRows = [];
  // brace expansion can make the same portion in many rows, so they
  // share one Matcher, and the states that it caches
  #matchers = /* @__PURE__ */ new Map();
  // parse() returns PENDING in place of a Matcher
  #pending = false;
  // the char that marks numeric ranges in globSet, if any
  #rangeMark;
  // the GlobstarParts of each pattern row, by start index and partial
  #globstarParts = /* @__PURE__ */ new WeakMap();
  constructor(pattern, options = {}) {
    assertValidPattern(pattern);
    options = options || {};
    this.options = options;
    this.maxGlobstarRecursion = options.maxGlobstarRecursion ?? DEFAULT_GLOB_STAR_RECURSION_MAX;
    this.pattern = pattern;
    this.platform = options.platform || defaultPlatform;
    this.isWindows = this.platform === "win32";
    this.windowsPathsNoEscape = !!options.windowsPathsNoEscape || options[AWE_KEY] === false;
    if (this.windowsPathsNoEscape) {
      this.pattern = this.pattern.replace(/\\/g, "/");
    }
    this.preserveMultipleSlashes = !!options.preserveMultipleSlashes;
    this.negate = false;
    this.nonegate = !!options.nonegate;
    this.comment = false;
    this.empty = false;
    this.partial = !!options.partial;
    this.nocase = !!this.options.nocase;
    this.windowsNoMagicRoot = options.windowsNoMagicRoot !== void 0 ? options.windowsNoMagicRoot : !!(this.isWindows && this.nocase);
    this.globSet = [];
    this.globParts = [];
    this.set = [];
    this.#endCheck = !this.preserveMultipleSlashes;
    this.#level2 = (options.optimizationLevel ?? 1) >= 2;
    const n = options.normalize;
    this.#form = n === true ? "NFC" : n || void 0;
    this.make();
    const drives = this.set.map((row) => this.#rootIndex(row));
    this.#endRows = this.set.map((row, r) => this.#endCheck && row.length - 1 > drives[r]);
    this.#literals = this.set.map((row, r) => {
      const end = this.#endRows[r] ? row.length - 1 : row.length;
      const lits = row.slice(drives[r] + 1, end).filter((p) => typeof p === "string" && !!p);
      return [...new Set(lits)];
    });
    this.#literalCheck = this.#literals.some((l) => l.length);
    this.#shapes = this.set.map((row, r) => {
      const [p0, p1, p2] = row;
      if (this.#endRows[r] && row.length === 2) {
        if (p0 === GLOBSTAR && p1 !== GLOBSTAR)
          return "tail";
      }
      if (this.#endRows[r] && options.matchBase && row.length === 1 && p0 !== GLOBSTAR && p0 !== "") {
        return "base";
      }
      if (!this.#endCheck || drives[r] !== -1)
        return void 0;
      if (row.length === 3 && p0 === GLOBSTAR && p2 === GLOBSTAR && p1 !== GLOBSTAR && p1 !== "" && // the portion between is only matched below this limit
      this.maxGlobstarRecursion > 0) {
        return "mid";
      }
      if (row.length === 2 && p1 === GLOBSTAR && p0 !== GLOBSTAR && p0 !== "") {
        return "head";
      }
      return void 0;
    });
  }
  // a string portion of a pattern, normalized if the option is set
  #norm(p) {
    return this.#form ? p.normalize(this.#form) : p;
  }
  // On Windows, the index of the last root portion of a row, as
  // #matchRow finds it: 0 for `c:/...`, 3 for `//?/c:/...` and
  // `//host/share/...`, and 5 for `//?/UNC/host/share/...`. Otherwise
  // -1.
  #rootIndex(row) {
    if (!this.isWindows)
      return -1;
    if (isDrive(row[0]))
      return 0;
    const uncDrive = row[0] === "" && row[1] === "" && row[2] === "?" && isDrive(row[3]);
    if (uncDrive)
      return 3;
    const h = uncHost(row);
    return h === -1 ? -1 : h + 1;
  }
  hasMagic() {
    if (this.options.magicalBraces && this.set.length > 1) {
      return true;
    }
    for (const pattern of this.set) {
      for (const part of pattern) {
        if (typeof part !== "string")
          return true;
      }
    }
    return false;
  }
  make() {
    const pattern = this.pattern;
    const options = this.options;
    if (!options.nocomment && pattern.charAt(0) === "#") {
      this.comment = true;
      return;
    }
    if (!pattern) {
      this.empty = true;
      return;
    }
    this.parseNegate();
    this.globSet = [...new Set(this.#expandBraces())];
    const rawGlobParts = this.globSet.map((s) => this.#slashSplit(s));
    this.globParts = this.preprocess(rawGlobParts);
    this.#pending = true;
    let set = this.globParts.map((s, _, __) => {
      if (this.isWindows && this.windowsNoMagicRoot) {
        const n = s[2] === "?" && isLongUNC(s[3]) ? 6 : 4;
        const isUNC = s[0] === "" && s[1] === "" && (s[2] === "?" || !globMagic.test(s[2])) && s.slice(3, n).every((p) => !globMagic.test(p));
        const isDrive2 = /^[a-z]:/i.test(s[0]);
        if (isUNC) {
          return [
            ...s.slice(0, n).map((p) => this.#norm(p)),
            ...s.slice(n).map((ss) => this.parse(ss))
          ];
        } else if (isDrive2) {
          return [
            this.#norm(s[0]),
            ...s.slice(1).map((ss) => this.parse(ss))
          ];
        }
      }
      return s.map((ss) => this.parse(ss));
    });
    this.set = set.filter((s) => s.indexOf(false) === -1);
    if (this.isWindows) {
      for (let i2 = 0; i2 < this.set.length; i2++) {
        const p = this.set[i2];
        if (p[0] === "" && p[1] === "" && this.globParts[i2][2] === "?" && (isDrive(p[3]) || isLongUNC(this.globParts[i2][3]))) {
          if (isLongUNC(this.globParts[i2][3]))
            p[3] = "UNC";
          p[2] = "?";
        }
      }
    }
    if (!options.noext)
      this.mergeRows();
    this.#pending = false;
    this.set.forEach((row, i2) => {
      for (let k = 0; k < row.length; k++) {
        if (row[k] === PENDING) {
          row[k] = this.parse(this.globParts[i2][k]);
        }
      }
    });
  }
  // Merge rows that only differ in one portion, where each of them
  // is a Matcher, into one row that matches any of them with
  // `@(a|b|...)`. Then a path is only walked once for all of them,
  // for example with `**/*.{js,ts}`.
  mergeRows() {
    let merged = true;
    while (merged) {
      merged = false;
      if (this.set.length < 2)
        return;
      let keys = this.#mergeKeys();
      const len = Math.max(0, ...this.set.map((r) => r.length));
      for (let k = 0; k < len; k++) {
        const groups = /* @__PURE__ */ new Map();
        const R = this.set.length + 1;
        this.set.forEach((row, i2) => {
          if (!(row[k] instanceof Matcher || row[k] === PENDING) || !extSafe(this.globParts[i2][k])) {
            return;
          }
          const { pre, suf } = keys[i2];
          const key = pre[k] * R + suf[k + 1];
          const g = groups.get(key);
          if (g)
            g.push(i2);
          else
            groups.set(key, [i2]);
        });
        const drop = /* @__PURE__ */ new Set();
        for (const g of groups.values()) {
          if (g.length < 2)
            continue;
          const [first, ...rest] = g;
          const alts = g.map((i2) => this.globParts[i2][k]);
          const glob = `@(${alts.join("|")})`;
          if (extglobCount(glob) > MAX_EXTGLOBS)
            continue;
          this.globParts[first][k] = glob;
          this.set[first][k] = this.parse(glob);
          for (const i2 of rest)
            drop.add(i2);
        }
        if (drop.size) {
          merged = true;
          this.set = this.set.filter((_, i2) => !drop.has(i2));
          this.globParts = this.globParts.filter((_, i2) => !drop.has(i2));
          if (this.set.length < 2)
            return;
          keys = this.#mergeKeys();
        }
      }
    }
  }
  // For each row, number ids for its prefixes and suffixes, such that
  // pre[k] identifies parts[0..k) and suf[k] identifies parts[k..n).
  // Two rows are the same other than at portion k exactly when they
  // have the same pre[k] and suf[k + 1]. This is linear in the size of
  // the rows, where joining the whole row for every k was quadratic.
  #mergeKeys() {
    const partIds = /* @__PURE__ */ new Map();
    const ids = this.globParts.map((parts2) => parts2.map((s) => {
      let id = partIds.get(s);
      if (id === void 0)
        partIds.set(s, id = partIds.size);
      return id;
    }));
    const P = partIds.size;
    const len = Math.max(0, ...ids.map((r) => r.length));
    const keys = ids.map((r) => ({
      pre: [0],
      suf: new Array(r.length + 1).fill(0)
    }));
    for (let k = 0; k < len; k++) {
      const m = /* @__PURE__ */ new Map();
      ids.forEach((r, i2) => {
        if (k >= r.length)
          return;
        const { pre } = keys[i2];
        const key = pre[k] * P + r[k];
        let id = m.get(key);
        if (id === void 0)
          m.set(key, id = m.size + 1);
        pre.push(id);
      });
    }
    for (let k = len - 1; k >= 0; k--) {
      const m = /* @__PURE__ */ new Map();
      ids.forEach((r, i2) => {
        if (k >= r.length)
          return;
        const { suf } = keys[i2];
        const key = suf[k + 1] * P + r[k];
        let id = m.get(key);
        if (id === void 0)
          m.set(key, id = m.size + 1);
        suf[k] = id;
      });
    }
    return keys;
  }
  // various transforms to equivalent pattern sets that are
  // faster to process in a filesystem walk.  The goal is to
  // eliminate what we can, and push all ** patterns as far
  // to the right as possible, even if it increases the number
  // of patterns that we have to process.
  preprocess(globParts) {
    if (this.options.noglobstar) {
      for (const partset of globParts) {
        for (let j = 0; j < partset.length; j++) {
          if (partset[j] === "**") {
            partset[j] = "*";
          }
        }
      }
    }
    const { optimizationLevel = 1 } = this.options;
    if (optimizationLevel >= 2) {
      globParts = this.firstPhasePreProcess(globParts);
      globParts = this.secondPhasePreProcess(globParts);
    } else if (optimizationLevel >= 1) {
      globParts = this.levelOneOptimize(globParts);
    } else {
      globParts = this.adjascentGlobstarOptimize(globParts);
    }
    return globParts;
  }
  // just get rid of adjascent ** portions
  adjascentGlobstarOptimize(globParts) {
    return globParts.map((parts2) => {
      let gs = -1;
      while (-1 !== (gs = parts2.indexOf("**", gs + 1))) {
        let i2 = gs;
        while (parts2[i2 + 1] === "**") {
          i2++;
        }
        if (i2 !== gs) {
          parts2.splice(gs, i2 - gs);
        }
      }
      return parts2;
    });
  }
  // get rid of adjascent ** and resolve .. portions
  levelOneOptimize(globParts) {
    return globParts.map((parts2) => {
      const root = this.#rootIndex(parts2) + 1;
      parts2 = parts2.reduce((set, part) => {
        const prev = set[set.length - 1];
        if (part === "**" && prev === "**") {
          return set;
        }
        if (part === "..") {
          if (set.length > root && prev && prev !== ".." && prev !== "." && prev !== "**") {
            set.pop();
            return set;
          }
        }
        set.push(part);
        return set;
      }, []);
      return parts2.length === 0 ? [""] : parts2;
    });
  }
  // Check the path against each row before it is split. 'no' if no
  // row can match, so it does not need to be split. 'yes' if a row of
  // `**` and one more portion matches. 'maybe' if it must be split to
  // know. None of this applies with partial, where the path can end
  // before the row does.
  //
  // On Windows, `\` is a separator in the path too, and the portions of
  // a row up to its drive letter or UNC share are not checked (see
  // #rootIndex).
  //
  // Each string portion of a row must be a portion of the path, so the
  // path must contain it. Level 2 can only take portions out of the
  // path, so this is still true then.
  //
  // The last portion of a row must match the last portion of the path,
  // or the one before a trailing `/` (as a/* and a/**/* match a/b/).
  // This does not apply to rows that end in **, rows that end in a
  // root, or preserveMultipleSlashes (which can leave more
  // than one '' at the end). At level 2, it does not apply if that
  // portion is `.` or `..`, which can be
  // resolved away. Level 2 only takes other portions out of the
  // middle of the path.
  //
  // A row of `**/x` then matches if the ** can walk the portions
  // before the one that x matches, the same as #matchGlobstar. At
  // level 2, this is only known if none of them are `.` or `..`, so
  // that the path does not change when it is resolved.
  #canMatch(f) {
    const sep2 = !this.isWindows || !f.includes("\\") ? "/" : f.includes("/") ? "both" : "\\";
    let ends = this.#endCheck ? 0 : -1;
    let last = "";
    let lastStart = 0;
    let prev;
    let prevStart = 0;
    const dot = !!this.options.dot;
    ROWS: for (let r = 0; r < this.set.length; r++) {
      const row = this.set[r];
      const p = row[row.length - 1];
      let end = ends !== -1 && this.#endRows[r] && p !== GLOBSTAR;
      if (end && ends === 0) {
        const i2 = lastSep(f, f.length, sep2);
        lastStart = i2 + 1;
        last = f.slice(lastStart);
        if (last === "" && i2 >= 0) {
          let j = i2;
          while (j > 0 && isSep(f.charCodeAt(j - 1), sep2))
            j--;
          prevStart = j === 0 ? 0 : lastSep(f, j - 1, sep2) + 1;
          prev = f.slice(prevStart, j);
        }
        const resolves = this.#level2 && (isDots(last) || last === "" && prev !== void 0 && isDots(prev));
        ends = resolves ? -1 : 1;
        end = !resolves;
      }
      let tailStart = -1;
      if (end && typeof p === "string") {
        tailStart = endIndex(p, last, lastStart, prev, prevStart);
        if (tailStart === -1)
          continue;
      }
      if (this.#literalCheck) {
        for (const l of this.#literals[r]) {
          if (!f.includes(l))
            continue ROWS;
        }
      }
      if (end && typeof p === "object") {
        tailStart = endIndex(p, last, lastStart, prev, prevStart);
        if (tailStart === -1)
          continue;
      }
      const shape = this.#shapes[r];
      if (shape === "base" && end)
        return "yes";
      if (shape === "tail" && end) {
        if (this.#level2 && dotPortion(f, 0, tailStart, true, sep2)) {
          return "maybe";
        }
        if (!dotPortion(f, 0, tailStart, dot, sep2))
          return "yes";
        continue;
      }
      if (shape === "mid" || shape === "head") {
        const m = this.#walk(f, row, shape === "head", dot, sep2);
        if (m !== "no")
          return m;
        continue;
      }
      return "maybe";
    }
    return "no";
  }
  // Match a row of a known shape against the split path, the same as
  // #matchGlobstar and #matchGlobStarBodySections do. None of these
  // rows have a drive letter, so they start at the first portion.
  #matchShape(file, row, shape) {
    const dot = !!this.options.dot;
    const n = file.length;
    if (shape === "head") {
      if (n < 2 || !portionMatch(row[0], file[0])) {
        return false;
      }
      for (let i2 = 1; i2 < n; i2++)
        if (!walkable(file[i2], dot))
          return false;
      return true;
    }
    const x = row[1];
    if (shape === "tail") {
      let t = n - 1;
      if (!portionMatch(x, file[t])) {
        if (file[t] !== "" || n === 1 || !portionMatch(x, file[--t])) {
          return false;
        }
      }
      for (let i2 = 0; i2 < t; i2++)
        if (!walkable(file[i2], dot))
          return false;
      return true;
    }
    for (let k = 0; k < n; k++) {
      if (portionMatch(x, file[k]) && k + 1 < n) {
        let i2 = k + 1;
        while (i2 < n && walkable(file[i2], dot))
          i2++;
        if (i2 === n)
          return true;
      }
      if (!walkable(file[k], dot))
        return false;
    }
    return false;
  }
  // Match a row of `**/x/**` or `x/**` against the path, the same as
  // #matchGlobstar and #matchGlobStarBodySections do once it is split.
  // x must match a portion (the first one, for `x/**`), the ** before
  // it must be able to walk the portions before that one, and there
  // must be a portion after it, which the ** after it can walk. At
  // level 2, this is only known if no portion is `.` or `..`.
  #walk(f, row, head2, dot, sep2) {
    if (this.#level2 && dotPortion(f, 0, f.length, true, sep2))
      return "maybe";
    const x = row[head2 ? 0 : 1];
    let s = 0;
    for (let e = nextSep(f, s, sep2); e !== -1; e = nextSep(f, s, sep2)) {
      let next = e + 1;
      while (next < f.length && isSep(f.charCodeAt(next), sep2))
        next++;
      const hit = typeof x === "string" ? e - s === x.length && f.startsWith(x, s) : e > s && x.testUnchecked(f.slice(s, e));
      if (hit && !dotPortion(f, next, f.length, dot, sep2))
        return "yes";
      if (head2 || dotPortion(f, s, next, dot, sep2))
        return "no";
      s = next;
    }
    return "no";
  }
  // the last split, if it was the same path with the same split
  // settings
  #cachedSplit(f) {
    const last = lastSplit;
    return last?.f === f && last.isWindows === this.isWindows && last.preserveMultipleSlashes === this.preserveMultipleSlashes && last.normalize === this.#form ? last : void 0;
  }
  // split a path for match(), and keep the parts for the next call
  #split(f) {
    const { isWindows, preserveMultipleSlashes } = this;
    let parts2 = this.#slashSplit(isWindows ? f.split("\\").join("/") : f);
    const normalize2 = this.#form;
    if (normalize2)
      parts2 = parts2.map((p) => p.normalize(normalize2));
    lastSplit = {
      f,
      isWindows,
      preserveMultipleSlashes,
      normalize: normalize2,
      parts: parts2
    };
    return lastSplit;
  }
  // resolve `.` and `..` portions of a path, for level 2
  #levelTwoFileOptimize(file) {
    const parts2 = [...file];
    let didSomething = false;
    do {
      didSomething = false;
      if (!this.preserveMultipleSlashes) {
        for (let i2 = 1; i2 < parts2.length - 1; i2++) {
          const p = parts2[i2];
          if (i2 === 1 && p === "" && parts2[0] === "")
            continue;
          if (p === "." || p === "") {
            didSomething = true;
            parts2.splice(i2, 1);
            i2--;
          }
        }
        if (parts2[0] === "." && parts2.length === 2 && (parts2[1] === "." || parts2[1] === "")) {
          didSomething = true;
          parts2.pop();
        }
      }
      const root = this.#rootIndex(parts2) + 1;
      let dd = root;
      while (-1 !== (dd = parts2.indexOf("..", dd + 1))) {
        const p = parts2[dd - 1];
        if (p && p !== "." && p !== ".." && p !== "**") {
          didSomething = true;
          parts2.splice(dd - 1, 2);
          dd = Math.max(dd - 2, root);
        }
      }
    } while (didSomething);
    return parts2.length === 0 ? [""] : parts2;
  }
  // First phase: single-pattern processing
  // <pre> is 1 or more portions
  // <rest> is 1 or more portions
  // <p> is any portion other than ., .., '', or **
  // <e> is . or ''
  //
  // **/.. is *brutal* for filesystem walking performance, because
  // it effectively resets the recursive walk each time it occurs,
  // and ** cannot be reduced out by a .. pattern part like a regexp
  // or most strings (other than .., ., and '') can be.
  //
  // <pre>/**/../<p>/<p>/<rest> -> {<pre>/../<p>/<p>/<rest>,<pre>/**/<p>/<p>/<rest>}
  // <pre>/<e>/<rest> -> <pre>/<rest>
  // <pre>/<p>/../<rest> -> <pre>/<rest>
  // **/**/<rest> -> **/<rest>
  //
  // **/*/<rest> -> */**/<rest> <== not valid because ** doesn't follow
  // this WOULD be allowed if ** did follow symlinks, or * didn't
  firstPhasePreProcess(globParts) {
    const { braceExpandMax = DEFAULT_BRACE_EXPAND_MAX } = this.options;
    let splitCells = 0;
    const maxSplitCells = 1e6;
    let didSomething = false;
    do {
      didSomething = false;
      for (let parts2 of globParts) {
        let gs = -1;
        while (-1 !== (gs = parts2.indexOf("**", gs + 1))) {
          let gss = gs;
          while (parts2[gss + 1] === "**") {
            gss++;
          }
          if (gss > gs) {
            parts2.splice(gs + 1, gss - gs);
          }
          let next = parts2[gs + 1];
          const p = parts2[gs + 2];
          const p2 = parts2[gs + 3];
          if (next !== "..")
            continue;
          if (!p || p === "." || p === ".." || !p2 || p2 === "." || p2 === "..") {
            continue;
          }
          const addedCells = parts2.length - 1;
          if (globParts.length >= braceExpandMax || splitCells + addedCells > maxSplitCells) {
            throw new RangeError(`optimizationLevel 2: too many patterns from '**/..'`);
          }
          didSomething = true;
          parts2.splice(gs, 1);
          const other = parts2.slice(0);
          other[gs] = "**";
          splitCells += addedCells;
          globParts.push(other);
          gs--;
        }
        if (!this.preserveMultipleSlashes) {
          for (let i2 = 1; i2 < parts2.length - 1; i2++) {
            const p = parts2[i2];
            if (i2 === 1 && p === "" && parts2[0] === "")
              continue;
            if (p === "." || p === "") {
              didSomething = true;
              parts2.splice(i2, 1);
              i2--;
            }
          }
          if (parts2[0] === "." && parts2.length === 2 && (parts2[1] === "." || parts2[1] === "")) {
            didSomething = true;
            parts2.pop();
          }
        }
        const root = this.#rootIndex(parts2) + 1;
        let dd = root;
        while (-1 !== (dd = parts2.indexOf("..", dd + 1))) {
          const p = parts2[dd - 1];
          if (p && p !== "." && p !== ".." && p !== "**") {
            didSomething = true;
            const needDot = dd === 1 && parts2[dd + 1] === "**";
            const splin = needDot ? ["."] : [];
            parts2.splice(dd - 1, 2, ...splin);
            if (parts2.length === 0)
              parts2.push("");
            dd = Math.max(dd - 2, root);
          }
        }
      }
    } while (didSomething);
    return globParts;
  }
  // second phase: multi-pattern dedupes
  // {<pre>/<rest>,<pre>/<rest>} -> <pre>/<rest>
  // {<pre>/*/<rest>,<pre>/<p>/<rest>} -> <pre>/*/<rest>
  secondPhasePreProcess(globParts) {
    const keys = /* @__PURE__ */ new Set();
    const rows = globParts.filter((parts2) => {
      const key = parts2.join("/");
      if (keys.has(key))
        return false;
      keys.add(key);
      return true;
    });
    const stars = /* @__PURE__ */ new Map();
    for (const parts2 of rows) {
      const s = [];
      for (let i2 = 0; i2 < parts2.length; i2++) {
        if (parts2[i2] === "*")
          s.push(i2);
      }
      if (s.length)
        stars.set(s.join(","), s);
    }
    if (!stars.size || rows.length * stars.size > 1e5)
      return rows;
    const { dot } = this.options;
    return rows.filter((parts2) => {
      for (const s of stars.values()) {
        if (s[s.length - 1] >= parts2.length)
          continue;
        const c = [...parts2];
        let ok = true;
        let changed = false;
        for (const i2 of s) {
          const p = parts2[i2];
          if (p === "*")
            continue;
          if (!p || p === "**" || !dot && p.startsWith(".")) {
            ok = false;
            break;
          }
          c[i2] = "*";
          changed = true;
        }
        if (ok && changed && keys.has(c.join("/")))
          return false;
      }
      return true;
    });
  }
  parseNegate() {
    if (this.nonegate)
      return;
    const pattern = this.pattern;
    let negate = false;
    let negateOffset = 0;
    for (let i2 = 0; i2 < pattern.length && pattern.charAt(i2) === "!"; i2++) {
      negate = !negate;
      negateOffset++;
    }
    if (negateOffset)
      this.pattern = pattern.slice(negateOffset);
    this.negate = negate;
  }
  // Match the parts of a path against one row of the set. `resolved`
  // is the parts after level 2 resolves `.` and `..` in them, or the
  // same parts below level 2. Set partial to true to test if, for
  // example, "/a/b" matches the start of "/*/b/*/d". Partial means, if
  // you run out of file before you run out of pattern, then that's
  // fine, as long as all the parts match.
  #matchRow(file, resolved, pattern, partial) {
    let fileStartIndex = 0;
    let patternStartIndex = 0;
    const fh = this.isWindows ? uncHost(resolved) : -1;
    const ph = fh === -1 ? -1 : uncHost(pattern);
    if (ph !== -1) {
      const host = pattern[ph];
      const share = pattern[ph + 1];
      if (typeof host !== "string" || typeof share !== "string") {
        fileStartIndex = fh;
        patternStartIndex = ph;
      } else if (resolved[fh].toLowerCase() === host.toLowerCase() && resolved[fh + 1].toLowerCase() === share.toLowerCase()) {
        fileStartIndex = fh + 2;
        patternStartIndex = ph + 2;
      }
    } else if (this.isWindows) {
      const fileDrive = typeof file[0] === "string" && /^[a-z]:$/i.test(file[0]);
      const fileUNC = !fileDrive && file[0] === "" && file[1] === "" && file[2] === "?" && /^[a-z]:$/i.test(file[3]);
      const patternDrive = typeof pattern[0] === "string" && /^[a-z]:$/i.test(pattern[0]);
      const patternUNC = !patternDrive && pattern[0] === "" && pattern[1] === "" && pattern[2] === "?" && typeof pattern[3] === "string" && /^[a-z]:$/i.test(pattern[3]);
      const fdi = fileUNC ? 3 : fileDrive ? 0 : void 0;
      const pdi = patternUNC ? 3 : patternDrive ? 0 : void 0;
      if (typeof fdi === "number" && typeof pdi === "number") {
        const [fd, pd] = [
          file[fdi],
          pattern[pdi]
        ];
        if (fd.toLowerCase() === pd.toLowerCase()) {
          patternStartIndex = pdi + 1;
          fileStartIndex = fdi + 1;
        }
      }
    }
    file = resolved;
    if (pattern.includes(GLOBSTAR)) {
      return this.#matchGlobstar(file, pattern, partial, fileStartIndex, patternStartIndex);
    }
    return this.#matchOne(file, pattern, partial, fileStartIndex, patternStartIndex);
  }
  #matchGlobstar(file, pattern, partial, fileIndex, patternIndex) {
    const { head: head2, body: body2, tail, segments: segments2 } = this.#getGlobstarParts(pattern, partial, patternIndex);
    if (head2.length) {
      const headEnd = fileIndex + head2.length;
      if (!this.#matchOne(file, head2, partial, fileIndex, 0, headEnd)) {
        return false;
      }
      fileIndex += head2.length;
      patternIndex += head2.length;
    }
    let fileTailMatch = 0;
    if (tail.length) {
      if (tail.length + fileIndex > file.length)
        return false;
      let tailStart = file.length - tail.length;
      if (this.#matchOne(file, tail, partial, tailStart, 0)) {
        fileTailMatch = tail.length;
      } else {
        if (file[file.length - 1] !== "" || fileIndex + tail.length === file.length) {
          return false;
        }
        tailStart--;
        if (!this.#matchOne(file, tail, partial, tailStart, 0)) {
          return false;
        }
        fileTailMatch = tail.length + 1;
      }
    }
    if (!body2.length) {
      let sawSome = !!fileTailMatch;
      for (let i2 = fileIndex; i2 < file.length - fileTailMatch; i2++) {
        const f = String(file[i2]);
        sawSome = true;
        if (f === "." || f === ".." || !this.options.dot && f.startsWith(".")) {
          return false;
        }
      }
      return partial || sawSome;
    }
    return !!this.#matchGlobStarBodySections(file, segments2, file.length - fileTailMatch, fileIndex, 0, partial, 0, !!fileTailMatch, /* @__PURE__ */ new Set());
  }
  // Split the pattern into head, tail, and middle of ** delimited
  // parts. The tail has to be at the end, and the others just have to
  // be found in order from the head. These only depend on the pattern
  // row, so they are kept for the next path.
  #getGlobstarParts(pattern, partial, patternIndex) {
    let byStart = this.#globstarParts.get(pattern);
    if (!byStart) {
      byStart = [];
      this.#globstarParts.set(pattern, byStart);
    }
    const key = patternIndex * 2 + (partial ? 1 : 0);
    const found = byStart[key];
    if (found)
      return found;
    const firstgs = pattern.indexOf(GLOBSTAR, patternIndex);
    const lastgs = pattern.lastIndexOf(GLOBSTAR);
    const head2 = pattern.slice(patternIndex, firstgs);
    const body2 = pattern.slice(firstgs + 1, partial ? void 0 : lastgs);
    const tail = partial ? [] : pattern.slice(lastgs + 1);
    const segments2 = [[[], 0]];
    let current = segments2[0];
    let nonGsParts = 0;
    const nonGsPartsSums = [0];
    for (const b of body2) {
      if (b === GLOBSTAR) {
        nonGsPartsSums.push(nonGsParts);
        current = [[], 0];
        segments2.push(current);
      } else {
        current[0].push(b);
        nonGsParts++;
      }
    }
    segments2.forEach((b, i2) => {
      b[1] = nonGsParts - nonGsPartsSums[i2];
    });
    const parts2 = { head: head2, body: body2, tail, segments: segments2 };
    byStart[key] = parts2;
    return parts2;
  }
  // return false for "nope, not matching"
  // return null for "not matching, cannot keep trying"
  #matchGlobStarBodySections(file, bodySegments, fileLength, fileIndex, bodyIndex, partial, globStarDepth, sawTail, tried) {
    const bs = bodySegments[bodyIndex];
    if (!bs) {
      if (partial) {
        return fileIndex >= fileLength || fileIndex === fileLength - 1 && file[fileIndex] === "";
      }
      for (let i2 = fileIndex; i2 < fileLength; i2++) {
        sawTail = true;
        const f = file[i2];
        if (f === "." || f === ".." || !this.options.dot && f.startsWith(".")) {
          return false;
        }
      }
      return sawTail;
    }
    const [body2, need] = bs;
    const after = partial ? fileLength : fileLength - need;
    while (fileIndex <= after) {
      const key = bodyIndex * (file.length + 1) + fileIndex;
      if (tried.has(key))
        return false;
      tried.add(key);
      const m = this.#matchOne(file, body2, partial, fileIndex, 0, fileIndex + body2.length);
      if (m && globStarDepth < this.maxGlobstarRecursion) {
        const sub = this.#matchGlobStarBodySections(file, bodySegments, fileLength, fileIndex + body2.length, bodyIndex + 1, partial, globStarDepth + 1, sawTail, tried);
        if (sub !== false) {
          return sub;
        }
      }
      if (fileIndex === after)
        break;
      const f = file[fileIndex];
      if (f === "." || f === ".." || !this.options.dot && f.startsWith(".")) {
        return false;
      }
      fileIndex++;
    }
    return partial || null;
  }
  #matchOne(file, pattern, partial, fileIndex, patternIndex, fileEnd = file.length) {
    let fi;
    let pi;
    let pl;
    let fl;
    for (fi = fileIndex, pi = patternIndex, fl = Math.min(fileEnd, file.length), pl = pattern.length; fi < fl && pi < pl; fi++, pi++) {
      let p = pattern[pi];
      let f = file[fi];
      if (p === false || p === GLOBSTAR) {
        return false;
      }
      if (!portionMatch(p, f))
        return false;
    }
    if (fi === fl && pi === pl) {
      return true;
    } else if (fi === fl) {
      return partial;
    } else if (pi === pl) {
      return fi === fl - 1 && file[fi] === "";
    } else {
      throw new Error("wtf?");
    }
  }
  braceExpand() {
    return braceExpand(this.pattern, this.options);
  }
  // Expand braces, except numeric ranges such as {0..999} with at
  // least RANGE_MIN values. Each of those stays in its pattern as
  // `<mark>0..999<mark>`, for the Matcher to test. If a range might
  // be inside a [...] class, expand all of them instead.
  #expandBraces() {
    const { pattern } = this;
    if (this.options.nobrace)
      return this.braceExpand();
    let code = 57344;
    while (pattern.includes(String.fromCharCode(code))) {
      if (++code > 63743)
        return this.braceExpand();
    }
    const mark = String.fromCharCode(code);
    let found = false;
    const marked = pattern.replace(rangeRe, (m, lo, hi) => {
      const a = Number(lo);
      const b = Number(hi);
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || Math.abs(a - b) + 1 < RANGE_MIN) {
        return m;
      }
      found = true;
      return `${mark}${lo}..${hi}${mark}`;
    });
    if (!found)
      return this.braceExpand();
    const set = braceExpand(marked, this.options);
    for (const p of set) {
      for (const portion of p.split("/")) {
        const c = portion.indexOf("[");
        if (c !== -1 && c < portion.lastIndexOf(mark)) {
          return this.braceExpand();
        }
        if (!this.options.noext && inRepeatOrNegExt(portion, mark)) {
          return this.braceExpand();
        }
      }
    }
    this.#rangeMark = mark;
    return set;
  }
  parse(pattern) {
    assertValidPattern(pattern);
    const options = this.options;
    if (pattern === "**")
      return GLOBSTAR;
    if (pattern === "")
      return "";
    const { nocase, nocaseMagicOnly, noext = false, dot, normalize: normalize2 } = options;
    const rangeMark = this.#rangeMark;
    const lit2 = rangeMark && pattern.includes(rangeMark) ? void 0 : literal(pattern, noext);
    if (lit2 !== void 0 && !(nocase && !nocaseMagicOnly && pattern.toUpperCase() !== pattern.toLowerCase())) {
      return this.#norm(lit2);
    }
    if (this.#pending)
      return PENDING;
    let m = this.#matchers.get(pattern);
    if (!m) {
      if (!noext)
        assertValidExtglobs(pattern);
      m = new Matcher(pattern, {
        nocase,
        noext,
        dot,
        normalize: normalize2,
        ...rangeMark && { rangeMark }
      });
      this.#matchers.set(pattern, m);
    }
    return m;
  }
  #slashSplit(p) {
    if (this.preserveMultipleSlashes) {
      return p.split("/");
    } else if (this.isWindows && /^\/\/[^/]+/.test(p)) {
      return ["", ...p.split(/\/+/)];
    } else {
      return p.split(/\/+/);
    }
  }
  match(f, partial = this.partial) {
    if (this.comment) {
      return false;
    }
    if (this.empty) {
      return f === "";
    }
    if (f === "/" && partial) {
      return true;
    }
    const options = this.options;
    let split = this.#cachedSplit(f);
    if (!split) {
      if (!partial && !this.#form && (this.#endCheck || this.#literalCheck) && lastChecked !== f) {
        lastChecked = f;
        const can = this.#canMatch(f);
        if (can === "no")
          return options.flipNegate ? false : this.negate;
        if (can === "yes")
          return options.flipNegate ? true : !this.negate;
      }
      split = this.#split(f);
    }
    const ff = split.parts;
    const resolved = this.#level2 ? split.resolved ??= this.#levelTwoFileOptimize(ff) : ff;
    const set = this.set;
    let filename = ff[ff.length - 1];
    if (!filename) {
      for (let i2 = ff.length - 2; !filename && i2 >= 0; i2--) {
        filename = ff[i2];
      }
    }
    for (let r = 0; r < set.length; r++) {
      const pattern = set[r];
      const shape = partial ? void 0 : this.#shapes[r];
      const hit = shape === "base" ? portionMatch(pattern[0], filename) : shape ? this.#matchShape(resolved, pattern, shape) : options.matchBase && pattern.length === 1 ? this.#matchRow([filename], [filename], pattern, partial) : this.#matchRow(ff, resolved, pattern, partial);
      if (hit) {
        if (options.flipNegate) {
          return true;
        }
        return !this.negate;
      }
    }
    if (options.flipNegate) {
      return false;
    }
    return this.negate;
  }
  static defaults(def) {
    return minimatch.defaults(def).Minimatch;
  }
};
minimatch.Minimatch = Minimatch;
minimatch.escape = escape;
minimatch.unescape = unescape;

// ../pi/permissions/grants/scope.ts
var WIDE_TOPLEVEL = ["/", "/var", "/usr", "/etc", "/home", "/Users", "/opt"];
var segments = (path2) => path2.split("/").filter((s) => s !== "");
var hasGlobSyntax = (text) => /[*?[{]/.test(text);
function isAtOrBelow(path2, root) {
  return path2 === root || path2.startsWith(root === "/" ? "/" : `${root}/`);
}
function realpath(path2) {
  try {
    return realpathSync3(path2);
  } catch {
    return void 0;
  }
}
function resolvePath(path2) {
  if (segments(path2).includes("..")) return void 0;
  const tail = [];
  for (let dir = posix4.normalize(path2); ; dir = posix4.dirname(dir)) {
    const real = realpath(dir);
    if (real) return posix4.join(real, ...tail);
    try {
      if (lstatSync3(dir, { throwIfNoEntry: false })) return void 0;
    } catch {
      return void 0;
    }
    tail.unshift(posix4.basename(dir));
  }
}
function patternMatches(pattern, path2, dot = false) {
  if (!hasGlobSyntax(pattern)) return isAtOrBelow(path2, pattern);
  return dot ? minimatch(path2, pattern, { dot: true }) : posix4.matchesGlob(path2, pattern);
}
function compileScope(pattern, display) {
  const key = posix4.normalize(pattern).replace(/(.)\/+$/, "$1");
  const literal2 = [];
  for (const seg of segments(key)) {
    if (hasGlobSyntax(seg)) break;
    literal2.push(seg);
  }
  const root = `/${literal2.join("/")}`;
  const below = key.slice(root === "/" ? 0 : root.length);
  const forms = [{ root, pattern: key }];
  const realRoot = resolvePath(root);
  if (realRoot && realRoot !== root) forms.push({ root: realRoot, pattern: posix4.join(realRoot, below) });
  return { key, display, root, forms, dotSegments: segments(below).filter((s) => s.startsWith(".")) };
}
function scopeMatches(scope, path2) {
  return scope.forms.some((form) => patternMatches(form.pattern, path2, true));
}
function scopeBelow(scope, dir) {
  return scope.forms.some((form) => isAtOrBelow(form.root, dir));
}
function scopeContains(scope, path2) {
  return scope.forms.some(
    (form) => patternMatches(form.pattern, path2) && segments(path2.slice(form.root.length)).filter((seg) => seg.startsWith(".")).every((seg) => scope.dotSegments.some((named) => posix4.matchesGlob(seg, named)))
  );
}
function tmpRoots() {
  const roots = ["/tmp", tmpdir()].flatMap((p) => [posix4.normalize(p).replace(/(.)\/+$/, "$1"), realpath(p)]);
  return [...new Set(roots.filter((r) => r !== void 0))];
}
function isBelowAny(path2, roots) {
  return roots.some((root) => path2 !== root && isAtOrBelow(path2, root));
}
function wideScopeReason(scope, roots) {
  if (roots.includes(scope.root)) return void 0;
  const isRoot = (dir) => dir === scope.root || realpath(dir) === scope.root;
  if (isRoot(homedir4())) return "covers $HOME";
  return WIDE_TOPLEVEL.some(isRoot) ? `covers a top-level directory: ${scope.root}` : void 0;
}
function resolveScopeInput(input, cwd) {
  if (input === "root") {
    const root = gitRoot(cwd);
    return root ? { pattern: root } : { error: "no git root" };
  }
  const unset = [];
  const expanded = input.replace(/^~(?=\/|$)/, homedir4()).replace(/\$\{(\w+)\}|\$(\w+)/g, (text, braced, bare) => {
    const value = process.env[braced ?? bare];
    if (value === void 0) unset.push(text);
    return value ?? text;
  });
  return unset.length > 0 ? { error: `${unset.join(", ")} not set` } : { pattern: posix4.resolve(cwd, expanded) };
}
function changeTarget(isDelete, path2, real) {
  if (!isDelete) return real;
  const dir = resolvePath(posix4.dirname(path2));
  return dir === void 0 ? void 0 : posix4.join(dir, posix4.basename(path2));
}

// ../pi/permissions/util/git.ts
import { execFile as execFile4 } from "node:child_process";
import { isAbsolute as isAbsolute2, join as join4 } from "node:path";
import { promisify as promisify3 } from "node:util";
var execFileAsync2 = promisify3(execFile4);
function git(args2, options = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name2]) => !name2.startsWith("GIT_")));
  return execFileAsync2("git", args2, { ...options, env });
}
var caches = /* @__PURE__ */ new Map();
async function trackedPaths(gitRoot2) {
  try {
    let cache3 = caches.get(gitRoot2);
    const indexPath = cache3?.indexPath ?? (await git(["-C", gitRoot2, "rev-parse", "--git-path", "index"])).stdout.trim();
    const absoluteIndex = isAbsolute2(indexPath) ? indexPath : join4(gitRoot2, indexPath);
    const indexKey = fileVersion(absoluteIndex);
    if (cache3?.indexKey === indexKey) return cache3.tracked;
    const { stdout } = await git(["-C", gitRoot2, "ls-files", "-z", "--full-name"], { maxBuffer: 1 << 28 });
    const tracked = new Set(stdout.split("\0").filter(Boolean).map((entry) => join4(gitRoot2, entry)));
    cache3 = { indexPath: absoluteIndex, indexKey, tracked };
    caches.set(gitRoot2, cache3);
    return tracked;
  } catch {
    return void 0;
  }
}
async function isTracked(gitRoot2, path2) {
  return (await trackedPaths(gitRoot2))?.has(path2);
}
async function diffHunks(gitRoot2, path2) {
  let stdout;
  try {
    ({ stdout } = await git(["-C", gitRoot2, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U0", "--", path2], { maxBuffer: 1 << 28 }));
  } catch {
    return void 0;
  }
  const hunks = [];
  for (const [, start3, count] of stdout.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    const startLine = Number(start3);
    const n = count === void 0 ? 1 : Number(count);
    hunks.push({ startLine, endLine: n === 0 ? startLine : startLine + n - 1, count: n });
  }
  return stdout !== "" && hunks.length === 0 ? void 0 : hunks;
}

// ../pi/permissions/facts.ts
var TARGET_SCOPES = ["granted", "tmp", "project", "home", "store"];
function changeKind(mode, replacements) {
  if (mode === "delete") return "delete";
  return replacements ? "edit" : "write";
}
async function fileState(target, tmp, records, edits) {
  const st = lstatSync4(target, { throwIfNoEntry: false });
  const exists = st !== void 0;
  const root = gitRoot(posix5.dirname(target));
  const tracked = root ? await isTracked(root, target) : false;
  const hunks = root && tracked && exists ? await diffHunks(root, target) : [];
  let text = "";
  if (edits && exists && !st.isDirectory()) text = editableText(readFileSync3(target, "utf8"));
  const parts2 = editParts(text, edits ?? []);
  const overwrites = parts2.some((part) => overwrittenHunks(part, hunks ?? []).some((h) => h.count > 0));
  return {
    state: {
      exists,
      isDirectory: st?.isDirectory() ?? false,
      tracked: tracked === true,
      gitUnknown: exists && (tracked === void 0 || hunks === void 0),
      hunks: hunks ?? [],
      tmp,
      // Attribution runs git blame: only when an overwritten hunk has lines on disk. A failure owns nothing.
      owned: root && overwrites ? await ownedLines(records, root, target, text).catch(() => /* @__PURE__ */ new Set()) : /* @__PURE__ */ new Set()
    },
    parts: parts2
  };
}
function allBelow(forms, dir) {
  const roots = [posix5.normalize(dir), resolvePath(dir)].filter((r) => r !== void 0);
  return forms.every((f) => roots.some((r) => isAtOrBelow(f, r)));
}
var FACT_COST = {
  written_earlier: 0,
  exists: 1,
  directory: 1,
  ignored: 2,
  tracked: 3,
  dirty: 3,
  recoverable: 3
};
function targetFacts(target, written, env) {
  const raw = "path" in target ? target.path : target.dir;
  const literal2 = posix5.normalize(raw);
  const written_earlier = written.has(literal2);
  const real = resolvePath(raw);
  const acted = real === void 0 ? void 0 : changeTarget(target.mode === "delete", literal2, real);
  if (real === void 0 || acted === void 0) {
    return { scopes: () => /* @__PURE__ */ new Set(), fact: async (name2) => name2 === "written_earlier" ? written_earlier : void 0 };
  }
  const forms = [literal2, real, acted];
  const tmp = forms.every((p) => isBelowAny(p, env.tmpRoots));
  let scopes;
  const scopesOf = () => {
    if (scopes) return scopes;
    scopes = /* @__PURE__ */ new Set();
    if (forms.every((p) => env.scopes.some((s) => scopeContains(s, p)))) scopes.add("granted");
    if (tmp) scopes.add("tmp");
    const project = gitRoot(env.cwd);
    if (project !== void 0 && allBelow(forms, project)) scopes.add("project");
    if (allBelow(forms, homedir5())) scopes.add("home");
    return scopes;
  };
  let disk;
  const diskOf = () => {
    if (disk) return disk;
    const st = lstatSync4(acted, { throwIfNoEntry: false });
    disk = { exists: st !== void 0, directory: st?.isDirectory() ?? false };
    return disk;
  };
  let ignored;
  const ignoredOf = () => {
    if (ignored) return ignored;
    const root = gitRoot(posix5.dirname(acted));
    ignored = root ? isIgnored(root, acted) : Promise.resolve(false);
    return ignored;
  };
  let git2;
  const gitOf = () => {
    git2 ??= (async () => {
      if ("dir" in target) return {};
      let checked;
      try {
        checked = await fileState(acted, tmp, env.records, target.replacements);
      } catch {
        return {};
      }
      const { state, parts: parts2 } = checked;
      if (state.gitUnknown) return {};
      return {
        tracked: state.tracked,
        dirty: state.tracked && state.hunks.length > 0,
        ...target.mode === void 0 ? {} : { recoverable: unrecoverableReason(changeKind(target.mode, target.replacements), state, parts2) === void 0 }
      };
    })();
    return git2;
  };
  return {
    scopes: scopesOf,
    fact: async (name2) => {
      switch (name2) {
        case "written_earlier":
          return written_earlier;
        case "exists":
        case "directory":
          return diskOf()[name2];
        case "ignored":
          return ignoredOf();
        default:
          return (await gitOf())[name2];
      }
    }
  };
}

// ../pi/permissions/policy.ts
var EFFECTS = [...EFFECT_KINDS, ...WRITE_MODES.map((m) => `write/${m}`), ...NET_MODES.map((m) => `net/${m}`)];
var FactsTarget = build_default.Object(
  {
    facts: build_default.Optional(
      build_default.Object(
        {
          exists: build_default.Optional(build_default.Boolean()),
          directory: build_default.Optional(build_default.Boolean()),
          tracked: build_default.Optional(build_default.Boolean({ description: "Tracked by git." })),
          dirty: build_default.Optional(build_default.Boolean({ description: "Tracked, with unstaged changes." })),
          recoverable: build_default.Optional(build_default.Boolean({ description: "Git can undo the write." })),
          ignored: build_default.Optional(build_default.Boolean({ description: "Ignored by git." })),
          written_earlier: build_default.Optional(build_default.Boolean({ description: "An earlier write of the same call wrote it." }))
        },
        { additionalProperties: false, description: "Each listed fact has the value. A fact that git cannot tell matches neither value." }
      )
    ),
    scope: build_default.Optional(
      build_default.Array(build_default.Enum([...TARGET_SCOPES]), {
        minItems: 1,
        description: "Every listed scope holds the target. `granted`: a /grant scope; `tmp`: below a temp root; `project`: the git root of the session's directory; `home`: the home directory; `store`: a store file of a bundled tool (the plan stores)."
      })
    ),
    paths: build_default.Optional(
      build_default.Array(build_default.String(), {
        minItems: 1,
        description: "Paths or globs, read as `/grant` reads them (`root`, `~`, `$VAR`; a relative one resolves against the session's directory). `/**/*token*` matches anywhere. One holds the target as written or resolved. In an ask or deny, a glob's `*` and `**` match names that start with `.`; in an allow, as in a grant, a name that starts with `.` below the path's literal part must be named by the pattern."
      })
    )
  },
  { additionalProperties: false, minProperties: 1 }
);
var HostsTarget = build_default.Object(
  { hosts: build_default.Array(build_default.String({ minLength: 1 }), { minItems: 1, description: "Host names; a name also matches its subdomains." }) },
  { additionalProperties: false }
);
var PolicyRule = build_default.Object(
  {
    effect: build_default.Enum(EFFECTS, { description: "A kind, which covers all its modes, or `kind/mode`." }),
    target: build_default.Optional(build_default.Union([FactsTarget, HostsTarget])),
    verdict: build_default.Enum(["allow", "ask", "deny"])
  },
  { additionalProperties: false }
);
var PolicyRules = build_default.Array(PolicyRule, { description: "The first rule that matches an effect decides it." });
var DEFAULT_POLICY = [
  { effect: "read", verdict: "allow" },
  { effect: "net/get", verdict: "allow" },
  { effect: "write/format", verdict: "allow" },
  { effect: "net/send", verdict: "ask" },
  { effect: "run", verdict: "ask" },
  { effect: "sys", verdict: "ask" },
  { effect: "write", target: { scope: ["store"] }, verdict: "allow" },
  { effect: "write/delete", target: { scope: ["granted", "tmp"], facts: { tracked: false, directory: false, written_earlier: true } }, verdict: "allow" },
  { effect: "write", target: { scope: ["granted"], facts: { recoverable: true } }, verdict: "allow" }
];
function compilePolicy(rules, cwd) {
  return rules.map((rule) => {
    const inputs = rule.target && "paths" in rule.target ? rule.target.paths : void 0;
    if (!inputs) return { rule };
    const paths = inputs.flatMap((input) => {
      const resolved = resolveScopeInput(input, cwd);
      return "pattern" in resolved ? [compileScope(resolved.pattern, input)] : [];
    });
    return { rule, paths };
  });
}
function effectMatches(spec, effect) {
  const [kind, mode] = spec.split("/");
  return kind === effect.kind && (mode === void 0 || mode === effect.mode);
}
var hostMatches = (hosts, host) => hosts.some((h) => host === h || host.endsWith(`.${h}`));
function pathMatches(paths, target, allows, dir) {
  const forms = [posix6.normalize(target), resolvePath(target)].filter((p) => p !== void 0);
  if (allows) return paths.some((scope) => forms.some((form) => scopeContains(scope, form)));
  return paths.some((scope) => forms.some((form) => scopeMatches(scope, form) || dir && scopeBelow(scope, form)));
}
async function policyVerdict(effect, facts, policy) {
  const target = effect.path ?? effect.dir;
  for (const { rule, paths } of policy) {
    if (!effectMatches(rule.effect, effect)) continue;
    const t = rule.target;
    if (t === void 0) return rule;
    if ("hosts" in t) {
      if (effect.host !== void 0 && hostMatches(t.hosts, effect.host)) return rule;
      continue;
    }
    const needs = t.facts !== void 0 || (t.scope ?? []).some((s) => s !== "store");
    if (target === void 0 && (paths || needs)) continue;
    if (paths && target !== void 0 && !pathMatches(paths, target, rule.verdict === "allow", effect.path === void 0)) continue;
    if (needs && facts === void 0) continue;
    if (!await factsHold(t.facts, facts, (cost) => cost === 0)) continue;
    const scopes = new Set(t.scope?.some((s) => s !== "store") ? facts?.scopes() : []);
    if (effect.store) scopes.add("store");
    if (!(t.scope ?? []).every((s) => scopes.has(s))) continue;
    if (await factsHold(t.facts, facts, (cost) => cost > 0)) return rule;
  }
  return void 0;
}
function mayDeny(effect, policy) {
  return policy.some(({ rule }) => rule.verdict === "deny" && effectMatches(rule.effect, effect));
}
async function factsHold(wanted, facts, costs) {
  const entries = Object.entries(wanted ?? {}).filter(([name2]) => costs(FACT_COST[name2]));
  for (const [name2, value] of entries.sort(([a], [b]) => FACT_COST[a] - FACT_COST[b])) {
    if (await facts?.fact(name2) !== value) return false;
  }
  return true;
}

// ../pi/permissions/config.ts
var Options = build_default.Object(
  {
    defaultGrant: build_default.Optional(
      build_default.Array(build_default.String(), {
        description: "Paths or globs granted at session start, as with `/grant`. `root` is the git root of the session's directory; `~`, `$VAR` and `${VAR}` expand, and a relative entry resolves against the session's directory. An entry that does not resolve is skipped."
      })
    ),
    classifier: build_default.Optional(
      build_default.Boolean({ description: "Apply a classifier's verdict to a call that no rule decides and no policy rule asks about. The classifier is Claude Code's auto mode, through pi-claude-bridge." })
    )
  },
  { additionalProperties: false }
);
var ConfigFile = build_default.Object({ policy: build_default.Optional(PolicyRules), options: build_default.Optional(Options) }, { additionalProperties: false });
var MOVED = {
  rules: "command data are in agentic/commands.json, as `calls` and `effects`; verdicts are `policy` rules",
  commands: "command data are in agentic/commands.json",
  "options/tier": "`policy` rules decide what each effect may do",
  "options/tmpCleanup": "a `policy` rule for `write/delete` decides scratch deletes",
  "options/approvedKinds": "tool calls meet the `policy` rules by their effects"
};
var DEFAULT_OPTIONS = {
  defaultGrant: ["/tmp", "$TMPDIR", ".", "root"],
  classifier: true
};
function configPath(agentDir) {
  return join5(agentDir, "agentic", "permissions.json");
}
function readJson(path2) {
  let text;
  try {
    text = readFileSync4(path2, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return void 0;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path2}: ${error.message}`);
  }
}
function movedKeys(file, path2) {
  const record = (v) => v !== null && typeof v === "object" ? v : {};
  const options = record(record(file).options);
  return Object.entries(MOVED).flatMap(([key, note]) => {
    const [head2, name2] = key.split("/");
    const present = name2 === void 0 ? head2 in record(file) : name2 in options;
    return present ? [`${path2}/${key}: ${note}`] : [];
  });
}
var cache2;
function loadConfig(path2) {
  const key = `${path2}:${fileVersion(path2)}`;
  if (cache2?.key === key) return cache2.config;
  const file = readJson(path2) ?? {};
  const moved = movedKeys(file, path2);
  if (moved.length > 0) throw new Error(`Invalid permission config:
${moved.join("\n")}`);
  if (!value_default.Check(ConfigFile, file)) {
    const errors = value_default.Errors(ConfigFile, file).slice(0, 10).map((e) => `${path2}${e.instancePath}: ${e.message}`);
    throw new Error(`Invalid permission config:
${errors.join("\n")}`);
  }
  const options = file.options ?? {};
  const config = { policy: [...file.policy ?? [], ...DEFAULT_POLICY], options: { ...DEFAULT_OPTIONS, ...options } };
  cache2 = { key, config };
  return config;
}

// ../pi/permissions/automode.ts
var MAX_CONSECUTIVE = 3;
var MAX_TOTAL = 20;
function denial_steer(citedRule) {
  const why = citedRule ? `dangerous (${citedRule})` : "dangerous";
  return `This action was denied by the server-side Claude Code auto mode classifier, which judged it ${why}. Options: (1) Work on other tasks that don't depend on this action. (2) Try another way that doesn't do what was dangerous, but do not get the denied action itself done with a different tool, in smaller steps or with a script. (3) You can still ask the user to approve it, and still stop work that they asked you to stop. If you believe this capability is essential to complete the user's request, first try a safer method. Get as much of the rest of the task done as you can, then STOP and explain to the user what you were trying to do and why you need this permission.`;
}
function autoModeVerdict(safeguard, counts) {
  if (safeguard?.outcome === "not_flagged") {
    return { allow: true, cause: cause("classifier-allow"), counts: { ...counts, consecutive: 0 } };
  }
  if (safeguard?.outcome !== "flagged") return { allow: void 0, counts };
  const atConsecutive = counts.consecutive >= MAX_CONSECUTIVE;
  const atTotal = counts.total >= MAX_TOTAL;
  if (atConsecutive || atTotal) {
    const reset = { consecutive: atConsecutive ? 0 : counts.consecutive + 1, total: atTotal ? 0 : counts.total + 1 };
    return { allow: void 0, cause: cause("classifier-reject", { detail: "the auto mode classifier flagged it, and the flag limit is reached" }), counts: reset };
  }
  const after = { consecutive: counts.consecutive + 1, total: counts.total + 1 };
  return { allow: false, cause: cause("classifier-reject", { detail: denial_steer(safeguard.citedRule) }), counts: after };
}

// ../pi/permissions/grants/check.ts
import { posix as posix7 } from "node:path";
function guardRefusal(targets) {
  const snapshots = [];
  for (const t of targets) {
    const refuse = (detail) => ({ refusal: cause("guard", { subject: t.path, detail }) });
    if (!t.path.startsWith("/")) return refuse("a relative path");
    const path2 = posix7.normalize(t.path);
    const real = resolvePath(t.path);
    const target = real === void 0 ? void 0 : changeTarget(t.delete, path2, real);
    if (real === void 0 || target === void 0) return refuse("the path does not resolve");
    snapshots.push({ delete: t.delete, path: path2, real, target, version: fileVersion(target, { follow: false }) });
  }
  return { snapshots };
}
function changedSnapshot(snapshots) {
  for (const s of snapshots) {
    const real = resolvePath(s.path);
    const target = real === void 0 ? void 0 : changeTarget(s.delete, s.path, real);
    if (real !== s.real || target !== s.target || fileVersion(s.target, { follow: false }) !== s.version) {
      return cause("guard", { subject: s.path, detail: "the file changed during the check" });
    }
  }
  return void 0;
}

// ../pi/permissions/steer.ts
import { posix as posix8 } from "node:path";
var INPLACE_KEY = "inplace";
var PYTHON_KEY = "python";
function isExempt(path2, env) {
  if (!path2.startsWith("/") || posix8.normalize(path2).startsWith("/dev/")) return true;
  const real = env.fs.realpath(path2);
  return real === void 0 || !env.fs.isFile(real) || isBelowAny(real, env.tmpRoots);
}
var isJudged = (effect) => effect.via === "redirect" || effect.via === "python" || effect.inPlace === true || effect.fromInput === true;
function steerKey(effect, env) {
  if (effect.kind !== "write" || effect.mode !== "truncate" && effect.mode !== "modify" || effect.possible || !isJudged(effect)) return void 0;
  if (effect.path !== void 0 && isExempt(effect.path, env)) return void 0;
  if (effect.inPlace) return INPLACE_KEY;
  if (effect.path === void 0) return effect.via === "python" ? PYTHON_KEY : void 0;
  return `file\0${env.fs.realpath(effect.path)}`;
}
function steerRejection(analysis, env) {
  const tool = env.editTool;
  if (tool === void 0) return void 0;
  const claims = /* @__PURE__ */ new Set();
  const paths = /* @__PURE__ */ new Set();
  let first;
  for (const effect of analysis.effects) {
    const key = steerKey(effect, env);
    if (key === void 0 || env.claimed.has(key)) continue;
    claims.add(key);
    if (effect.path !== void 0) paths.add(effect.path);
    first ??= effect;
  }
  if (!first) return void 0;
  const detail = `prefer the ${tool} tool for editing existing files; retry the command if it is one mechanical substitution across many files`;
  const subject = paths.size > 0 ? { subject: [...paths].join(", ") } : {};
  return { cause: cause("steer", { detail, range: first.range, ...subject }), claims: [...claims] };
}

// ../pi/permissions/decide.ts
function callKey(toolName, call, input) {
  if (call?.command !== void 0) return `execute\0${call.command}`;
  const only = call?.effects.length === 1 ? call.effects[0] : void 0;
  if (only?.kind === "write" && only.path !== void 0) return `file\0${only.path}`;
  return `call\0${toolName}\0${canonicalJson(input)}`;
}
var undecided = (causes) => ({ allow: void 0, causes });
var failed = (error) => cause("error", { detail: `the permission check failed: ${error?.message ?? error}` });
var distinct = (causes) => [...new Map(causes.map((c) => [JSON.stringify([c.code, c.subject, c.detail, c.range]), c])).values()];
var effectName = (e) => e.mode ? `${e.kind}/${e.mode}` : e.kind;
var subjectOf = (e) => e.path ?? e.dir ?? e.url ?? e.host ?? e.command;
function ruleText(rule) {
  const t = rule.target;
  if (t === void 0) return rule.effect;
  if ("hosts" in t) return `${rule.effect} of ${t.hosts.join(", ")}`;
  const facts = Object.entries(t.facts ?? {}).map(([name2, value]) => value ? name2 : `not ${name2}`);
  return `${rule.effect}: ${[...t.scope ?? [], ...facts, ...t.paths ?? []].join(", ")}`;
}
function judgement(effect, rule) {
  const at = { ...subjectOf(effect) ? { subject: subjectOf(effect) } : {}, ...effect.range ? { range: effect.range } : {} };
  const name2 = effectName(effect);
  if (rule === void 0) {
    if (effect.userAllowed) return { verdict: "allow", effect };
    return { verdict: "may-ask", effect, cause: cause("may-ask", { ...at, detail: `no policy rule decides its ${name2}` }) };
  }
  if (rule.verdict === "allow" || effect.userAllowed && rule.verdict !== "deny") {
    return effect.userAllowed ? { verdict: "allow", effect } : { verdict: "allow", effect, cause: cause("policy", { ...at, detail: `the policy allows ${ruleText(rule)}` }) };
  }
  const verb = rule.verdict === "deny" ? "denies" : "asks about";
  const detail = `the policy ${verb} ${ruleText(rule)}${effect.possible ? `; the call may do a ${name2}` : ""}`;
  const verdict = effect.readCode ? "ask" : effect.possible ? "may-ask" : rule.verdict;
  return { verdict, effect, cause: cause(verdict, { ...at, detail }) };
}
function policyInputs(effects, policy, env) {
  const written = /* @__PURE__ */ new Set();
  const inputs = [];
  for (const effect of effects) {
    const absolute = (p) => p?.startsWith("/") ? p : void 0;
    const path2 = absolute(effect.path);
    const dir = absolute(effect.dir);
    const target = path2 ? { path: path2, ...effect.kind === "write" ? { mode: effect.mode } : {}, ...effect.replacements ? { replacements: effect.replacements } : {} } : dir ? { dir, ...effect.kind === "write" ? { mode: effect.mode } : {} } : void 0;
    const facts = target === void 0 ? void 0 : targetFacts(target, new Set(written), env);
    const policyEffect = {
      kind: effect.kind,
      ...effect.mode ? { mode: effect.mode } : {},
      ...effect.host ? { host: effect.host } : {},
      ...path2 ? { path: path2 } : {},
      ...dir ? { dir } : {},
      ...effect.store ? { store: true } : {}
    };
    let judged;
    inputs.push({ policyEffect, judgement: () => judged ??= policyVerdict(policyEffect, facts, policy).then((rule) => judgement(effect, rule)) });
    if (path2 && effect.kind === "write" && effect.mode !== "delete") written.add(path2);
  }
  return inputs;
}
async function judgeAll(inputs) {
  const judgements = [];
  for (const input of inputs) judgements.push(await input.judgement());
  return judgements;
}
async function decide(toolName, input, state, ctx) {
  let key = `call\0${toolName}\0${canonicalJson(input)}`;
  let analysis;
  let denies;
  let refused;
  const kept = () => ({ analysis, ...denies ? { denies } : {}, ...refused ? { refused } : {} });
  const done = (verdict2) => ({ verdict: verdict2, key, ...kept(), flags: state.flags });
  let verdict;
  try {
    const call = toolEffects(toolName, input, ctx.cwd, ctx.bundled, ctx.declared);
    key = callKey(toolName, call, input);
    let effects = call?.effects ?? [];
    if (call?.command !== void 0) {
      const analyser = await ctx.loadAnalyser();
      const raw = analyser.analyse(call.command, ctx.cwd);
      if (analyser.shellMismatch !== void 0) return done(undecided(raw.unknowns.map(causeOf)));
      if (analyser.userErrors.length > 0) throw new Error(`the user command data do not load:
${analyser.userErrors.join("\n")}`);
      analysis = withRemembered(raw, state.remembered);
      denies = fixedDenies(analysis.leaves, analyser);
      refused = refusals(analysis, denies);
      effects = analysis.effects;
    }
    const env = { cwd: ctx.cwd, scopes: [...state.scopes.values()], tmpRoots: ctx.tmpRoots, records: ctx.records ?? [] };
    const policy = compilePolicy(ctx.options.policy, ctx.cwd);
    const inputs = policyInputs(effects, policy, env);
    const denyable = await judgeAll(inputs.filter((i2) => mayDeny(i2.policyEffect, policy)));
    const denied = [...(denies ?? []).flatMap((d) => d.cause.code === "deny" ? [d.cause] : []), ...denyable.flatMap((j) => j.verdict === "deny" ? [j.cause] : [])];
    if (denied.length > 0) return done({ allow: false, causes: distinct(denied) });
    const steer = analysis && ctx.steer && steerRejection(analysis, ctx.steer);
    if (steer) return { ...done({ allow: false, causes: [steer.cause] }), claims: steer.claims };
    const cached = state.cache.get(key);
    if (cached !== void 0) return done({ allow: cached, causes: [cause(cached ? "session-allow" : "session-reject")] });
    verdict = checkVerdict(call, toolName, await judgeAll(inputs), analysis, refused ?? [], state);
  } catch (error) {
    return done(undecided([failed(error)]));
  }
  if (verdict.allow !== void 0 || !ctx.options.classifier || verdict.causes.some((c) => c.code === "ask")) return done(verdict);
  const auto = autoModeVerdict(ctx.safeguard, state.flags);
  const causes = auto.allow === void 0 ? [...verdict.causes, ...auto.cause ? [auto.cause] : []] : [auto.cause];
  return { verdict: { allow: auto.allow, causes }, key, ...kept(), flags: auto.counts };
}
function withRemembered(analysis, remembered) {
  const allowed2 = new Set(analysis.leaves.flatMap((l, i2) => remembered.has(l.key) ? [i2] : []));
  const of = (x) => x.leaf !== void 0 && allowed2.has(x.leaf);
  return {
    leaves: analysis.leaves,
    effects: analysis.effects.map((e) => of(e) ? { ...e, userAllowed: true } : e),
    unknowns: analysis.unknowns.filter((u) => !of(u))
  };
}
var DENIES = {
  rm: { options: ["f", "force"] },
  find: { options: ["delete"] }
};
function fixedDenies(leaves, analyser) {
  return leaves.flatMap((leaf, i2) => {
    const pattern = Object.hasOwn(DENIES, leaf.name) ? DENIES[leaf.name] : void 0;
    const holds = pattern && analyser.patternHolds(leaf, pattern);
    if (!holds) return [];
    const at = { subject: [leaf.name, ...leaf.words.map((w) => w.text)].join(" "), range: leaf.range };
    if (holds === "every" && !leaf.readCode) return [{ leaf: i2, cause: cause("deny", { ...at, detail: `${leaf.name} hides what it does from the check` }) }];
    if (holds === "every") return [{ leaf: i2, cause: cause("ask", { ...at, detail: "a deny check matches code it runs" }) }];
    const detail = `${leaf.name} may hide what it does from the check, in some parse of its words`;
    return [{ leaf: i2, cause: cause(leaf.readCode ? "ask" : "may-ask", { ...at, detail }) }];
  });
}
function refusals(analysis, denies) {
  return [...analysis.unknowns.filter((u) => u.code !== "background").map(causeOf), ...denies.map((d) => d.cause)];
}
function checkVerdict(call, toolName, judged, analysis, refused, state) {
  const writes = judged.map((j) => j.effect).filter((e) => e.kind === "write");
  if (call === void 0) return undecided([cause("unknown-command", { subject: toolName })]);
  const pending = [...judged.filter((j) => j.verdict === "ask"), ...judged.filter((j) => j.verdict === "may-ask")].map((j) => j.cause);
  if (refused.length > 0) return undecided(distinct([...refused, ...pending]));
  const edit = toolName === "edit" ? call.effects[0] : void 0;
  if (edit && !edit.replacements) return undecided([cause("guard", { subject: edit.path, detail: "the edit has no replacements" }), ...pending]);
  const unnamed = writes.find((e) => e.unknownTarget);
  if (unnamed) return undecided([cause("guard", { ...unnamed.command ? { subject: unnamed.command } : {}, detail: "a write whose path is not known before it runs" }), ...pending]);
  const guard = guardRefusal(writes.flatMap((e) => e.path !== void 0 ? [{ path: e.path, delete: e.mode === "delete" }] : []));
  if ("refusal" in guard) return undecided(distinct([guard.refusal, ...pending]));
  if (pending.length > 0) return undecided(distinct(pending));
  return allowed(judged, analysis, state, guard.snapshots);
}
function allowed(judged, analysis, state, snapshots) {
  const moved = changedSnapshot(snapshots);
  if (moved) return undecided([moved]);
  const codes = [];
  if (analysis?.leaves.some((l) => state.remembered.has(l.key))) codes.push(cause("session-allow"));
  if (judged.length === 0) codes.push(cause("pure"));
  return { allow: true, causes: distinct([...codes, ...judged.flatMap((j) => j.cause ? [j.cause] : [])]) };
}
function withoutPrompt(verdict) {
  return verdict.allow === void 0 ? { ...verdict, allow: false } : verdict;
}

// ../pi/permissions/gate.ts
var GATE_CHANNEL = "gate:check";
function blockedReason(reason) {
  const line = "This action hasn't run, because it was blocked. Nothing was changed.";
  return reason ? `${line}
${reason}` : line;
}
async function settled(gate) {
  try {
    return await gate();
  } catch (error) {
    return { block: true, reason: error instanceof Error ? error.message : String(error) };
  }
}
async function gateBlock(events, event, ctx) {
  const check = { event, ctx, gates: [] };
  events.emit(GATE_CHANNEL, check);
  const blocks = [];
  for (const gate of check.gates) {
    const result = await settled(gate);
    if (result?.block) blocks.push(result);
  }
  if (blocks.length === 0) return void 0;
  const reason = blocks.map((b) => b.reason).filter(Boolean).join("\n\n");
  const joined = { block: true };
  if (reason) joined.reason = reason;
  if (blocks.some((b) => b.terminate)) joined.terminate = true;
  return joined;
}

// ../pi/permissions/grants/command.ts
import { existsSync as existsSync2 } from "node:fs";
import { homedir as homedir6 } from "node:os";
function addGrant(scopes, input, cwd, tmpRoots2) {
  const resolved = resolveScopeInput(input, cwd);
  if ("error" in resolved) return [{ text: `/grant ${input}: ${resolved.error}`, level: "error" }];
  const scope = compileScope(resolved.pattern, input);
  const notices = [];
  if (!existsSync2(scope.root)) notices.push({ text: `/grant: ${scope.root} does not exist yet`, level: "warning" });
  if (scopes.has(scope.key)) return [...notices, { text: `already granted: ${scope.display}`, level: "info" }];
  scopes.set(scope.key, scope);
  notices.push({ text: `granted: ${scope.display}`, level: "info" });
  const wide = wideScopeReason(scope, tmpRoots2);
  if (wide) notices.push({ text: `Wide grant (${wide}): ${scope.display} \u2014 approves edits, writes and deletes in it`, level: "warning" });
  return notices;
}
function addGrantsQuietly(scopes, inputs, cwd) {
  for (const input of inputs) {
    const resolved = resolveScopeInput(input, cwd);
    if ("error" in resolved) continue;
    const scope = compileScope(resolved.pattern, input);
    if (!scopes.has(scope.key)) scopes.set(scope.key, scope);
  }
}
function grantToggles(scopes, cwd) {
  const toggles = [];
  const add = (input, key) => {
    if (toggles.some((t) => t.key === key)) return;
    const active = scopes.has(key);
    const dir = key.startsWith(`${homedir6()}/`) ? `~${key.slice(homedir6().length)}` : key;
    const shown = input === "." || input === "root" ? `${input} (${dir})` : input;
    toggles.push({ label: `${active ? "\u2713 " : ""}${shown}`, input, key, active });
  };
  for (const input of [".", "root"]) {
    const resolved = resolveScopeInput(input, cwd);
    if ("pattern" in resolved) add(input, compileScope(resolved.pattern, input).key);
  }
  for (const scope of scopes.values()) add(scope.display, scope.key);
  return toggles;
}

// ../pi/permissions/records.ts
var REQUEST_ENTRY = "agentic-permission-request";
var DECISION_ENTRY = "agentic-permission";
function decisionRecord(toolCallId, allow, causes, input, analysis) {
  const leaves = (analysis?.leaves ?? []).map((l) => l.shows ?? l);
  const readOnly = analysis !== void 0 && analysis.unknowns.length === 0 && analysis.effects.every((e) => e.kind === "read") && analysis.leaves.every((l) => l.class.known);
  return {
    toolCallId,
    allow,
    causes,
    input,
    readOnly,
    leaves: leaves.map((l) => ({
      name: l.name,
      argv: l.words.map((w) => w.text),
      argvDynamic: l.words.map((w) => w.knowledge !== "static")
    })),
    effects: analysis?.effects ?? []
  };
}
function rejectReason(causes) {
  const lines = causes.map((c) => c.subject !== void 0 && c.subject !== c.text ? `${c.subject}: ${c.text}` : c.text);
  return lines.length > 0 ? lines.join("\n") : "the permission check rejected it";
}

// ../pi/permissions/state.ts
var EFFECT_CODES = /* @__PURE__ */ new Set(["ask", "may-ask", "guard"]);
var SessionState = class {
  cache = /* @__PURE__ */ new Map();
  remembered = /* @__PURE__ */ new Set();
  scopes = /* @__PURE__ */ new Map();
  flags = { consecutive: 0, total: 0 };
  /**
   * Keeps an `allow_always` or `reject_always` answer for later calls. A
   * shell allow remembers each simple command whose only refusal is that
   * its command data do not know the call (`unknown-command`), with static
   * words, outside read code. It also caches the whole command when it has no
   * refusals, when a refusal has no such simple command, or when the policy
   * or a guard left an effect undecided.
   *
   * @param decision The decision the user answered.
   * @param allow True for `allow_always`, false for `reject_always`.
   */
  remember(decision, allow) {
    const analysis = decision.analysis;
    if (!allow || !analysis) {
      this.cache.set(decision.key, allow);
      return;
    }
    const refused = new Set(decision.refused ?? []);
    const denied = new Set((decision.denies ?? []).map((d) => d.leaf));
    let whole = refused.size === 0 || denied.size > 0 || decision.verdict.causes.some((c) => !refused.has(c) && EFFECT_CODES.has(c.code));
    for (const u of analysis.unknowns) {
      if (u.code === "background") continue;
      const leaf = u.leaf === void 0 ? void 0 : analysis.leaves[u.leaf];
      const own2 = u.code === "unknown-command" && leaf && !leaf.readCode && !denied.has(u.leaf) && leaf.words.every((w) => w.knowledge === "static");
      if (own2) this.remembered.add(leaf.key);
      else whole = true;
    }
    if (whole) this.cache.set(decision.key, true);
  }
};

// ../pi/permissions/index.ts
var LABELS = {
  allow_once: "Allow once",
  allow_always: "Allow always",
  reject_once: "Reject once",
  reject_always: "Reject always"
};
var STEER_CLAIM = "agentic-permission-steer";
var PI_DIR = realpathSync4(fileURLToPath3(new URL("../", import.meta.url)));
function isBundled(sourcePath) {
  if (!isAbsolute3(sourcePath)) return false;
  try {
    return isUnder(realpathSync4(sourcePath), PI_DIR);
  } catch {
    return false;
  }
}
function approvedInput(toolName, input) {
  return toolName === "bash" ? input.command : input;
}
function promptTitle(toolName, input) {
  const target = typeof input.command === "string" ? input.command : typeof input.path === "string" ? input.path : JSON.stringify(input);
  return `Allow ${toolName}: ${target}`;
}
function declaredTargets(pi, event, ctx, toolSource) {
  const input = deepFreeze(structuredClone(event.input));
  const query = { toolName: event.toolName, input, cwd: ctx.cwd, targets: [] };
  pi.events.emit(TARGET_CHANNEL, query);
  const own2 = query.targets.filter((d) => toolSource !== void 0 && typeof d?.source === "string" && sameFile(d.source, toolSource));
  const targets = own2.map((d) => {
    try {
      return structuredClone(d.target);
    } catch {
      return null;
    }
  });
  return isDeepStrictEqual(input, event.input) ? targets : [];
}
var EDIT_TOOL = "edit";
function steerEnv(pi, ctx, toolCallId, tmpRoots2) {
  const editTool = pi.getActiveTools().includes(EDIT_TOOL) ? { editTool: EDIT_TOOL } : {};
  return { ...editTool, tmpRoots: tmpRoots2, fs: nodeFileAccess, claimed: claimedOutside(ctx, STEER_CLAIM, toolCallId) };
}
function index_default(pi) {
  const agentDir = getAgentDir2();
  const settingsPath = configPath(agentDir);
  const roots = tmpRoots();
  let state = new SessionState();
  const safeguards = /* @__PURE__ */ new Map();
  const approved = /* @__PURE__ */ new Map();
  const config = () => loadConfig(settingsPath);
  const loadAnalyser = settingsAnalyser(pi);
  pi.on("session_start", (_event, ctx) => {
    state = new SessionState();
    safeguards.clear();
    approved.clear();
    try {
      addGrantsQuietly(state.scopes, config().options.defaultGrant, ctx.cwd);
    } catch (error) {
      ctx.ui.notify(`agentic permissions: no default grants: ${error.message}`, "error");
    }
  });
  pi.events.on("claude-bridge:safeguard", (data) => {
    const { toolCallId, outcome, citedRule } = data;
    safeguards.set(toolCallId, { outcome, ...citedRule ? { citedRule } : {} });
  });
  pi.on("turn_end", () => safeguards.clear());
  pi.on("tool_call", async (event, ctx) => {
    const id = event.toolCallId;
    const safeguard = safeguards.get(id);
    safeguards.delete(id);
    const input = event.input;
    const record = (allow2, causes2, decision2) => pi.appendEntry(DECISION_ENTRY, decisionRecord(id, allow2, causes2, input, decision2?.analysis));
    const block = await gateBlock(pi.events, event, ctx);
    if (block) {
      record(false, [cause("gate", { ...block.reason ? { detail: block.reason } : {} })]);
      return { ...block, reason: blockedReason(block.reason) };
    }
    let decision;
    let verdict;
    try {
      const { policy, options } = config();
      const tool = pi.getAllTools().find((t) => t.name === event.toolName);
      decision = await decide(event.toolName, input, state, {
        cwd: ctx.cwd,
        options: { policy, classifier: options.classifier },
        loadAnalyser,
        tmpRoots: roots,
        records: fileRecords(ctx.sessionManager.getBranch()),
        safeguard,
        bundled: tool !== void 0 && isBundled(tool.sourceInfo.path),
        declared: declaredTargets(pi, event, ctx, tool?.sourceInfo.path),
        ...event.toolName === "bash" ? { steer: steerEnv(pi, ctx, id, roots) } : {}
      });
      for (const key of decision.claims ?? []) claim(pi, STEER_CLAIM, key, id);
      state.flags = decision.flags;
      verdict = decision.verdict;
    } catch (error) {
      verdict = { allow: void 0, causes: [cause("error", { detail: `the permission config does not load: ${error.message}` })] };
    }
    if (!ctx.hasUI) verdict = withoutPrompt(verdict);
    let { allow, causes } = verdict;
    if (allow === void 0) {
      const request = {
        toolCallId: id,
        toolName: event.toolName,
        input,
        cwd: ctx.cwd,
        causes,
        ...safeguard?.citedRule ? { citedRule: safeguard.citedRule } : {}
      };
      pi.appendEntry(REQUEST_ENTRY, request);
      const answer = await ctx.ui.select(promptTitle(event.toolName, input), Object.values(LABELS), {
        signal: ctx.signal,
        blockedKind: "permission"
      });
      allow = answer === LABELS.allow_once || answer === LABELS.allow_always;
      causes = [cause(answer === void 0 ? "prompt-cancel" : allow ? "prompt-allow" : "prompt-reject")];
      if (decision && (answer === LABELS.allow_always || answer === LABELS.reject_always)) state.remember(decision, allow);
    }
    record(allow, causes, decision);
    if (!allow) return { block: true, reason: blockedReason(rejectReason(causes)) };
    approved.set(id, { toolName: event.toolName, copy: structuredClone(approvedInput(event.toolName, input)), live: input });
    return void 0;
  });
  pi.on("tool_execution_end", (event, ctx) => {
    const id = event.toolCallId;
    const ran = event.durationMs !== void 0;
    const entry = approved.get(id);
    approved.delete(id);
    if (!ran || entry && isDeepStrictEqual(entry.copy, approvedInput(entry.toolName, entry.live))) return;
    const what = entry ? "ran with input that differs from the approved input" : "ran with no permission decision";
    ctx.ui.notify(`Tool call ${id} (${event.toolName}) ${what}`, "error");
  });
  pi.registerCommand("grant", {
    description: "Grant edits, writes and deletes in a path or glob: /grant <path|glob|root>, /grant off, or /grant to pick",
    handler: async (args2, ctx) => {
      const arg = args2.trim();
      const notify = (notices) => {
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
      const path2 = "Path or glob\u2026";
      const off = "Off";
      const choice = await ctx.ui.select("Grant", [...toggles.map((t) => t.label), path2, off]);
      const toggle = toggles.find((t) => t.label === choice);
      if (choice === off) {
        state.scopes.clear();
        ctx.ui.notify("grants cleared", "info");
      } else if (choice === path2) {
        const typed = (await ctx.ui.input("Path or glob"))?.trim();
        if (typed) notify(addGrant(state.scopes, typed, ctx.cwd, roots));
      } else if (toggle?.active) {
        state.scopes.delete(toggle.key);
        ctx.ui.notify(`grant removed: ${toggle.input}`, "info");
      } else if (toggle) {
        notify(addGrant(state.scopes, toggle.input, ctx.cwd, roots));
      }
    }
  });
}
export {
  LABELS,
  STEER_CLAIM,
  approvedInput,
  declaredTargets,
  index_default as default,
  isBundled
};
/*! Bundled license information:

smol-toml/dist/error.js:
smol-toml/dist/primitive.js:
smol-toml/dist/date.js:
smol-toml/dist/extract.js:
smol-toml/dist/util.js:
smol-toml/dist/struct.js:
smol-toml/dist/parse.js:
smol-toml/dist/stringify.js:
smol-toml/dist/index.js:
  (*!
   * Copyright (c) Squirrel Chat et al., All rights reserved.
   * SPDX-License-Identifier: BSD-3-Clause
   *
   * Redistribution and use in source and binary forms, with or without
   * modification, are permitted provided that the following conditions are met:
   *
   * 1. Redistributions of source code must retain the above copyright notice, this
   *    list of conditions and the following disclaimer.
   * 2. Redistributions in binary form must reproduce the above copyright notice,
   *    this list of conditions and the following disclaimer in the
   *    documentation and/or other materials provided with the distribution.
   * 3. Neither the name of the copyright holder nor the names of its contributors
   *    may be used to endorse or promote products derived from this software without
   *    specific prior written permission.
   *
   * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
   * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
   * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
   * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
   * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
   * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
   * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
   * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
   * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
   * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
   *)
*/
