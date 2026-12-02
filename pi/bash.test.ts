import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createBashToolDefinition,
  createEventBus,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolCallEvent,
  type ToolCallEventResult,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import register, { sleepBlock } from "./bash.ts";
import { gateBlock } from "./permissions/gate.ts";

function registeredBash(settings: { shellCommandPrefix?: string }): ToolDefinition {
  let tool: ToolDefinition | undefined;
  const pi = {
    registerTool: (definition: ToolDefinition) => {
      tool = definition;
    },
    getSettings: () => settings,
    events: createEventBus(),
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
  assert.deepEqual(schema.required, ["command"]);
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

test("a leading sleep of 25 s or more is blocked, as in Claude Code", () => {
  assert.equal(sleepBlock("sleep 600"), "standalone sleep 600");
  assert.equal(sleepBlock("  sleep 25  "), "standalone sleep 25");
  assert.equal(sleepBlock("sleep 30.5\nls /tmp"), "sleep 30.5 followed by: ls /tmp");
  assert.equal(sleepBlock("sleep 60 && make test"), "sleep 60 followed by: make test");
  assert.equal(sleepBlock("sleep 60; ls"), "sleep 60 followed by: ls");
});

test("a short sleep, a sleep in a loop and a sleep with a unit are not blocked", () => {
  assert.equal(sleepBlock("sleep 24"), undefined);
  assert.equal(sleepBlock("sleep 2; ls"), undefined);
  assert.equal(sleepBlock("until test -f x; do sleep 30; done"), undefined);
  assert.equal(sleepBlock("ls && sleep 600"), undefined);
  assert.equal(sleepBlock("sleep 10m"), undefined);
  assert.equal(sleepBlock("sleep 600 x"), undefined);
});

/**
 * Runs the gates that the bash extension adds for a tool call.
 * @param toolName The tool's name.
 * @param input The tool call's input.
 * @returns The result of the first gate that blocks the call, or undefined
 *   when no gate blocks.
 */
function gateResult(toolName: string, input: Record<string, unknown>): Promise<ToolCallEventResult | undefined> {
  const events = createEventBus();
  register({ registerTool: () => {}, getSettings: () => ({}), events } as unknown as ExtensionAPI);
  const event = { type: "tool_call", toolName, toolCallId: "c1", input } as ToolCallEvent;
  return gateBlock(events, event, {} as ExtensionContext);
}

test("the bash extension blocks a long leading sleep before the permission decision", async () => {
  const result = await gateResult("bash", { command: "sleep 600" });
  assert.equal(result?.block, true);
  assert.match(result?.reason ?? "", /^Blocked: standalone sleep 600\. To wait for a condition, use an until-loop/);
  assert.equal(await gateResult("bash", { command: "sleep 2" }), undefined);
  assert.equal(await gateResult("read", { command: "sleep 600" }), undefined);
});
