import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
// Not in the package's exports: pi's event bus, which does not await listeners.
import { createEventBus } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/event-bus.js";
import { type DeclaredEffect, registerTarget, TARGET_CHANNEL, type TargetQuery } from "./target.ts";

const self = fileURLToPath(import.meta.url);
const get: DeclaredEffect = { kind: "net", mode: "get", host: "example.com" };
const write: DeclaredEffect = { kind: "write", mode: "modify" };

/**
 * Registers a target of the tool `tool` from this file on a stub pi, and emits one query.
 *
 * @param target The target function.
 * @param toolName The tool of the query.
 *
 * @returns The declarations pushed while the emit ran.
 */
function declared(target: () => readonly DeclaredEffect[] | undefined, toolName = "tool"): unknown[] {
  const events = createEventBus();
  registerTarget({ events } as unknown as ExtensionAPI, import.meta.url, "tool", target);
  const query: TargetQuery = { toolName, input: {}, cwd: "/", targets: [] };
  events.emit(TARGET_CHANNEL, query);
  return [...query.targets];
}

test("registerTarget pushes each effect of a call of its tool at once, with the path of its source", () => {
  assert.deepEqual(declared(() => [get, write]), [
    { source: self, target: get },
    { source: self, target: write },
  ]);
});

test("registerTarget pushes nothing for another tool, or effects that are undefined, empty or throw", () => {
  assert.deepEqual(declared(() => [get], "other"), []);
  assert.deepEqual(declared(() => undefined), []);
  assert.deepEqual(declared(() => []), []);
  assert.deepEqual(
    declared(() => {
      throw new Error("x");
    }),
    [],
  );
});
