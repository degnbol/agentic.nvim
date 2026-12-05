// Stops model requests before Anthropic bills them to Extra Usage, which a
// member of an organization with Extra Usage on cannot turn off. A response
// with a full plan window, or with a rejected window served from Extra Usage,
// blocks new runs of Claude models in all pi processes until the window
// resets. The headers come with the response (anthropic provider) or after it
// (pi-claude-bridge, with the next request after a tool-call turn). Thus a
// request that takes a window from below full to rejected in one step is
// already billed when its headers arrive, and with the bridge the request
// after it can be billed in part. `/extra-usage allow` continues on Extra Usage.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { extraUsageState } from "./detect.ts";
import { allowBlock, type Block, clearBlock, isAllowed, readBlock, writeBlock } from "./state.ts";

/** How long a block lasts when the headers have no reset time, in ms. */
const fallbackMs = 60 * 60_000;
/** The providers that serve Claude models on an Anthropic plan. */
const planProviders = new Set(["anthropic", "claude-bridge"]);

/**
 * Reads the block that stops requests to a provider now.
 *
 * Args:
 *     provider: The provider of the session's model.
 *
 * Returns:
 *     The current block, or undefined when the provider is not on an Anthropic
 *     plan, there is no block, it has ended, or the user allowed Extra Usage
 *     until its end.
 */
function activeBlock(provider: string | undefined): Block | undefined {
  if (!planProviders.has(provider ?? "")) return undefined;
  const block = readBlock(Date.now());
  return block && !isAllowed(block) ? block : undefined;
}

/**
 * Returns the notice for a block.
 *
 * Args:
 *     block: The active block.
 *
 * Returns:
 *     The notice text, with the end in local time.
 */
const blockedText = (block: Block) =>
  `Blocked: the next Claude request would be billed to Extra Usage, until ${new Date(block.untilMs).toLocaleString()}. /extra-usage allow continues on Extra Usage.`;

export default function (pi: ExtensionAPI) {
  let warnedOverageInUse = false;

  pi.on("after_provider_response", async (event, ctx) => {
    const state = extraUsageState(event.headers);
    if (!state) return;
    if (state.overageServed || state.windowFull) {
      const nowMs = Date.now();
      // Without a reset time, keep the current block's end, else block for fallbackMs.
      await writeBlock(state.resetsAtMs ?? readBlock(nowMs)?.untilMs ?? nowMs + fallbackMs);
      const block = activeBlock(ctx.model?.provider);
      if (!block) return;
      ctx.ui.notify(blockedText(block), "error");
      // The anthropic provider's headers come with their own response, which the
      // plan pays for when only a window is full: turn_start stops the next turn.
      // After a tool-call turn, the bridge's headers come with the next request,
      // which the abort stops partway. After a text turn they come at the end of
      // the same turn.
      if (state.overageServed || ctx.model?.provider !== "anthropic") ctx.abort();
    } else if (state.overageInUse && !warnedOverageInUse) {
      warnedOverageInUse = true;
      ctx.ui.notify("A Claude request was billed to Extra Usage with the plan limit not reached, for example for a model that needs usage credits.", "warning");
    }
  });

  pi.on("input", (event, ctx) => {
    const block = activeBlock(ctx.model?.provider);
    if (!block) return;
    if (event.source === "interactive") ctx.ui.setEditorText(event.text);
    ctx.ui.notify(blockedText(block), "error");
    return { action: "handled" };
  });

  // Also stops runs that the input handler does not see: agent messages, retries and continuations.
  pi.on("turn_start", (_event, ctx) => {
    const block = activeBlock(ctx.model?.provider);
    if (!block) return;
    ctx.abort();
    ctx.ui.notify(blockedText(block), "error");
  });

  pi.registerCommand("extra-usage", {
    description: "Show the Extra Usage block; `allow` continues on Extra Usage until the block ends, `clear` removes the block",
    getArgumentCompletions: (prefix) => ["allow", "clear"].filter((arg) => arg.startsWith(prefix)).map((arg) => ({ value: arg, label: arg })),
    handler: async (args, ctx) => {
      const arg = args.trim();
      if (arg === "allow") await allowBlock();
      else if (arg === "clear") await clearBlock();
      else if (arg !== "") return ctx.ui.notify(`Unknown argument: ${arg}. Use allow or clear.`, "error");
      const block = readBlock(Date.now());
      const until = block && new Date(block.untilMs).toLocaleString();
      ctx.ui.notify(!block ? "No Extra Usage block." : isAllowed(block) ? `Extra Usage allowed until ${until}.` : `Blocked until ${until}.`, "info");
    },
  });
}
