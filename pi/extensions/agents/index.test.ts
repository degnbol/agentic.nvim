import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { makeRepo } from "../../test/git-fixture.ts";
import { stubPi } from "../../test/stub-pi.ts";
import { send, serve } from "../../lib/socket.ts";
import { agentsDir, type Entry, entryPath, socketPath, writeEntry } from "./directory.ts";
import agents from "./index.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "agents-")));
process.env.XDG_STATE_HOME = join(tmp, "state");
const repo = join(tmp, "repo");
const other = join(tmp, "other");
makeRepo(repo);
makeRepo(other);
const dir = agentsDir();

/** Peers with live pids that are not this process: the parent, and pid 1. */
const peers: Entry[] = [
  { id: "peer-same", cwd: repo, root: repo, main: repo, state: "busy", host: "tui", pid: process.ppid, started: 0, active: 0 },
  { id: "peer-other", cwd: other, root: other, main: other, state: "idle", host: "tui", pid: 1, started: 0, active: 0 },
];
const servers: Server[] = [];
/** The messages the peers received. */
const received: unknown[] = [];

before(async () => {
  for (const peer of peers) {
    await writeEntry(dir, peer);
    servers.push(await serve(socketPath(dir, peer.pid), (message) => received.push(message)));
  }
});
after(() => {
  for (const server of servers) server.close();
  rmSync(tmp, { recursive: true });
});

/** Returns a started stub pi with the extension loaded, in `repo`. */
async function load(flags: Record<string, string> = {}) {
  const stub = stubPi(repo);
  for (const [name, value] of Object.entries(flags)) stub.flags.set(name, value);
  agents(stub.pi);
  await stub.emit("session_start", { reason: "startup" });
  return stub;
}

type Result = { message?: { customType: string; content: string } } | undefined;

describe("agent-peers", () => {
  test("lists the live agents of the same repository at the first prompt", async () => {
    const stub = await load();
    try {
      const result = (await stub.emit("before_agent_start", { prompt: "go" })) as Result;
      assert.equal(result?.message?.customType, "agent-peers");
      assert.match(result!.message!.content, /peer-same/);
      assert.doesNotMatch(result!.message!.content, /peer-other/);
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });

  test("none after the first user entry", async () => {
    const stub = await load();
    try {
      stub.entries.push({ type: "message", message: { role: "user", content: "earlier" } });
      assert.equal(await stub.emit("before_agent_start", { prompt: "go" }), undefined);
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });

  test("none when the branch holds one", async () => {
    const stub = await load();
    try {
      stub.entries.push({ type: "custom_message", customType: "agent-peers", content: "x" });
      assert.equal(await stub.emit("before_agent_start", { prompt: "go" }), undefined);
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });

  test("none for a child agent", async () => {
    const stub = await load({ "agent-parent": "p" });
    try {
      assert.equal(await stub.emit("before_agent_start", { prompt: "go" }), undefined);
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });
});

describe("list_agents", () => {
  test("lists the other live agents, own repository first", async () => {
    const stub = await load();
    try {
      const tool = stub.tools.get("list_agents")!;
      const result = await tool.execute("c", {}, undefined, undefined, stub.ctx as never);
      const text = (result.content[0] as { text: string }).text;
      assert.ok(text.indexOf("peer-same") < text.indexOf("peer-other"));
      assert.deepEqual(
        (result.details as Entry[]).map((e) => e.id),
        ["peer-same", "peer-other"],
      );
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });
});

describe("entry", () => {
  test("stays over a session replacement and goes at quit", async () => {
    const stub = await load();
    assert.equal(existsSync(entryPath(dir, process.pid)), true);
    await stub.emit("session_shutdown", { reason: "new" });
    assert.equal(existsSync(entryPath(dir, process.pid)), true);
    await stub.emit("session_start", { reason: "new" });
    await stub.emit("session_shutdown", { reason: "quit" });
    assert.equal(existsSync(entryPath(dir, process.pid)), false);
  });
});

describe("send_message", () => {
  test("sends a note with the sender's id and cwd to the agent's socket", async () => {
    const stub = await load();
    try {
      const tool = stub.tools.get("send_message")!;
      await tool.execute("c", { to: "peer-same", text: "hi", deliver_as: "steer" }, undefined, undefined, stub.ctx as never);
      const { id, ...rest } = received.at(-1) as { id: unknown };
      assert.equal(typeof id, "string");
      assert.deepEqual(rest, { kind: "note", senderPid: process.pid, text: "hi", from: "stub-session", cwd: repo, deliverAs: "steer" });
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });

  test("fails for an agent that is not live", async () => {
    const stub = await load();
    try {
      const tool = stub.tools.get("send_message")!;
      await assert.rejects(tool.execute("c", { to: "gone", text: "hi" }, undefined, undefined, stub.ctx as never), /gone/);
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });
});

/** Waits up to a second for `done`. */
async function until(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await sleep(10);
}

describe("receipts", () => {
  /** The peer whose socket stands in for a note's sender. */
  const sender = peers[0]!;
  const own = socketPath(dir, process.pid);
  const note = (id: string) => ({ kind: "note", id, senderPid: sender.pid, text: "hi", from: sender.id });

  test("a note that the session holds at a session switch is dropped, with the reason", async () => {
    const stub = await load();
    try {
      await send(own, note("n-drop"), 1000);
      await stub.emit("session_before_switch", { reason: "new" });
      assert.deepEqual(received.at(-1), { kind: "receipt", id: "n-drop", outcome: "dropped", reason: "the agent started a new session" });
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });

  test("a note that the session holds at a reload is dropped", async () => {
    const stub = await load();
    await send(own, note("n-reload"), 1000);
    await stub.emit("session_shutdown", { reason: "reload" });
    assert.deepEqual(received.at(-1), { kind: "receipt", id: "n-reload", outcome: "dropped", reason: "the agent's pi reloaded" });
  });

  test("a note the agent takes gets a taken receipt", async () => {
    const stub = await load();
    try {
      await send(own, note("n-take"), 1000);
      const message = stub.sent.at(-1)!;
      await stub.emit("message_end", { message: { role: "custom", ...message } });
      await until(() => (received.at(-1) as { id?: string }).id === "n-take");
      assert.deepEqual(received.at(-1), { kind: "receipt", id: "n-take", outcome: "taken" });
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });

  test("a dropped receipt tells the sender's agent; a taken one tells nothing", async () => {
    const stub = await load();
    try {
      const tool = stub.tools.get("send_message")!;
      for (const outcome of ["taken", "dropped"]) {
        await tool.execute("c", { to: "peer-same", text: `to ${outcome}` }, undefined, undefined, stub.ctx as never);
        const { id } = received.at(-1) as { id: string };
        await send(own, { kind: "receipt", id, outcome, reason: "the agent started a new session" }, 1000);
      }
      assert.deepEqual(
        stub.sent.map((m) => [m.customType, m.content]),
        [["agent-undelivered", "Message to agent peer-same not delivered: the agent started a new session.\n\nto dropped"]],
      );
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });

  test("a completed run goes on with a held note", async () => {
    const stub = await load();
    try {
      await stub.emit("agent_start", {});
      await send(own, note("n-held"), 1000);
      assert.equal(stub.sent.length, 0);
      await stub.emit("agent_before_settle", { outcome: "completed" });
      assert.equal(stub.sent.at(-1)?.customType, "agent-message");
    } finally {
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });

  test("a note to an agent whose process ended is reported lost once", async () => {
    const child = spawn("sleep", ["60"]);
    const pid = child.pid!;
    await writeEntry(dir, { id: "peer-dying", cwd: repo, state: "idle", host: "tui", pid, started: 0, active: 0 });
    const server = await serve(socketPath(dir, pid), () => {});
    const stub = await load();
    try {
      const tool = stub.tools.get("send_message")!;
      await tool.execute("c", { to: "peer-dying", text: "hi" }, undefined, undefined, stub.ctx as never);
      await new Promise((done) => {
        child.once("exit", done);
        child.kill();
      });
      await stub.emit("agent_settled", { aborted: false });
      await stub.emit("agent_settled", { aborted: false });
      assert.deepEqual(
        stub.sent.map((m) => [m.customType, m.content]),
        [["agent-undelivered", "Message to agent peer-dying not delivered: the agent's process ended.\n\nhi"]],
      );
    } finally {
      server.close();
      await stub.emit("session_shutdown", { reason: "quit" });
    }
  });
});
