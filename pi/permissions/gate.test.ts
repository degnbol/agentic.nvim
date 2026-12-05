import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { ExtensionAPI, ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import { GATE_CHANNEL, GATED, type GateCheck, registerGate } from "./gate.ts";
import { stubPi } from "../test/stub-pi.ts";

/**
 * Registers one gate on a stub pi.
 *
 * Args:
 *     result: Returns the gate's result.
 *
 * Returns:
 *     The stub; `check`, which emits a check of a call id and returns the
 *     thunks; `call`, which runs the `tool_call` handlers on a bash call id;
 *     `runs`, which returns the number of gate runs.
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
    assert.deepEqual(await call("a"), { block: true, reason: "no" });
    assert.equal(runs(), 1);
  });

  test("a block reaches the check", async () => {
    const { check } = load(() => ({ block: true, reason: "no" }));
    const gates = check("a");
    assert.equal(gates.length, 1);
    assert.deepEqual(await gates[0](), { block: true, reason: "no" });
  });

  test("a synchronous throw rejects the thunk and does not run again", async () => {
    const { check, call, runs } = load(() => {
      throw new Error("broken");
    });
    await assert.rejects(check("a")[0](), /broken/);
    await assert.rejects(call("a"), /broken/);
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
