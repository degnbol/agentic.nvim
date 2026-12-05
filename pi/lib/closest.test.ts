import assert from "node:assert/strict";
import { test } from "node:test";
import { closest } from "./closest.ts";

const cases: [string, string, string[], number, string[]][] = [
  ["smallest distance first", "M.ba", ["helper", "M:baz", "M.bar"], 2, ["M.bar", "M:baz"]],
  ["ties keep the input order", "ab", ["ax", "abc", "ay"], 2, ["ax", "abc"]],
  ["fewer names than n", "a", ["b"], 3, ["b"]],
  ["no names", "a", [], 3, []],
  ["substitution, insertion and deletion count 1 each", "kitten", ["sitting", "kitchen", "mitten"], 3, ["mitten", "kitchen", "sitting"]],
];
for (const [name, target, names, n, expected] of cases) test(name, () => assert.deepEqual(closest(target, names, n), expected));
