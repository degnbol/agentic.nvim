// Keys that a tool call claims in the active context of a pi session. A claim
// is a custom entry, so it lives as long as the entry is in the context: a
// branch change or a compaction that drops the entry drops the claim.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { canonical, toolPath } from "./paths.ts";

interface Claim {
  key: string;
  toolCallId: string;
}

/**
 * Claims `key` for the tool call `toolCallId`. The entry is written at once,
 * so a later call in the same assistant message sees it.
 *
 * @param pi The extension API.
 * @param type The custom entry type, which separates the claims of callers.
 * @param key The claimed key.
 * @param toolCallId The id of the tool call that claims `key`.
 */
export function claim(pi: ExtensionAPI, type: string, key: string, toolCallId: string): void {
  pi.appendEntry<Claim>(type, { key, toolCallId });
}

/**
 * Returns the tool call that claimed `key` in the active context.
 *
 * @param ctx The handler context.
 * @param type The custom entry type of the claims.
 * @param key The claimed key.
 *
 * @returns The id of the claiming tool call, or undefined when no entry in the
 *          active context claims `key`.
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
 * Returns the keys that tool calls outside the assistant message of
 * `toolCallId` claimed in the active context: a call of the same message
 * does not see the claims of its siblings.
 *
 * @param ctx The handler context.
 * @param type The custom entry type of the claims.
 * @param toolCallId The id of the tool call that asks.
 *
 * @returns The claimed keys.
 */
export function claimedOutside(ctx: ExtensionContext, type: string, toolCallId: string): Set<string> {
  const claims: Claim[] = [];
  let siblings: string[] = [];
  for (const entry of ctx.sessionManager.buildContextEntries()) {
    if (entry.type === "custom" && entry.customType === type) {
      const data = entry.data as Claim | undefined;
      if (data) claims.push(data);
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      const ids = entry.message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []));
      if (ids.includes(toolCallId)) siblings = ids;
    }
  }
  return new Set(claims.filter((c) => !siblings.includes(c.toolCallId)).map((c) => c.key));
}

/** A line that opens a skill block, as pi writes it for a typed `/skill:name`; group 1 is the location. */
const SKILL_BLOCK = /^<skill name="[^"]*" location="([^"]+)">$/gm;

/**
 * Returns the files whose text the active context holds: the files of
 * successful read calls, and the `SKILL.md` files of skill blocks
 * (`<skill name="…" location="…">` lines) in user messages.
 *
 * @param ctx The handler context. Its `cwd` resolves relative paths.
 *
 * @returns The canonical paths.
 */
export function readPaths(ctx: ExtensionContext): Set<string> {
  const read = new Set<string>();
  const callPaths = new Map<string, string>();
  for (const entry of ctx.sessionManager.buildContextEntries()) {
    if (entry.type !== "message") continue;
    if (entry.message.role === "user") {
      const { content } = entry.message;
      for (const block of typeof content === "string" ? [{ type: "text" as const, text: content }] : content) {
        if (block.type === "text") for (const [, location] of block.text.matchAll(SKILL_BLOCK)) read.add(canonical(location));
      }
    } else if (entry.message.role === "assistant") {
      for (const block of entry.message.content) {
        if (block.type === "toolCall" && block.name === "read" && typeof block.arguments.path === "string")
          callPaths.set(block.id, block.arguments.path);
      }
    } else if (entry.message.role === "toolResult" && !entry.message.isError) {
      const path = callPaths.get(entry.message.toolCallId);
      if (path !== undefined) read.add(canonical(toolPath(path, ctx.cwd)));
    }
  }
  return read;
}

/**
 * Whether the tool calls `a` and `b` are in the same assistant message of the
 * active context.
 *
 * @param ctx The handler context.
 * @param a A tool call id.
 * @param b A tool call id.
 */
export function sameMessage(ctx: ExtensionContext, a: string, b: string): boolean {
  return ctx.sessionManager.buildContextEntries().some((entry) => {
    if (entry.type !== "message" || entry.message.role !== "assistant") return false;
    const ids = entry.message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []));
    return ids.includes(a) && ids.includes(b);
  });
}
