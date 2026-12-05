// Keys that a tool call claims in the active context of a pi session. A claim
// is a custom entry, so it lives as long as the entry is in the context: a
// branch change or a compaction that drops the entry drops the claim.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

interface Claim {
  key: string;
  toolCallId: string;
}

/**
 * Claims `key` for the tool call `toolCallId`. The entry is written at once,
 * so a later call in the same assistant message sees it.
 *
 * Args:
 *     pi: The extension API.
 *     type: The custom entry type, which separates the claims of callers.
 *     key: The claimed key.
 *     toolCallId: The id of the tool call that claims `key`.
 */
export function claim(pi: ExtensionAPI, type: string, key: string, toolCallId: string): void {
  pi.appendEntry<Claim>(type, { key, toolCallId });
}

/**
 * Returns the tool call that claimed `key` in the active context.
 *
 * Args:
 *     ctx: The handler context.
 *     type: The custom entry type of the claims.
 *     key: The claimed key.
 *
 * Returns:
 *     The id of the claiming tool call, or undefined when no entry in the
 *     active context claims `key`.
 */
export function claimOf(ctx: ExtensionContext, type: string, key: string): string | undefined {
  for (const entry of ctx.sessionManager.buildContextEntries()) {
    if (entry.type !== "custom" || entry.customType !== type) continue;
    const data = entry.data as Claim | undefined;
    if (data?.key === key) return data.toolCallId;
  }
  return undefined;
}

/**
 * Whether the tool calls `a` and `b` are in the same assistant message of the
 * active context.
 *
 * Args:
 *     ctx: The handler context.
 *     a: A tool call id.
 *     b: A tool call id.
 */
export function sameMessage(ctx: ExtensionContext, a: string, b: string): boolean {
  return ctx.sessionManager.buildContextEntries().some((entry) => {
    if (entry.type !== "message" || entry.message.role !== "assistant") return false;
    const ids = entry.message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []));
    return ids.includes(a) && ids.includes(b);
  });
}
