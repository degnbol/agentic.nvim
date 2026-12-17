import assert from "node:assert/strict";
import { test } from "node:test";
import { type Kind, type Kinds, matchOptions, optionCandidates, optionValue, sureIdentifiers, takesNext } from "./options.ts";

const sorted = (ids: string[]) => [...ids].sort();

test("optionCandidates over-reads a dash word: its letters and the whole name", () => {
  const cases: [string, string[]][] = [
    ["-uo", ["o", "u", "uo"]],
    ["--output=x", ["output"]],
    ["--out=x", ["out"]],
    ["-oFILE", ["E", "F", "I", "L", "o", "oFILE"]],
    ["-o", ["o"]],
    ["--", []],
    ["-", []],
    ["--=value", []],
    ["-=x", ["=", "=x", "x"]],
    ["file.txt", []],
    ["", []],
    ["-delete", ["d", "delete", "e", "l", "t"]],
    ["-run=x", ["r", "u", "n", "=", "x", "run=x", "run"]],
  ];
  for (const [word, ids] of cases) assert.deepEqual(sorted(optionCandidates(word, new Set())), sorted(ids), word);
});

test("optionCandidates ends a cluster at a taker letter", () => {
  assert.deepEqual(optionCandidates("-so/dev/null -x", new Set(["o"])), ["s", "o"]);
});

test("optionCandidates reads only the dash segments of a word with whitespace", () => {
  const cases: [string, string[]][] = [
    ["-5 minutes", ["5"]],
    ["-ab c", ["a", "b", "ab"]],
    ["--foo bar", ["foo"]],
    ["-p -i", ["p", "i"]],
    ["--message=fix -s x", ["message"]],
    ["- x", []],
    ["-- foo", []],
    ["-\t5", []],
    ["x -s", []],
    ["--=x -s", []],
    ["-a --b=c -s", ["a", "b"]],
  ];
  for (const [word, ids] of cases) assert.deepEqual(optionCandidates(word, new Set()), ids, word);
});

test("matchOptions matches a letter exactly and a longer candidate as a prefix of the rule", () => {
  const cases: [string[], string[], boolean][] = [
    [["o"], ["o"], true],
    [["o"], ["output"], false],
    [["out"], ["output"], true],
    [["output"], ["out"], false],
    [["output"], ["output"], true],
    [["u", "o", "uo"], ["o"], true],
    [["x", "y"], ["o"], false],
    [[], ["o"], false],
    [["o"], [], false],
  ];
  for (const [candidates, rule, expected] of cases) assert.equal(matchOptions(candidates, rule), expected, `${candidates} ${rule}`);
});

const kinds: Kinds = new Map<string, Kind>([
  ["-d", "boolean"],
  ["-S", "taker"],
  ["--file", "taker"],
  ["--quiet", "boolean"],
  ["-exec", "taker"],
  ["-delete", "boolean"],
  ["-i", { takerIf: ["", ".*"] }],
]);

test("takesNext follows the hints of a word", () => {
  const cases: [string, ReturnType<typeof takesNext>][] = [
    ["--file=x", "never"],
    ["--file", "always"],
    ["--quiet", "never"],
    ["--other", "maybe"],
    ["-dS", "always"],
    ["-dSx", "never"],
    ["-dx", "maybe"],
    ["-d", "never"],
    ["-exec", "always"],
    ["-delete", "never"],
  ];
  for (const [word, expected] of cases) assert.equal(takesNext(word, undefined, kinds), expected, word);
});

test("takesNext reads a conditional taker by the next word, and its rest in a cluster as its value", () => {
  const cases: [string, string | undefined, ReturnType<typeof takesNext>][] = [
    ["-i", "", "always"],
    ["-i", ".bak", "always"],
    ["-i", "s/a/b/", "never"],
    ["-i", undefined, "maybe"],
    ["-di", "", "always"],
    ["-id", "", "never"],
  ];
  for (const [word, next, expected] of cases) assert.equal(takesNext(word, next, kinds), expected, `${word} ${next}`);
});

test("sureIdentifiers gives the identifiers of a word in every cluster reading", () => {
  const cases: [string, string[]][] = [
    ["--file=x", ["file"]],
    ["--quiet", ["quiet"]],
    ["-dSx", ["d", "S"]],
    ["-xd", ["x"]],
    ["-d -c", ["d"]],
    ["-delete", ["delete"]],
    ["-exec", ["exec"]],
    ["-id", ["i"]],
  ];
  for (const [word, ids] of cases) assert.deepEqual(sureIdentifiers(word, kinds), ids, word);
});

test("optionValue gives the option that takes a value and the value", () => {
  const cases: [string, string | undefined, ReturnType<typeof optionValue>][] = [
    ["--file=x", "n", { id: "file", values: ["x"] }],
    ["--file", "n", { id: "file", values: ["n"] }],
    ["--file", undefined, undefined],
    ["--other", "n", undefined],
    ["-dS", "n", { id: "S", values: ["n"] }],
    ["-dSv", "n", { id: "S", values: ["v"] }],
    ["-S=v", "n", { id: "S", values: ["=v", "v"] }],
    ["-xS", "n", undefined],
    ["-d", "n", undefined],
    ["-exec", "n", { id: "exec", values: ["n"] }],
    ["-i", "", { id: "i", values: [""] }],
    ["-i", "s/a/b/", undefined],
    ["-i", undefined, undefined],
    ["-i.bak", "s/a/b/", { id: "i", values: [".bak"] }],
  ];
  for (const [word, next, expected] of cases) assert.deepEqual(optionValue(word, next, kinds), expected, word);
});
