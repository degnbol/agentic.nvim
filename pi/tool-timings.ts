// pi extension loaded by agentic.nvim (`pi --extension`). After a turn with
// tool calls, it tells the agent the run time of each call that ran at least
// the `duration` of the inject flag, in milliseconds (`pi.inject` in
// agentic.nvim's config). The report is a hidden custom message after the
// tool results. A turn with tool calls is always followed by a request, so
// the model reads the report in that request. The run time is pi's `durationMs`, the time of the
// tool's `execute`.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, TurnEndEvent } from "@earendil-works/pi-coding-agent";
import { codeSpan } from "./lib/code-span.ts";
import { formatMs } from "./lib/duration.ts";

/** The flag that holds the JSON of agentic.nvim's `pi.inject` config. */
export const INJECT_FLAG = "agentic-inject";

/** The custom message type of the report. */
const TIMINGS_TYPE = "agentic-tool-timings";

/** The width that a call's argument is cut to. */
const ARGUMENT_WIDTH = 80;

/**
 * Returns the shortest run time that is reported.
 *
 * @param flag The value of the inject flag.
 *
 * @returns Milliseconds, or undefined when no run time is reported.
 *
 * @throws {SyntaxError} When `flag` is a string that is not JSON.
 */
function threshold(flag: unknown): number | undefined {
  if (typeof flag !== "string") return undefined;
  const { duration } = JSON.parse(flag) as { duration?: unknown };
  return typeof duration === "number" ? duration : undefined;
}

/**
 * Returns the first line of a call's command or path, cut to
 * `ARGUMENT_WIDTH` characters with the cut marked by `…`.
 *
 * @param args The call's arguments.
 *
 * @returns The line, or an empty string when the call has neither.
 */
function argument(args: Record<string, unknown> | undefined): string {
  const value = args?.command ?? args?.path;
  const line = typeof value === "string" ? (value.split("\n")[0] ?? "") : "";
  const chars = [...line];
  return chars.length > ARGUMENT_WIDTH ? `${chars.slice(0, ARGUMENT_WIDTH - 1).join("")}…` : line;
}

/**
 * Returns the report of the calls of a turn that ran at least `minMs`.
 *
 * @param results The turn's tool results.
 * @param content The content of the turn's assistant message, which holds the calls.
 * @param minMs The shortest run time that is reported, in milliseconds.
 *
 * @returns The `<tool_timings>` text, longest call first, or undefined when no call qualifies.
 */
export function timingsText(results: TurnEndEvent["toolResults"], content: AssistantMessage["content"], minMs: number): string | undefined {
  const slow = results
    .filter((result) => result.durationMs !== undefined && result.durationMs >= minMs)
    .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0));
  if (slow.length === 0) return undefined;
  const calls = new Map<string, Record<string, unknown>>();
  for (const block of content) {
    if (block.type === "toolCall") calls.set(block.id, block.arguments);
  }
  const lines = slow.map((result) => {
    const arg = argument(calls.get(result.toolCallId));
    const status = result.isError ? "failed" : "completed";
    return `- ${result.toolCallId} ${result.toolName}${arg ? ` ${codeSpan(arg)}` : ""}: ${formatMs(result.durationMs ?? 0)}, ${status}`;
  });
  return [
    "<tool_timings>",
    `Run time of your tool calls in the last turn that took ${formatMs(minMs)} or longer:`,
    ...lines,
    "</tool_timings>",
  ].join("\n");
}

export default function (pi: ExtensionAPI) {
  pi.registerFlag(INJECT_FLAG, { description: "agentic.nvim's `pi.inject` config, as JSON.", type: "string" });

  // Flags are unset while the factory runs.
  let minMs: number | undefined | null = null;
  pi.on("turn_end", (event) => {
    if (minMs === null) minMs = threshold(pi.getFlag(INJECT_FLAG));
    if (minMs === undefined || event.message.role !== "assistant") return;
    const text = timingsText(event.toolResults, event.message.content, minMs);
    if (text === undefined) return;
    return { entries: [...event.entries, { type: "custom_message", customType: TIMINGS_TYPE, content: text, display: false }] };
  });
}
