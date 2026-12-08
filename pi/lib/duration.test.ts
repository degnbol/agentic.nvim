import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMs, parseGoDuration } from "./duration.ts";

test("formatMs rounds each unit down", () => {
  for (const [ms, text] of [
    [250.7, "250 ms"],
    [5000, "5.0 s"],
    [59999, "59.9 s"],
    [192500, "3m12s"],
    [3_900_000, "1h05m"],
  ] as const) {
    assert.equal(formatMs(ms), text);
  }
});

test("parseGoDuration", () => {
  for (const [text, ms] of [
    ["6m0s", 360_000],
    ["1h2m3.5s", 3_723_500],
    ["500ms", 500],
    ["1.5us", 0.0015],
    ["0s", 0],
  ] as const) {
    assert.equal(parseGoDuration(text), ms, text);
  }
  for (const text of ["", "6", "6x", "m", "1s2h junk"]) assert.equal(parseGoDuration(text), undefined, text);
});
