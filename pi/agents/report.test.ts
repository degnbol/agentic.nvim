import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { reportText } from "./report.ts";

function user(text: string): SessionEntry {
  return { type: "message", message: { role: "user", content: text } } as SessionEntry;
}

function assistant(content: object[], extra: object = {}): SessionEntry {
  return { type: "message", message: { role: "assistant", content, stopReason: "stop", ...extra } } as SessionEntry;
}

function text(t: string) {
  return { type: "text", text: t };
}

function note(customType: string): SessionEntry {
  return { type: "custom_message", customType, content: "From agent x:\n\nhi", display: true } as SessionEntry;
}

test("the text of the last assistant message with text after the last prompt", () => {
  const branch = [
    user("old"),
    assistant([text("old reply")]),
    user("go"),
    assistant([text("first")]),
    assistant([text(" sec"), { type: "toolCall", id: "t", name: "read", arguments: {} }, text("ond\n")]),
    assistant([{ type: "thinking", thinking: "hm" }]),
  ];
  assert.equal(reportText(branch), "second");
});

test("a doc-hints message does not end the run, an agent note does", () => {
  assert.equal(reportText([user("go"), assistant([text("done")]), note("doc-hints")]), "done");
  assert.equal(reportText([user("go"), assistant([text("done")]), note("agent-message")]), undefined);
  assert.equal(reportText([note("agent-report"), assistant([text("ok")])]), "ok");
});

test("undefined without text after the last prompt", () => {
  assert.equal(reportText([]), undefined);
  assert.equal(reportText([assistant([text("old")]), user("go"), assistant([text("  ")])]), undefined);
});

test("a failed run reports its error", () => {
  const failed = assistant([text("partial")], { stopReason: "error", errorMessage: "overloaded" });
  assert.equal(reportText([user("go"), assistant([text("before")]), failed]), "overloaded");
  const silent = assistant([], { stopReason: "error" });
  assert.equal(reportText([user("go"), silent]), "The run failed.");
});
