import assert from "node:assert/strict";
import { test } from "node:test";
import { Outbox, type Sent } from "./outbox.ts";

const note = (id: string, pid: number): Sent => ({ id, to: `agent-${id}`, pid, text: `text ${id}` });

test("a taken note leaves the outbox", () => {
  const outbox = new Outbox();
  outbox.add(note("a", 10));
  assert.deepEqual(outbox.take("a"), note("a", 10));
  assert.equal(outbox.size, 0);
  assert.equal(outbox.take("a"), undefined);
});

test("an unknown id gives undefined", () => {
  assert.equal(new Outbox().take("x"), undefined);
});

test("a note to a gone process is returned once; a note to a live one stays", () => {
  const outbox = new Outbox();
  outbox.add(note("a", 10));
  outbox.add(note("b", 20));
  const exists = (pid: number) => pid === 20;
  assert.deepEqual(outbox.takeGone(exists), [note("a", 10)]);
  assert.deepEqual(outbox.takeGone(exists), []);
  assert.equal(outbox.size, 1);
});
