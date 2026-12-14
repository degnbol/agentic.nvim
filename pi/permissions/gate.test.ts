import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { ExtensionAPI, ToolCallEvent, ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import triggers from "../extensions/triggers/index.ts";
import { GATE_CHANNEL, GATED, type GateCheck, gateBlock, registerGate } from "./gate.ts";
import { stubPi } from "../test/stub-pi.ts";

/**
 * Registers one gate on a stub pi.
 *
 * @param result Returns the gate's result.
 *
 * @returns The stub and three helpers. `check` emits a check of a call id and
 *          returns the thunks. `call` runs the `tool_call` handlers on a bash
 *          call id. `runs` returns the number of gate runs.
 */
function load(result: () => ToolCallEventResult | undefined) {
  const stub = stubPi("/tmp");
  let n_runs = 0;
  registerGate(stub.pi, () => {
    n_runs++;
    return result();
  });
  /** Emits a check of the call `id`, as the emitter does, and returns the thunks. */
  function check(id: string) {
    const payload = { event: { type: "tool_call", toolName: "bash", toolCallId: id, input: {} }, ctx: stub.ctx, gates: [] } as unknown as GateCheck;
    stub.pi.events.emit(GATE_CHANNEL, payload);
    return payload.gates;
  }
  const call = (id: string) => stub.emit("tool_call", { toolName: "bash", toolCallId: id, input: {} });
  return { ...stub, check, call, runs: () => n_runs };
}

describe("registerGate", () => {
  test("pins the channel name", () => {
    assert.equal(GATE_CHANNEL, "gate:check");
  });

  test("a check then the tool call runs the gate once", async () => {
    const { check, call, runs } = load(() => undefined);
    const [thunk] = check("a");
    assert.equal(await thunk(), undefined);
    assert.equal(await call("a"), undefined);
    assert.equal(runs(), 1);
  });

  test("the tool call alone gates", async () => {
    const { call, runs } = load(() => ({ block: true, reason: "no" }));
    const result = (await call("a")) as ToolCallEventResult | undefined;
    assert.equal(result?.block, true);
    assert.match(result?.reason ?? "", /^Not run\b[^\n]*\bbash\b[^\n]*\nno$/);
    assert.equal(runs(), 1);
  });

  test("a block reaches the check without the not-run line", async () => {
    const { check } = load(() => ({ block: true, reason: "no" }));
    const gates = check("a");
    assert.equal(gates.length, 1);
    assert.deepEqual(await gates[0](), { block: true, reason: "no" });
  });

  test("a synchronous throw rejects the thunk, blocks the tool call with its message, and does not run again", async () => {
    const { check, call, runs } = load(() => {
      throw new Error("broken");
    });
    await assert.rejects(check("a")[0](), /broken/);
    const result = (await call("a")) as ToolCallEventResult | undefined;
    assert.equal(result?.block, true);
    assert.match(result?.reason ?? "", /^Not run\b[^\n]*\nbroken$/);
    assert.equal(runs(), 1);
  });

  test("the end of the call drops its run", async () => {
    const { call, emit, runs } = load(() => undefined);
    await call("a");
    await emit("tool_execution_end", { toolCallId: "a" });
    await call("a");
    assert.equal(runs(), 2);
  });
});

describe("gateBlock", () => {
  test("a gate after a block still delivers its guidance once", async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "gate-block-")));
    t.after(() => rmSync(root, { recursive: true }));
    process.env.HOME = root;
    mkdirSync(join(root, ".agents", "docs"), { recursive: true });
    writeFileSync(join(root, ".agents", "docs", "req.md"), "---\ntriggers:\n  paths: ['*.req']\nrequire: edit\ninject: true\n---\nRequired guidance\n");
    const stub = stubPi(root);
    registerGate(stub.pi, () => ({ block: true, reason: "first" }));
    triggers(stub.pi);
    const edit = (id: string) => ({ type: "tool_call", toolName: "edit", toolCallId: id, input: { path: "y.req", edits: [] } }) as ToolCallEvent;
    stub.assistantMessage("c1");
    const block = await gateBlock(stub.pi.events, edit("c1"), stub.ctx);
    assert.match(block?.reason ?? "", /^first\n\nDoc: .*req\.md .*\nRequired guidance/);
    stub.assistantMessage("c2");
    assert.deepEqual(await gateBlock(stub.pi.events, edit("c2"), stub.ctx), { block: true, reason: "first" });
  });
});

describe("extensions", () => {
  const root = join(import.meta.dirname, "..", "extensions");
  const names = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && readdirSync(join(root, entry.name)).includes("index.ts"))
    .map((entry) => entry.name);

  for (const name of names) {
    test(`${name} gates tool calls only through registerGate`, async () => {
      const { default: factory } = (await import(join(root, name, "index.ts"))) as { default: (pi: ExtensionAPI) => unknown };
      const { pi, handlers } = stubPi("/tmp");
      await factory(pi);
      for (const handler of handlers.get("tool_call") ?? []) assert.ok(GATED in handler, `${name} has a tool_call handler that is not a gate`);
    });
  }
});
