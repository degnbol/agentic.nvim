// Tool events, and their replay from the entries of a session branch.
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/**
 * The start or end of a tool call that the model made. Excludes calls made by
 * another tool.
 */
export type ToolEvent = {
  phase: "start" | "end";
  toolCallId: string;
  toolName: string;
  /** The arguments of the call; set at start. */
  args?: unknown;
  /** Whether the call failed; set at end. */
  isError?: boolean;
};

/**
 * The tool events recorded in session entries.
 * @param entries Session entries, root first.
 * @returns A start event per toolCall block of an assistant message and an
 *   end event per toolResult message, in entry order.
 */
export function toolEvents(entries: SessionEntry[]): ToolEvent[] {
  const events: ToolEvent[] = [];
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (!("role" in message)) continue;
    if (message.role === "assistant") {
      for (const block of message.content) {
        if (block.type !== "toolCall") continue;
        events.push({ phase: "start", toolCallId: block.id, toolName: block.name, args: block.arguments });
      }
    } else if (message.role === "toolResult") {
      events.push({
        phase: "end",
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        isError: message.isError,
      });
    }
  }
  return events;
}
