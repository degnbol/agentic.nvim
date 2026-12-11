import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Delivery, peerNote } from "./delivery.ts";

type SendMessage = ExtensionAPI["sendMessage"];
type Sent = { message: Parameters<SendMessage>[0]; options: Parameters<SendMessage>[1] };

function stubDelivery(sent: Sent[], idle = () => true): Delivery {
  return new Delivery(
    {
      sendMessage: (message, options) => {
        sent.push({ message, options });
      },
    },
    idle,
  );
}

test("a note to an idle agent starts a turn, naming the sender", () => {
  const sent: Sent[] = [];
  stubDelivery(sent).deliver({ customType: "agent-message", text: "hi", from: "a" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.options?.triggerTurn, true);
  assert.equal(sent[0]!.message.customType, "agent-message");
  assert.deepEqual(sent[0]!.message.details, { from: "a", text: "hi" });
  assert.equal(sent[0]!.message.content, "From agent a:\n\nhi");
});

test("the header names the sender's title and cwd", () => {
  const sent: Sent[] = [];
  stubDelivery(sent).deliver({ customType: "agent-message", text: "hi", from: "a", title: "Fix bug", cwd: "/repo" });
  assert.equal(sent[0]!.message.content, 'From agent a ("Fix bug", in /repo):\n\nhi');
  assert.deepEqual(sent[0]!.message.details, { from: "a", text: "hi", title: "Fix bug", cwd: "/repo" });
});

test("a busy agent gets its follow-up notes when its run settles, in one turn", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.startRun();
  delivery.deliver({ customType: "agent-message", text: "one", from: "a" });
  delivery.deliver({ customType: "agent-report", text: "two", from: "c", deliverAs: "followUp" });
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

test("a steer note to a busy agent goes to pi at once as a steer", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.startRun();
  delivery.deliver({ customType: "agent-message", text: "stop", from: "a", deliverAs: "steer" });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]!.options, { deliverAs: "steer", triggerTurn: true });
  delivery.settle();
  assert.equal(sent.length, 1);
});

test("an agent is idle again after its run settles", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.startRun();
  delivery.settle();
  delivery.deliver({ customType: "agent-message", text: "hi", from: "a" });
  assert.equal(sent.length, 1);
});

test("a note waits while a run streams before its agent_start", () => {
  const sent: Sent[] = [];
  let idle = false;
  const delivery = stubDelivery(sent, () => idle);
  delivery.deliver({ customType: "agent-message", text: "hi", from: "a" });
  assert.equal(sent.length, 0);
  delivery.startRun();
  idle = true;
  delivery.settle();
  assert.equal(sent.length, 1);
});

test("a peer note is always an agent-message and its text stays a custom message", () => {
  const sent: Sent[] = [];
  const note = peerNote({ customType: "agent-report", text: "/new", from: "a", deliverAs: "steer" });
  assert.equal(note.customType, "agent-message");
  stubDelivery(sent).deliver(note);
  assert.equal(sent[0]!.message.customType, "agent-message");
  assert.match(String(sent[0]!.message.content), /\/new$/);
});

test("a peer note needs a string text and sender", () => {
  assert.throws(() => peerNote({ text: "hi" }), /from/);
  assert.throws(() => peerNote({ text: 1, from: "a" }), /text/);
  assert.throws(() => peerNote({ text: "hi", from: "a", deliverAs: "now" }), /deliverAs/);
  assert.throws(() => peerNote(null));
});
