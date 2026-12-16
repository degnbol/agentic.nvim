import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { lastEnter, lastToolCallCount } from "./worktree.ts";

function result(toolName: string, details: unknown, isError = false): SessionEntry {
  return { type: "message", message: { role: "toolResult", toolCallId: "t", toolName, content: [], details, isError } } as unknown as SessionEntry;
}

function assistant(...names: string[]): SessionEntry {
  const content = names.map((name, i) => ({ type: "toolCall", id: `t${i}`, name, arguments: {} }));
  return { type: "message", message: { role: "assistant", content: [{ type: "text", text: "x" }, ...content] } } as SessionEntry;
}

const entered = { action: "enter", cwd: "/r/.worktrees/b", base: "dev", origin: "/r" };

test("lastEnter gives the details of the last enter", () => {
  const older = { ...entered, base: "main" };
  assert.deepEqual(lastEnter([result("worktree", older), result("worktree", { action: "exit", cwd: "/r" }), result("worktree", entered)]), entered);
});

test("lastEnter is undefined after an exit, and without an enter", () => {
  assert.equal(lastEnter([result("worktree", entered), result("worktree", { action: "exit", cwd: "/r" })]), undefined);
  assert.equal(lastEnter([result("read", entered)]), undefined);
  assert.equal(lastEnter([]), undefined);
});

test("lastEnter skips failed calls", () => {
  assert.deepEqual(lastEnter([result("worktree", entered), result("worktree", {}, true)]), entered);
});

test("lastToolCallCount counts the tool calls of the last assistant message", () => {
  assert.equal(lastToolCallCount([assistant("read", "bash"), result("read", {}), assistant("worktree")]), 1);
  assert.equal(lastToolCallCount([assistant("worktree", "read")]), 2);
  assert.equal(lastToolCallCount([]), 0);
});
