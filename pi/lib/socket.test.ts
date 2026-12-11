import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { connect } from "node:net";
import { probe, ReplyError, send, serve } from "./socket.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "socket-")));
after(() => rmSync(dir, { recursive: true }));

test("a message arrives and is acknowledged", async () => {
  const got: unknown[] = [];
  const server = await serve(join(dir, "a.sock"), (message) => got.push(message));
  try {
    await send(join(dir, "a.sock"), { text: "hi" }, 1000);
    assert.deepEqual(got, [{ text: "hi" }]);
  } finally {
    server.close();
  }
});

test("a throwing receiver fails the send with its error", async () => {
  const server = await serve(join(dir, "b.sock"), () => {
    throw new Error("bad note");
  });
  try {
    await assert.rejects(send(join(dir, "b.sock"), {}, 1000), (error) => error instanceof ReplyError && error.message === "bad note");
  } finally {
    server.close();
  }
});

test("a probe sends nothing", async () => {
  const got: unknown[] = [];
  const server = await serve(join(dir, "c.sock"), (message) => got.push(message));
  try {
    assert.equal(await probe(join(dir, "c.sock")), true);
    await send(join(dir, "c.sock"), 1, 1000);
    assert.deepEqual(got, [1]);
  } finally {
    server.close();
  }
});

test("a connection gives one message, whatever follows its line", async () => {
  const got: unknown[] = [];
  const path = join(dir, "f.sock");
  const server = await serve(path, (message) => got.push(message));
  try {
    await new Promise<void>((done) => {
      const socket = connect(path, () => socket.write("1\n2\n"));
      socket.on("data", () => socket.write("3\n"));
      socket.on("close", () => done());
    });
    assert.deepEqual(got, [1]);
  } finally {
    server.close();
  }
});

test("a closed socket fails the send and the probe", async () => {
  const path = join(dir, "d.sock");
  const server = await serve(path, () => {});
  await new Promise((done) => server.close(done));
  await assert.rejects(send(path, {}, 1000));
  assert.equal(await probe(path), false);
});

test("a server binds over a file left at its path", async () => {
  const path = join(dir, "e.sock");
  const first = await serve(path, () => {});
  first.unref();
  const second = await serve(path, () => {});
  try {
    assert.equal(await probe(path), true);
  } finally {
    second.close();
    first.close();
  }
});
