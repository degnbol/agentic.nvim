import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Delivery } from "./delivery.ts";

type SendMessage = ExtensionAPI["sendMessage"];
type Sent = { message: Parameters<SendMessage>[0]; options: Parameters<SendMessage>[1] };

function stubDelivery(sent: Sent[]): Delivery {
  return new Delivery({
    sendMessage: (message, options) => {
      sent.push({ message, options });
    },
  });
}

test("a note to an idle agent starts a turn, naming the sender", () => {
  const sent: Sent[] = [];
  stubDelivery(sent).deliver({ customType: "agent-message", text: "hi", from: "a" }, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.options?.triggerTurn, true);
  assert.equal(sent[0]!.message.customType, "agent-message");
  assert.deepEqual(sent[0]!.message.details, { from: "a", text: "hi" });
  assert.equal(sent[0]!.message.content, "From agent a:\n\nhi");
});

test("a busy agent gets its notes when its run settles, in one turn", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.startRun();
  delivery.deliver({ customType: "agent-message", text: "one", from: "a" }, false);
  delivery.deliver({ customType: "agent-report", text: "two", from: "c" }, false);
  assert.equal(sent.length, 0);
  delivery.settle();
  assert.deepEqual(
    sent.map((s) => [s.message.customType, s.options?.triggerTurn]),
    [
      ["agent-message", false],
      ["agent-report", true],
    ],
  );
  delivery.settle();
  assert.equal(sent.length, 2);
});

test("an agent is idle again after its run settles", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.startRun();
  delivery.settle();
  delivery.deliver({ customType: "agent-message", text: "hi", from: "a" }, true);
  assert.equal(sent.length, 1);
});

test("a note waits while a run streams before its agent_start", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.deliver({ customType: "agent-message", text: "hi", from: "a" }, false);
  assert.equal(sent.length, 0);
  delivery.startRun();
  delivery.settle();
  assert.equal(sent.length, 1);
});
