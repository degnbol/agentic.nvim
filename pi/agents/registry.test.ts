import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import * as registry from "./registry.ts";
import type { AgentAPI } from "./registry.ts";

type Entry = { customType: string; data: unknown };

function stubAgent(entries: Entry[] = []): AgentAPI {
  return {
    sendMessage: () => {},
    appendEntry: (customType, data) => {
      entries.push({ customType, data });
    },
  };
}

afterEach(() => {
  for (const id of ["a", "b", "c"]) registry.unregister(id);
});

test("root follows the parent chain to its top", () => {
  registry.register("a", stubAgent());
  registry.register("b", stubAgent());
  registry.register("c", stubAgent());
  assert.ok(registry.setParent("b", "a"));
  assert.ok(registry.setParent("c", "b"));
  assert.equal(registry.root("c"), "a");
  assert.equal(registry.root("a"), "a");
});

test("setParent on an unknown agent fails", () => {
  assert.equal(registry.setParent("b", "a"), false);
});

test("appendToRoot writes to the root's session only", () => {
  const rootEntries: Entry[] = [];
  const childEntries: Entry[] = [];
  registry.register("a", stubAgent(rootEntries));
  registry.register("b", stubAgent(childEntries));
  registry.setParent("b", "a");
  registry.appendToRoot("b", "agent-spawned", { id: "c" });
  assert.deepEqual(rootEntries, [{ customType: "agent-spawned", data: { id: "c" } }]);
  assert.deepEqual(childEntries, []);
});

test("appendToRoot from an unknown agent writes nothing", () => {
  const entries: Entry[] = [];
  registry.register("a", stubAgent(entries));
  registry.appendToRoot("b", "agent-error", {});
  assert.deepEqual(entries, []);
});
