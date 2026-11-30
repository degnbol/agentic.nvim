import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionUIDialogOptions } from "@earendil-works/pi-coding-agent";
import { request } from "./host.ts";

type Call = { title: string; opts?: ExtensionUIDialogOptions };

function stubUi(answer: string | undefined, calls: Call[] = []) {
  return {
    input: async (title: string, _placeholder?: string, opts?: ExtensionUIDialogOptions) => {
      calls.push({ title, opts });
      return answer;
    },
  };
}

test("the title is the prefix and JSON of the operation", async () => {
  const calls: Call[] = [];
  const signal = new AbortController().signal;
  await request(stubUi("{}", calls), { op: "send", to: "b", text: "a\nb" }, signal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.title, 'agentic-agent:{"op":"send","to":"b","text":"a\\nb"}');
  assert.equal(calls[0]!.opts?.signal, signal);
});

test("the reply is the parsed JSON", async () => {
  assert.deepEqual(await request(stubUi('{"id":"x"}'), { op: "spawn", prompt: "p" }), { id: "x" });
});

test("a cancelled request throws", async () => {
  await assert.rejects(request(stubUi(undefined), { op: "stop", id: "x" }), /cancelled/);
});

test("an error reply throws its text", async () => {
  await assert.rejects(request(stubUi('{"error":"not yours"}'), { op: "stop", id: "x" }), /^Error: not yours$/);
});
