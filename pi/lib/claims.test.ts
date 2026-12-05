import assert from "node:assert/strict";
import { test } from "node:test";
import { claim, claimOf, sameMessage } from "./claims.ts";
import { stubPi } from "../test/stub-pi.ts";

test("claim", () => {
  const { pi, ctx } = stubPi("/");
  assert.equal(claimOf(ctx, "t", "k"), undefined);
  claim(pi, "t", "k", "call-1");
  assert.equal(claimOf(ctx, "t", "k"), "call-1");
  assert.equal(claimOf(ctx, "other-type", "k"), undefined);
  assert.equal(claimOf(ctx, "t", "other-key"), undefined);
});

test("a branch change or compaction that drops the entry", () => {
  const { pi, ctx, entries } = stubPi("/");
  claim(pi, "t", "k", "call-1");
  entries.length = 0;
  assert.equal(claimOf(ctx, "t", "k"), undefined);
});

test("same and earlier message", () => {
  const { ctx, assistantMessage } = stubPi("/");
  assistantMessage("call-1");
  assistantMessage("call-2", "call-3");
  assert.ok(sameMessage(ctx, "call-2", "call-3"));
  assert.ok(!sameMessage(ctx, "call-1", "call-2"));
});
