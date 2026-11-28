import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { deliver, lastReply, report, settle, startRun } from "./delivery.ts";
import * as registry from "./registry.ts";
import type { AgentAPI } from "./registry.ts";

type Sent = { message: Parameters<AgentAPI["sendMessage"]>[0]; options: Parameters<AgentAPI["sendMessage"]>[1] };

function stubAgent(sent: Sent[]): AgentAPI {
  return {
    sendMessage: (message, options) => {
      sent.push({ message, options });
    },
    appendEntry: () => {},
  };
}

// Session entries carry only the fields the code reads.
function entry(fields: Record<string, unknown>): SessionEntry {
  return fields as unknown as SessionEntry;
}

function assistant(content: unknown[], extra: Record<string, unknown> = {}): SessionEntry {
  return entry({ type: "message", message: { role: "assistant", content, stopReason: "stop", ...extra } });
}

afterEach(() => {
  for (const id of ["a", "b"]) registry.unregister(id);
});

test("deliver to an idle agent starts a turn, naming the sender", () => {
  const sent: Sent[] = [];
  registry.register("b", stubAgent(sent));
  assert.ok(deliver("b", { customType: "agent-message", text: "hi", from: "a" }));
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.options?.triggerTurn, true);
  assert.equal(sent[0]!.message.customType, "agent-message");
  assert.deepEqual(sent[0]!.message.details, { from: "a" });
  assert.match(String(sent[0]!.message.content), /agent a/);
  assert.match(String(sent[0]!.message.content), /hi/);
});

test("a busy agent gets its notes when its run settles, in one turn", () => {
  const sent: Sent[] = [];
  registry.register("b", stubAgent(sent));
  startRun("b");
  assert.ok(deliver("b", { customType: "agent-message", text: "one", from: "a" }));
  assert.ok(deliver("b", { customType: "agent-report", text: "two", from: "c" }));
  assert.equal(sent.length, 0);
  settle("b");
  assert.deepEqual(
    sent.map((s) => [String(s.message.content).includes("one") ? "one" : "two", s.options?.triggerTurn]),
    [
      ["one", false],
      ["two", true],
    ],
  );
  settle("b");
  assert.equal(sent.length, 2);
});

test("an agent is idle again after its run settles", () => {
  const sent: Sent[] = [];
  registry.register("b", stubAgent(sent));
  startRun("b");
  settle("b");
  deliver("b", { customType: "agent-message", text: "hi", from: "a" });
  assert.equal(sent.length, 1);
});

test("deliver to an unknown id fails", () => {
  assert.equal(deliver("b", { customType: "agent-message", text: "hi", from: "a" }), false);
});

test("lastReply is the text of the last assistant message", () => {
  const entries = [
    assistant([{ type: "text", text: "first" }]),
    entry({ type: "message", message: { role: "user", content: "next" } }),
    assistant([
      { type: "thinking", thinking: "hmm" },
      { type: "text", text: "a" },
      { type: "text", text: "b" },
    ]),
    entry({ type: "custom", customType: "x", data: {} }),
  ];
  assert.equal(lastReply(entries), "a\nb");
});

test("lastReply of a failed run is its error text", () => {
  assert.equal(lastReply([assistant([], { stopReason: "error", errorMessage: "overloaded" })]), "overloaded");
});

test("lastReply with no assistant message is undefined", () => {
  assert.equal(lastReply([]), undefined);
});

test("report sends the last reply to the spawner", () => {
  const sent: Sent[] = [];
  registry.register("a", stubAgent(sent));
  registry.register("b", stubAgent([]));
  registry.setParent("b", "a");
  report("b", false, [assistant([{ type: "text", text: "done" }])]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.message.customType, "agent-report");
  assert.deepEqual(sent[0]!.message.details, { from: "b" });
  assert.match(String(sent[0]!.message.content), /done/);
});

test("report of an aborted run sends nothing", () => {
  const sent: Sent[] = [];
  registry.register("a", stubAgent(sent));
  registry.register("b", stubAgent([]));
  registry.setParent("b", "a");
  report("b", true, [assistant([{ type: "text", text: "done" }])]);
  assert.deepEqual(sent, []);
});

test("report to a missing spawner is dropped", () => {
  registry.register("a", stubAgent([]));
  registry.register("b", stubAgent([]));
  registry.setParent("b", "a");
  registry.unregister("a");
  assert.doesNotThrow(() => report("b", false, [assistant([{ type: "text", text: "done" }])]));
});

test("an agent that was not spawned reports nothing", () => {
  const sent: Sent[] = [];
  registry.register("a", stubAgent(sent));
  report("a", false, [assistant([{ type: "text", text: "done" }])]);
  assert.deepEqual(sent, []);
});
