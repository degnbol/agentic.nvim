import assert from "node:assert/strict";
import { test } from "node:test";
import { createBashToolDefinition, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import register from "./bash.ts";

function registeredBash(settings: { shellCommandPrefix?: string }): ToolDefinition {
  let tool: ToolDefinition | undefined;
  const pi = {
    registerTool: (definition: ToolDefinition) => {
      tool = definition;
    },
    getSettings: () => settings,
  };
  register(pi as unknown as ExtensionAPI);
  assert.ok(tool);
  return tool;
}

test("the bash tool takes a description next to the command", () => {
  const tool = registeredBash({});
  assert.equal(tool.name, "bash");
  const schema = tool.parameters as { properties: Record<string, unknown>; required: string[] };
  assert.ok(schema.properties.description);
  assert.deepEqual(schema.required, ["command", "description"]);
});

test("the bash tool keeps the rest of pi's bash tool", () => {
  const { parameters, execute, prepareArguments, ...tool } = registeredBash({});
  const { parameters: _p, execute: _e, prepareArguments: _a, ...builtin } = createBashToolDefinition(process.cwd());
  // Each factory call makes new renderer closures, so functions compare by presence.
  const shape = (o: object) => Object.entries(o).map(([k, v]) => [k, typeof v === "function" ? "function" : v]);
  assert.deepEqual(shape(tool), shape(builtin));
});

test("the bash tool runs the command with the shell settings", async () => {
  const tool = registeredBash({ shellCommandPrefix: "X=prefixed" });
  const ctx = {
    cwd: process.cwd(),
    sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined },
  };
  const result = await tool.execute(
    "c1",
    { command: 'printf "$X"', description: "Print X" },
    undefined,
    undefined,
    ctx as never,
  );
  assert.deepEqual(result.content, [{ type: "text", text: "prefixed" }]);
});
