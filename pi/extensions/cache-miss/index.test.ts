import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { stubPi } from "../../test/stub-pi.ts";
import cacheMiss from "./index.ts";

const minute = 60_000;

/** Returns a stub pi with the cache-miss extension loaded, and a function that ends an assistant message. */
function load() {
  const stub = stubPi("/");
  cacheMiss(stub.pi);
  const respond = (input: number, cacheRead: number, cacheWrite: number, timestamp: number) =>
    stub.emit("message_end", { message: { role: "assistant", model: "m", usage: { input, cacheRead, cacheWrite }, timestamp } });
  return { ...stub, respond };
}

describe("cache-miss", () => {
  test("a hit reads the whole previous prompt", async () => {
    const { notes, respond } = load();
    await respond(2, 0, 12884, 0);
    await respond(2, 12884, 7444, minute);
    await respond(2, 20328, 15688, 2 * minute);
    assert.deepEqual(notes, []);
  });
  test("a miss within the TTL", async () => {
    const { notes, respond } = load();
    await respond(2, 72323, 5348, 0);
    await respond(2, 1757, 88373, minute);
    assert.equal(notes.length, 1);
    assert.match(notes[0], /1757 of 77671/);
  });
  test("a read one token short of the previous cache", async () => {
    const { notes, respond } = load();
    await respond(2, 72323, 5348, 0);
    await respond(2, 77670, 900, minute);
    assert.equal(notes.length, 1);
  });
  test("a miss after more than an hour idle", async () => {
    const { notes, respond } = load();
    await respond(2, 72323, 5348, 0);
    await respond(2, 1757, 88373, 74 * minute);
    assert.deepEqual(notes, []);
  });
  test("a provider that does not cache", async () => {
    const { notes, respond } = load();
    await respond(5000, 0, 0, 0);
    await respond(6000, 0, 0, minute);
    assert.deepEqual(notes, []);
  });
  test("a response with zero usage", async () => {
    const { notes, respond } = load();
    await respond(2, 1000, 500, 0);
    await respond(0, 0, 0, minute);
    await respond(2, 1502, 100, 2 * minute);
    assert.deepEqual(notes, []);
  });
  for (const event of ["session_compact", "session_tree", "model_select", "thinking_level_select"])
    test(`no comparison across ${event}`, async () => {
      const { notes, respond, emit } = load();
      await respond(2, 72323, 5348, 0);
      await emit(event, {});
      await respond(2, 1757, 30000, minute);
      assert.deepEqual(notes, []);
    });
  test("user and tool-result messages", async () => {
    const { notes, respond, emit } = load();
    await respond(2, 1000, 500, 0);
    await emit("message_end", { message: { role: "user", content: "x", timestamp: minute } });
    await respond(2, 1502, 100, 2 * minute);
    assert.deepEqual(notes, []);
  });
});
