import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { stubPi } from "../../test/stub-pi.ts";
import { extraUsageState } from "./detect.ts";
import extraUsage from "./index.ts";
import { readBlock, writeBlock } from "./state.ts";

const tmp = mkdtempSync(join(tmpdir(), "extra-usage-"));
after(() => rmSync(tmp, { recursive: true }));
process.env.XDG_STATE_HOME = tmp;
beforeEach(() => rmSync(join(tmp, "pi"), { recursive: true, force: true }));

const prefix = "anthropic-ratelimit-unified";
/** Unified rate-limit headers from `fields`, keyed by the part after the prefix. */
const unified = (fields: Record<string, string>) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [`${prefix}-${k}`, v]));
/** A reset time 1 h from now, in Unix seconds as the headers have it. */
const resetS = Math.floor(Date.now() / 1000) + 3600;

/** Returns a stub pi with the extension loaded and a model of `provider`. */
function load(provider = "claude-bridge") {
  const stub = stubPi("/");
  const editor: string[] = [];
  Object.assign(stub.ctx, { model: { provider } });
  Object.assign(stub.ctx.ui, { setEditorText: (text: string) => editor.push(text) });
  extraUsage(stub.pi);
  const respond = (fields: Record<string, string>) => stub.emit("after_provider_response", { status: 200, headers: unified(fields) });
  const command = (args: string) => stub.commands.get("extra-usage")!.handler(args, stub.ctx as never);
  return { ...stub, editor, respond, command };
}

describe("extraUsageState", () => {
  const cases: [string, Record<string, string>, boolean][] = [
    ["rejected, overage allowed", { status: "rejected", "overage-status": "allowed" }, true],
    ["rejected, overage allowed_warning", { status: "rejected", "overage-status": "allowed_warning" }, true],
    ["rejected, overage rejected", { status: "rejected", "overage-status": "rejected" }, false],
    ["allowed_warning for the overage window", { status: "allowed_warning", "representative-claim": "overage" }, false],
    ["7d at 1.0", { status: "allowed", "7d-utilization": "1" }, true],
    ["7d at 0.99", { status: "allowed", "7d-utilization": "0.99" }, false],
    ["5h above 1.0", { status: "allowed_warning", "5h-utilization": "1.02" }, true],
  ];
  for (const [name, fields, block] of cases)
    test(name, () => {
      const state = extraUsageState(unified(fields));
      assert.equal(state?.overageServed || state?.windowFull, block);
    });
  test("a full window with Extra Usage rejected", () => {
    const state = extraUsageState(unified({ status: "rejected", "overage-status": "rejected", "7d-utilization": "1" }));
    assert.equal(state?.overageServed || state?.windowFull, false);
  });

  test("no unified status header", () => assert.equal(extraUsageState({ "content-type": "text/event-stream" }), undefined));
  test("the reset of the full window", () => {
    const state = extraUsageState(unified({ status: "allowed", reset: "100", "7d-utilization": "1", "7d-reset": "200", "5h-utilization": "0.5", "5h-reset": "50" }));
    assert.equal(state?.resetsAtMs, 200_000);
  });
});

describe("state", () => {
  test("a shorter block does not shorten a longer one", async () => {
    await writeBlock(resetS * 1000 + 2000);
    await writeBlock(resetS * 1000 + 1000);
    assert.equal(readBlock(0)?.untilMs, resetS * 1000 + 2000);
  });
  test("an expired block is ignored", async () => {
    await writeBlock(1000);
    assert.equal(readBlock(1000), undefined);
  });
});

describe("extra-usage", () => {
  test("a rejected window served from Extra Usage aborts and blocks", async () => {
    const { respond, aborts, notes } = load();
    await respond({ status: "rejected", "overage-status": "allowed", reset: String(resetS) });
    assert.equal(aborts(), 1);
    assert.equal(notes.length, 1);
    assert.equal(readBlock(Date.now())?.untilMs, resetS * 1000);
  });
  test("high credit use with the plan allowed does not block", async () => {
    const { respond, aborts, notes } = load();
    await respond({ status: "allowed_warning", "representative-claim": "overage", "5h-utilization": "0.4" });
    assert.equal(aborts(), 0);
    assert.deepEqual(notes, []);
    assert.equal(readBlock(Date.now()), undefined);
  });
  test("overage-in-use alone notifies once and does not block", async () => {
    const { respond, aborts, notes } = load();
    await respond({ status: "allowed", "overage-in-use": "true" });
    await respond({ status: "allowed", "overage-in-use": "true" });
    assert.equal(aborts(), 0);
    assert.equal(notes.length, 1);
    assert.equal(readBlock(Date.now()), undefined);
  });
  test("a block from another process stops prompts and turns", async () => {
    const { emit, aborts, editor } = load();
    await writeBlock(resetS * 1000);
    assert.deepEqual(await emit("input", { text: "hi", source: "interactive" }), { action: "handled" });
    assert.deepEqual(editor, ["hi"]);
    await emit("turn_start", { turnIndex: 0, timestamp: Date.now() });
    assert.equal(aborts(), 1);
  });
  test("a block does not stop models of other providers", async () => {
    const { emit, aborts } = load("openai");
    await writeBlock(resetS * 1000);
    assert.equal(await emit("input", { text: "hi", source: "interactive" }), undefined);
    await emit("turn_start", { turnIndex: 0, timestamp: Date.now() });
    assert.equal(aborts(), 0);
  });
  test("anthropic provider: a full window keeps the plan-paid response and stops the next turn", async () => {
    const { respond, emit, aborts } = load("anthropic");
    await respond({ status: "allowed", "7d-utilization": "1", "7d-reset": String(resetS) });
    assert.equal(aborts(), 0);
    await emit("turn_start", { turnIndex: 1, timestamp: Date.now() });
    assert.equal(aborts(), 1);
  });
  test("allow lifts the block in every process until a longer block", async () => {
    const { command, emit } = load();
    const other = load();
    await writeBlock(resetS * 1000);
    await command("allow");
    assert.equal(await other.emit("input", { text: "hi", source: "interactive" }), undefined);
    await other.respond({ status: "rejected", "overage-status": "allowed", reset: String(resetS) });
    assert.equal(other.aborts(), 0);
    await writeBlock((resetS + 1) * 1000);
    assert.deepEqual(await emit("input", { text: "hi", source: "interactive" }), { action: "handled" });
  });
  test("clear removes the block", async () => {
    const { command, emit } = load();
    await writeBlock(resetS * 1000);
    await command("clear");
    assert.equal(await emit("input", { text: "hi", source: "interactive" }), undefined);
  });
});
