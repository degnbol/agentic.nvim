// Messages for session files that tests write with pi's SessionManager.
import type { Message } from "@earendil-works/pi-ai";

type Block = { type: "text"; text: string } | { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };

/** Returns a user message of `text`. */
export function user(text: string): Message {
  return { role: "user", content: [{ type: "text", text }], timestamp: 0 };
}

/** Returns an assistant message of model `test/model` with `content`. */
export function assistant(...content: Block[]): Message {
  return {
    role: "assistant",
    content,
    api: "anthropic-messages",
    provider: "test",
    model: "model",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: content.some((b) => b.type === "toolCall") ? "toolUse" : "stop",
    timestamp: 0,
  } as Message;
}

/** Returns a tool call block. */
export function toolCall(id: string, name: string, args: Record<string, unknown>): Block {
  return { type: "toolCall", id, name, arguments: args };
}

/** Returns the result message of tool call `id`, with the text `text`. */
export function toolResult(id: string, name: string, isError = false, text = "ok"): Message {
  return { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }], isError, timestamp: 0 } as Message;
}
