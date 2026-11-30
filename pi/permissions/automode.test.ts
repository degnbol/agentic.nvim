import assert from "node:assert/strict";
import { test } from "node:test";
import { autoModeVerdict, type FlagCounts } from "./automode.ts";

const zero: FlagCounts = { consecutive: 0, total: 0 };
const flagged = { outcome: "flagged" };
const clear = { outcome: "not_flagged" };

test("an unflagged call is allowed and ends a run of flags", () => {
  const r = autoModeVerdict(clear, { consecutive: 2, total: 5 });
  assert.equal(r.allow, true);
  assert.deepEqual(r.counts, { consecutive: 0, total: 5 });
});

test("no verdict asks and counts nothing", () => {
  assert.deepEqual(autoModeVerdict(undefined, zero), { allow: undefined, counts: zero });
  assert.deepEqual(autoModeVerdict({ outcome: "error" }, zero), { allow: undefined, counts: zero });
});

test("a flag rejects with Claude Code's text and its cited rule", () => {
  const plain = autoModeVerdict(flagged, zero);
  assert.equal(plain.allow, false);
  assert.match(plain.cause!.text, /^Permission for this action was denied by the Claude Code auto mode classifier\. .*\(it gave no explanation\)\..*Let the user decide how to proceed\.$/);
  assert.deepEqual(plain.counts, { consecutive: 1, total: 1 });
  const cited = autoModeVerdict({ outcome: "flagged", citedRule: "no force pushes" }, zero);
  assert.match(cited.cause!.text, /dangerous \(no force pushes\)\./);
  assert.match(autoModeVerdict({ outcome: "flagged", citedRule: "cost $' here" }, zero).cause!.text, /dangerous \(cost \$' here\)\./);
});

test("from 3 flags in a row or 20 in all, a flag asks", () => {
  const outcomes = [];
  let counts = zero;
  for (const safeguard of [flagged, flagged, flagged, flagged, clear, flagged]) {
    const r = autoModeVerdict(safeguard, counts);
    outcomes.push(r.allow);
    counts = r.counts;
  }
  assert.deepEqual(outcomes, [false, false, false, undefined, true, false]);
  assert.equal(autoModeVerdict(flagged, { consecutive: 0, total: 20 }).allow, undefined);
  assert.equal(autoModeVerdict(flagged, { consecutive: 0, total: 19 }).allow, false);
});
