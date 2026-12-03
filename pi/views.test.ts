import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import register from "./views.ts";
import { type Delta, encode } from "./views/protocol.ts";
import { type ToolEvent, toolEvents } from "./views/replay.ts";
import { OpenViews } from "./views/state.ts";

/** A branch with an assistant message that calls bash and read, and their results; read fails. */
const BRANCH = [
  { type: "message", message: { role: "user", content: "go" } },
  {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "ok" },
        { type: "toolCall", id: "b1", name: "bash", arguments: { command: "ls" } },
        { type: "toolCall", id: "r1", name: "read", arguments: { path: "x" } },
      ],
    },
  },
  { type: "message", message: { role: "toolResult", toolCallId: "b1", toolName: "bash", isError: false } },
  { type: "custom", customType: "other", data: {} },
  { type: "message", message: { role: "toolResult", toolCallId: "r1", toolName: "read", isError: true } },
] as unknown as SessionEntry[];

const start = (toolCallId: string, toolName: string): ToolEvent => ({ phase: "start", toolCallId, toolName });
const end = (toolCallId: string, toolName: string, isError: boolean): ToolEvent => ({
  phase: "end",
  toolCallId,
  toolName,
  isError,
});

test("encode writes one JSON line per delta", () => {
  const deltas: Delta[] = [
    { type: "reset" },
    { type: "add", toolCallId: "a" },
    { type: "row", key: "k", value: { n: [1, null] } },
  ];
  assert.deepEqual(
    encode(deltas).map((line) => JSON.parse(line)),
    deltas,
  );
  assert.ok(encode(deltas).every((line) => !line.includes("\n")));
});

test("toolEvents reads starts from toolCall blocks and ends from toolResult messages", () => {
  assert.deepEqual(toolEvents(BRANCH), [
    { phase: "start", toolCallId: "b1", toolName: "bash", args: { command: "ls" } },
    { phase: "start", toolCallId: "r1", toolName: "read", args: { path: "x" } },
    { phase: "end", toolCallId: "b1", toolName: "bash", isError: false },
    { phase: "end", toolCallId: "r1", toolName: "read", isError: true },
  ]);
});

test("tool:<name> adds its calls at start", () => {
  const views = new OpenViews();
  assert.deepEqual(views.open("tool:bash", toolEvents(BRANCH)), [
    { type: "reset" },
    { type: "add", toolCallId: "b1" },
  ]);
  assert.deepEqual(views.apply(start("r2", "read")), new Map());
  assert.deepEqual(views.apply(start("b2", "bash")), new Map([["tool:bash", [{ type: "add", toolCallId: "b2" }]]]));
  assert.deepEqual(views.apply(end("b2", "bash", true)), new Map());
});

test("failed adds a call at end when it failed", () => {
  const views = new OpenViews();
  assert.deepEqual(views.open("failed", toolEvents(BRANCH)), [
    { type: "reset" },
    { type: "add", toolCallId: "r1" },
  ]);
  assert.deepEqual(views.apply(start("b2", "bash")), new Map());
  assert.deepEqual(views.apply(end("b2", "bash", false)), new Map());
  assert.deepEqual(views.apply(end("b3", "bash", true)), new Map([["failed", [{ type: "add", toolCallId: "b3" }]]]));
});

test("a call replayed by open and then seen live adds once", () => {
  const views = new OpenViews();
  views.open("tool:bash", [start("b1", "bash")]);
  assert.deepEqual(views.apply(start("b1", "bash")), new Map());
});

test("an unknown id does not open, and close is false when not open", () => {
  const views = new OpenViews();
  assert.equal(views.open("nope", []), undefined);
  assert.equal(views.close("tool:bash"), false);
  views.open("tool:bash", []);
  assert.equal(views.close("tool:bash"), true);
  assert.deepEqual(views.apply(start("b1", "bash")), new Map());
});

type Widget = [key: string, lines: string[] | undefined];

/**
 * Registers the extension with a fake pi and context. Returns functions that
 * run its `/view` command and its event handlers, the setWidget and notify
 * calls, and the branch, which a test may change.
 */
function registered() {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => void>();
  let command: ((args: string, ctx: unknown) => Promise<void>) | undefined;
  const widgets: Widget[] = [];
  const notes: string[] = [];
  const state = { branch: BRANCH };
  const ctx = {
    ui: {
      setWidget: (key: string, lines: string[] | undefined) => widgets.push([key, lines]),
      notify: (message: string) => notes.push(message),
    },
    sessionManager: { getBranch: () => state.branch },
  };
  const pi = {
    on: (event: string, fn: (event: unknown, ctx: unknown) => void) => handlers.set(event, fn),
    registerCommand: (name: string, options: { handler: typeof command }) => {
      assert.equal(name, "view");
      command = options.handler;
    },
  };
  register(pi as unknown as ExtensionAPI);
  return {
    view: (args: string) => command!(args, ctx),
    emit: (event: string, payload: unknown) => handlers.get(event)!(payload, ctx),
    widgets,
    notes,
    state,
  };
}

const lines = (...deltas: Delta[]) => encode(deltas);

test("open pushes the earlier calls, then each new call at its start", async () => {
  const ext = registered();
  await ext.view("open tool:bash");
  ext.emit("tool_execution_start", { toolCallId: "r2", toolName: "read", args: {} });
  ext.emit("tool_execution_start", { toolCallId: "b2", toolName: "bash", args: {} });
  ext.emit("tool_execution_end", { toolCallId: "b2", toolName: "bash", result: {}, isError: false });
  assert.deepEqual(ext.widgets, [
    ["agentic-view:tool:bash", lines({ type: "reset" }, { type: "add", toolCallId: "b1" })],
    ["agentic-view:tool:bash", lines({ type: "add", toolCallId: "b2" })],
  ]);
});

test("nested calls are skipped", async () => {
  const ext = registered();
  await ext.view("open tool:bash");
  ext.emit("tool_execution_start", { toolCallId: "n1", toolName: "bash", args: {}, parentToolCallId: "c1" });
  assert.equal(ext.widgets.length, 1);
});

test("close clears the widget once; unknown ids and bad arguments notify", async () => {
  const ext = registered();
  await ext.view("open failed");
  await ext.view("close failed");
  await ext.view("close failed");
  assert.deepEqual(ext.widgets.slice(1), [["agentic-view:failed", undefined]]);
  await ext.view("open nope");
  await ext.view("show failed");
  await ext.view("open");
  assert.deepEqual(ext.notes, ["Unknown view: nope", "Usage: /view open|close <id>", "Usage: /view open|close <id>"]);
  assert.equal(ext.widgets.length, 2);
});

test("open replays end events whose toolResult is not saved yet, until turn_end", async () => {
  const ext = registered();
  ext.state.branch = BRANCH.slice(0, 2);
  ext.emit("tool_execution_end", { toolCallId: "r1", toolName: "read", result: {}, isError: true });
  await ext.view("open failed");
  ext.state.branch = BRANCH;
  await ext.view("open failed");
  ext.emit("turn_end", {});
  ext.state.branch = BRANCH.slice(0, 2);
  await ext.view("open failed");
  const added = lines({ type: "reset" }, { type: "add", toolCallId: "r1" });
  assert.deepEqual(ext.widgets, [
    ["agentic-view:failed", added],
    ["agentic-view:failed", added],
    ["agentic-view:failed", lines({ type: "reset" })],
  ]);
});

test("session_tree resets each open view from the new branch", async () => {
  const ext = registered();
  await ext.view("open tool:bash");
  await ext.view("open failed");
  ext.state.branch = BRANCH.slice(0, 2);
  ext.emit("session_tree", { type: "session_tree", newLeafId: null, oldLeafId: null });
  assert.deepEqual(ext.widgets.slice(2), [
    ["agentic-view:tool:bash", lines({ type: "reset" }, { type: "add", toolCallId: "b1" })],
    ["agentic-view:failed", lines({ type: "reset" })],
  ]);
});
