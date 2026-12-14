import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { test } from "node:test";
import { claim, claimOf, readPaths, sameMessage } from "./claims.ts";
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

test("readPaths: the canonical paths of successful read calls", () => {
  const { ctx, readCall, assistantMessage } = stubPi("/tmp");
  readCall("r1", "a.md");
  readCall("r2", "/tmp/b.md", true);
  assistantMessage("e1");
  assert.deepEqual([...readPaths(ctx)], [`${realpathSync("/tmp")}/a.md`]);
});

test("readPaths: the SKILL.md of skill blocks in user messages", () => {
  const { ctx, entries } = stubPi("/");
  const tmp = realpathSync("/tmp");
  const block = (name: string) => `<skill name="${name}" location="/tmp/${name}/SKILL.md">\nReferences are relative to /tmp/${name}.\n\nBody\n</skill>`;
  entries.push({ type: "message", message: { role: "user", content: `${block("a")}\n\nthe prompt` } });
  entries.push({ type: "message", message: { role: "user", content: [{ type: "text", text: `${block("b")}\n${block("c")}` }] } });
  entries.push({ type: "message", message: { role: "user", content: 'quoted <skill name="d" location="/tmp/d/SKILL.md"> inline' } });
  assert.deepEqual([...readPaths(ctx)], ["a", "b", "c"].map((name) => `${tmp}/${name}/SKILL.md`));
});

test("same and earlier message", () => {
  const { ctx, assistantMessage } = stubPi("/");
  assistantMessage("call-1");
  assistantMessage("call-2", "call-3");
  assert.ok(sameMessage(ctx, "call-2", "call-3"));
  assert.ok(!sameMessage(ctx, "call-1", "call-2"));
});
