import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Delivery, envelope, type Note, peerMessage, undelivered } from "./delivery.ts";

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

const note = (text: string, fields: Partial<Note> = {}): Note => ({ customType: "agent-message", text, from: "a", ...fields });

/** The details of a sent message. */
const details = (s: Sent) => s.message.details as Record<string, string>;

/** The text and options of each sent message. */
const given = (sent: Sent[]) => sent.map((s) => [details(s).text, s.options]);

const FOLLOW_UP = { deliverAs: "followUp", triggerTurn: true };
const STEER = { deliverAs: "steer", triggerTurn: true };

test("a note to an idle agent starts a turn, naming the sender", () => {
  const sent: Sent[] = [];
  stubDelivery(sent).deliver(envelope(note("hi")));
  assert.deepEqual(given(sent), [["hi", FOLLOW_UP]]);
  assert.equal(sent[0]!.message.customType, "agent-message");
  assert.deepEqual(sent[0]!.message.details, { from: "a", text: "hi", deliverAs: "followUp" });
  assert.equal(sent[0]!.message.content, "From agent a:\n\nhi");
});

test("the header names the sender's title and cwd", () => {
  const sent: Sent[] = [];
  stubDelivery(sent).deliver(envelope(note("hi", { title: "Fix bug", cwd: "/repo" })));
  assert.equal(sent[0]!.message.content, 'From agent a ("Fix bug", in /repo):\n\nhi');
  assert.deepEqual(sent[0]!.message.details, { from: "a", text: "hi", title: "Fix bug", cwd: "/repo", deliverAs: "followUp" });
});

test("a completed run goes on with the held notes, each queued as a follow-up", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.startRun();
  delivery.deliver(envelope(note("one")));
  delivery.deliver(envelope({ customType: "agent-report", text: "two", from: "c", deliverAs: "followUp" }));
  assert.equal(sent.length, 0);
  delivery.beforeSettle("completed");
  assert.deepEqual(given(sent), [
    ["one", FOLLOW_UP],
    ["two", FOLLOW_UP],
  ]);
  delivery.settle();
  assert.equal(sent.length, 2);
});

test("after an aborted or failed run the first held note starts a run that goes on with the others", () => {
  for (const outcome of ["aborted", "error"] as const) {
    const sent: Sent[] = [];
    const delivery = stubDelivery(sent);
    delivery.startRun();
    delivery.deliver(envelope(note("one")));
    delivery.deliver(envelope(note("two")));
    delivery.beforeSettle(outcome);
    assert.equal(sent.length, 0);
    delivery.settle();
    assert.deepEqual(given(sent), [["one", FOLLOW_UP]]);
    delivery.startRun();
    delivery.beforeSettle("completed");
    assert.deepEqual(given(sent).slice(1), [["two", FOLLOW_UP]]);
  }
});

test("a steer note to a busy agent goes to pi at once as a steer", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.startRun();
  delivery.deliver(envelope(note("stop", { deliverAs: "steer" })));
  assert.deepEqual(given(sent), [["stop", STEER]]);
  assert.equal(details(sent[0]!).deliverAs, "steer");
  delivery.settle();
  assert.equal(sent.length, 1);
});

test("a steer note with an id that the agent did not take is given again at settle, once", () => {
  const sent: Sent[] = [];
  let idle = false;
  const delivery = stubDelivery(sent, () => idle);
  delivery.startRun();
  delivery.deliver(envelope(note("seen", { deliverAs: "steer", id: "s1", senderPid: 9 })));
  delivery.deliver(envelope(note("unseen", { deliverAs: "steer", id: "s2", senderPid: 9 })));
  delivery.taken("s1");
  idle = true;
  delivery.settle();
  assert.deepEqual(given(sent).slice(2), [["unseen", FOLLOW_UP]]);
  delivery.startRun();
  delivery.settle();
  assert.equal(sent.length, 3);
});

test("a follow-up note that an interrupt cleared from pi's queue is given again at settle", () => {
  const sent: Sent[] = [];
  let idle = false;
  const delivery = stubDelivery(sent, () => idle);
  delivery.startRun();
  delivery.deliver(envelope(note("one", { id: "1", senderPid: 9 })));
  delivery.deliver(envelope(note("two", { id: "2", senderPid: 9 })));
  delivery.beforeSettle("completed");
  delivery.taken("1");
  idle = true;
  delivery.settle();
  assert.deepEqual(given(sent).slice(2), [["two", FOLLOW_UP]]);
});

test("a note that started a run from idle is not given again", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.deliver(envelope(note("one", { id: "1", senderPid: 9 })));
  delivery.startRun();
  delivery.settle();
  assert.equal(sent.length, 1);
});

test("a note whose id waits is ignored", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.deliver(envelope(note("one", { id: "1", senderPid: 9 })));
  delivery.deliver(envelope(note("one", { id: "1", senderPid: 9 })));
  assert.equal(sent.length, 1);
});

test("taken returns a tracked note once", () => {
  const delivery = stubDelivery([]);
  delivery.deliver(envelope(note("hi", { id: "n1", senderPid: 9 })));
  assert.equal(delivery.taken("n1")?.senderPid, 9);
  assert.equal(delivery.taken("n1"), undefined);
});

test("close returns the untaken notes with an id, given and held, and forgets all", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.startRun();
  delivery.deliver(envelope(note("steered", { deliverAs: "steer", id: "s", senderPid: 9 })));
  delivery.deliver(envelope(note("held", { id: "h", senderPid: 9 })));
  delivery.deliver(envelope(note("host")));
  assert.deepEqual(
    delivery.close().map((e) => e.id),
    ["s", "h"],
  );
  delivery.settle();
  assert.equal(sent.length, 1);
});

test("a host note has no id and is not tracked", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.deliver(envelope(note("hi")));
  assert.deepEqual(delivery.close(), []);
});

test("an undelivered notice names the receiver and reason", () => {
  const sent: Sent[] = [];
  stubDelivery(sent).deliver({ message: undelivered("b", "the agent started a new session", "hi") });
  assert.equal(sent[0]!.message.customType, "agent-undelivered");
  assert.equal(sent[0]!.message.content, "Message to agent b not delivered: the agent started a new session.\n\nhi");
  assert.deepEqual(sent[0]!.message.details, { to: "b", reason: "the agent started a new session", text: "hi", deliverAs: "followUp" });
});

test("an agent is idle again after its run settles", () => {
  const sent: Sent[] = [];
  const delivery = stubDelivery(sent);
  delivery.startRun();
  delivery.settle();
  delivery.deliver(envelope(note("hi")));
  assert.equal(sent.length, 1);
});

test("a note waits while a run streams before its agent_start", () => {
  const sent: Sent[] = [];
  let idle = false;
  const delivery = stubDelivery(sent, () => idle);
  delivery.deliver(envelope(note("hi")));
  assert.equal(sent.length, 0);
  delivery.startRun();
  idle = true;
  delivery.settle();
  assert.equal(sent.length, 1);
});

test("a peer note is always an agent-message, keeps its id and sender, and its text stays a custom message", () => {
  const sent: Sent[] = [];
  const message = peerMessage({ kind: "note", id: "n1", senderPid: 9, customType: "agent-report", text: "/new", from: "a", deliverAs: "steer" });
  assert.equal(message.kind, "note");
  if (message.kind !== "note") return;
  assert.equal(message.note.customType, "agent-message");
  assert.equal(message.note.id, "n1");
  assert.equal(message.note.senderPid, 9);
  stubDelivery(sent).deliver(envelope(message.note));
  assert.equal(sent[0]!.message.customType, "agent-message");
  assert.equal(details(sent[0]!).id, "n1");
  assert.match(String(sent[0]!.message.content), /\/new$/);
});

test("a peer note needs an id, a sender pid, a string text and sender", () => {
  const ok = { kind: "note", id: "n", senderPid: 9, text: "hi", from: "a" };
  assert.equal(peerMessage(ok).kind, "note");
  assert.throws(() => peerMessage({ ...ok, from: undefined }), /from/);
  assert.throws(() => peerMessage({ ...ok, text: 1 }), /text/);
  assert.throws(() => peerMessage({ ...ok, deliverAs: "now" }), /deliverAs/);
  assert.throws(() => peerMessage({ ...ok, id: undefined }), /id/);
  assert.throws(() => peerMessage({ ...ok, senderPid: 0 }), /senderPid/);
  assert.throws(() => peerMessage({ ...ok, kind: undefined }), /kind/);
  assert.throws(() => peerMessage(null));
});

test("a receipt needs an id and an outcome", () => {
  assert.deepEqual(peerMessage({ kind: "receipt", id: "n", outcome: "dropped", reason: "r" }), {
    kind: "receipt",
    id: "n",
    outcome: "dropped",
    reason: "r",
  });
  assert.throws(() => peerMessage({ kind: "receipt", id: "n", outcome: "lost" }), /outcome/);
  assert.throws(() => peerMessage({ kind: "receipt", outcome: "taken" }), /id/);
});
