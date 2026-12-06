import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ExtensionAPI, SessionBoundaryDraft, TurnEndEventResult } from "@earendil-works/pi-coding-agent";
import register, { INJECT_FLAG } from "./tool-timings.ts";

type Handler = (event: object) => TurnEndEventResult | undefined;

/** A tool call of the turn's assistant message and its result. */
type Call = { id: string; name: string; args: object; ms?: number; isError?: boolean };

/**
 * Loads the extension on a stub pi with `flag` as the inject flag, set after
 * the factory runs, as pi does.
 *
 * @param flag The value of the inject flag, if any.
 *
 * @returns A function that runs `turn_end` on a turn of `calls` with `entries` proposed before.
 */
function load(flag: string | undefined) {
  const flags = new Map<string, string>();
  let handler: Handler | undefined;
  const pi = {
    registerFlag: () => {},
    getFlag: (name: string) => flags.get(name),
    on: (event: string, fn: Handler) => {
      if (event === "turn_end") handler = fn;
    },
  };
  register(pi as unknown as ExtensionAPI);
  if (flag !== undefined) flags.set(INJECT_FLAG, flag);
  return (calls: Call[], entries: SessionBoundaryDraft[] = []) =>
    handler?.({
      type: "turn_end",
      message: {
        role: "assistant",
        content: calls.map((c) => ({ type: "toolCall", id: c.id, name: c.name, arguments: c.args })),
      },
      toolResults: calls.map((c) => ({
        role: "toolResult",
        toolCallId: c.id,
        toolName: c.name,
        content: [],
        isError: c.isError ?? false,
        durationMs: c.ms,
      })),
      entries,
    });
}

const ON = JSON.stringify({ duration: 5000 });

/** The content of the one timings entry that `result` appends after `before` entries. */
function timings(result: TurnEndEventResult | undefined, before = 0): string {
  const entries = result?.entries ?? [];
  assert.equal(entries.length, before + 1);
  const entry = entries[before];
  assert.ok(entry?.type === "custom_message");
  assert.equal(entry.display, false);
  return String(entry.content);
}

describe("tool-timings", () => {
  test("lists the calls at or above the threshold, longest first, with their argument", () => {
    const text = timings(
      load(ON)([
        { id: "a", name: "read", args: { path: "/x" }, ms: 5000 },
        { id: "b", name: "bash", args: { command: "sleep 9\necho" }, ms: 9100, isError: true },
        { id: "c", name: "bash", args: { command: "ls" }, ms: 4999 },
        { id: "d", name: "bash", args: { command: "pwd" } },
      ]),
    );
    const lines = text.split("\n").filter((line) => line.startsWith("- "));
    assert.equal(lines.length, 2);
    assert.match(lines[0] ?? "", /^- b bash `sleep 9`: 9\.1 s, failed$/);
    assert.match(lines[1] ?? "", /^- a read `\/x`: 5\.0 s, completed$/);
  });

  test("keeps the entries proposed before", () => {
    const prior: SessionBoundaryDraft = { type: "custom", customType: "x", data: {} };
    const result = load(ON)([{ id: "a", name: "bash", args: { command: "ls" }, ms: 6000 }], [prior]);
    timings(result, 1);
    assert.equal(result?.entries?.[0], prior);
  });

  test("adds nothing when no call qualifies", () => {
    assert.equal(load(ON)([{ id: "a", name: "bash", args: { command: "ls" }, ms: 10 }]), undefined);
  });

  for (const [name, flag] of [
    ["absent", undefined],
    ["an empty object", "{}"],
    ["false", JSON.stringify({ duration: false })],
  ] as const) {
    test(`adds nothing when the flag is ${name}`, () => {
      assert.equal(load(flag)([{ id: "a", name: "bash", args: { command: "ls" }, ms: 60000 }]), undefined);
    });
  }
});
