import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMs } from "./duration.ts";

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
