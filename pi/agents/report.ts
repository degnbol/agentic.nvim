// The report of a child agent's run, from its pi session branch.
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/** Custom message types of the notes that start a run, as a prompt does. */
const NOTE_TYPES = new Set(["agent-message", "agent-report", "agent-undelivered"]);

/**
 * The report text of the run that ends `branch`. The run starts after the
 * last user prompt or agent note. A run whose last assistant message failed
 * reports its error. Else the report is the text of the last assistant
 * message with text; a message with only thinking or tool calls is skipped.
 * @param branch The session entries from the root to the leaf.
 * @returns The trimmed text, or undefined when the run has none.
 */
export function reportText(branch: readonly SessionEntry[]): string | undefined {
  let lastAssistant = true;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]!;
    if (entry.type === "custom_message" && NOTE_TYPES.has(entry.customType)) return undefined;
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") return undefined;
    if (message.role !== "assistant") continue;
    if (lastAssistant && message.stopReason === "error") return message.errorMessage || "The run failed.";
    lastAssistant = false;
    const text = message.content
      .map((c) => (c.type === "text" ? c.text : ""))
      .join("")
      .trim();
    if (text) return text;
  }
  return undefined;
}
