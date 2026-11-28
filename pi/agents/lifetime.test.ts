import assert from "node:assert/strict";
import { test } from "node:test";
import { endAgent } from "./lifetime.ts";
import * as registry from "./registry.ts";

test("endAgent unregisters the agent before it disposes what it spawned", async () => {
  registry.register("a", { sendMessage: () => {}, appendEntry: () => {} });
  const registeredAtDispose: boolean[] = [];
  const runtime = {
    dispose: async () => {
      registeredAtDispose.push(registry.get("a") !== undefined);
    },
  };
  await endAgent("a", [runtime, runtime]);
  assert.deepEqual(registeredAtDispose, [false, false]);
});
