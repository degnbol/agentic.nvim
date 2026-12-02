import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ExtensionAPI, ToolCallEventResult } from "@earendil-works/pi-coding-agent";
// Not in the package's exports: pi's event bus, which does not await listeners.
import { createEventBus } from "./node_modules/@earendil-works/pi-coding-agent/dist/core/event-bus.js";
import register, { GATE_CHANNEL, type GateCheck } from "./agentic.ts";

type Handler = (event: unknown, ctx: unknown) => Promise<ToolCallEventResult | undefined>;

/**
 * Registers the extension on a stub pi with pi's event bus.
 *
 * Returns:
 *     `events`, the bus; `call`, which runs the `tool_call` handler on a bash
 *     call and returns its result; `selects`, the titles of the select dialogs;
 *     `gate`, which adds a listener that pushes one thunk.
 */
function load() {
  const events = createEventBus();
  const handlers = new Map<string, Handler>();
  register({ events, on: (name: string, handler: Handler) => handlers.set(name, handler) } as unknown as ExtensionAPI);
  const selects: string[] = [];
  const ctx = {
    cwd: "/repo",
    ui: {
      select: async (title: string) => {
        selects.push(title);
        return "allow_once";
      },
    },
  };
  const call = () => handlers.get("tool_call")!({ type: "tool_call", toolName: "bash", toolCallId: "c", input: { command: "ls" } }, ctx);
  /**
   * Adds a `gate:check` listener that pushes one thunk.
   *
   * Args:
   *     name: The name that the thunk appends to `runs` when it runs.
   *     result: Returns the thunk's result.
   *     runs: The names of the thunks that ran, in run order.
   */
  function gate(name: string, result: () => ToolCallEventResult | undefined, runs: string[]) {
    events.on(GATE_CHANNEL, (data) => {
      (data as GateCheck).gates.push(async () => {
        runs.push(name);
        return result();
      });
    });
  }
  return { events, call, selects, gate };
}

describe("gate check", () => {
  test("pins the channel name", () => {
    assert.equal(GATE_CHANNEL, "gate:check");
  });

  test("a block opens no select", async () => {
    const { call, selects, gate } = load();
    gate("a", () => ({ block: true, reason: "no" }), []);
    assert.deepEqual(await call(), { block: true, reason: "no" });
    assert.deepEqual(selects, []);
  });

  test("the first block stops later thunks", async () => {
    const { call, gate } = load();
    const runs: string[] = [];
    gate("a", () => undefined, runs);
    gate("b", () => ({ block: true, reason: "b" }), runs);
    gate("c", () => ({ block: true, reason: "c" }), runs);
    assert.deepEqual(await call(), { block: true, reason: "b" });
    assert.deepEqual(runs, ["a", "b"]);
  });

  test("a rejected thunk blocks with its error", async () => {
    const { call, selects, gate } = load();
    gate(
      "a",
      () => {
        throw new Error("broken");
      },
      [],
    );
    assert.deepEqual(await call(), { block: true, reason: "broken" });
    assert.deepEqual(selects, []);
  });

  test("the check carries the call and the context", async () => {
    const { events, call } = load();
    let check: GateCheck | undefined;
    events.on(GATE_CHANNEL, (data) => {
      check = data as GateCheck;
    });
    await call();
    assert.equal(check?.event.toolCallId, "c");
    assert.equal(check?.ctx.cwd, "/repo");
    assert.deepEqual(check?.gates, []);
  });

  test("without a gate, or when no gate blocks, the select opens", async () => {
    const { call, selects, gate } = load();
    assert.equal(await call(), undefined);
    gate("a", () => undefined, []);
    assert.equal(await call(), undefined);
    assert.equal(selects.length, 2);
  });
});
