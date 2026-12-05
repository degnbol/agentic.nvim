// Warns when a response reads less from the prompt cache than the previous
// request had cached (its cache read plus cache write), within 1 h of it. The
// cause is a prompt prefix that changed, for example a system prompt or context
// message that differs per request (pi-claude-bridge README, "Changed
// instructions cost a cache miss"), a cache TTL shorter than 1 h, or a provider
// whose caching is best-effort. pi's own `notices.cacheMisses` shows only in
// the TUI, while `ctx.ui.notify` also reaches RPC clients.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The longest prompt-cache TTL Anthropic offers, in ms. A longer idle time expires the cache. */
const maxTtl = 60 * 60_000;

export default function (pi: ExtensionAPI) {
  let previous: { cached: number; timestamp: number } | undefined;
  const forget = () => (previous = undefined);
  pi.on("session_compact", forget);
  pi.on("session_tree", forget);
  pi.on("model_select", forget);
  pi.on("thinking_level_select", forget);

  pi.on("message_end", async (event, ctx) => {
    if (event.message.role !== "assistant") return;
    const { usage, model, timestamp } = event.message;
    const { input, cacheRead, cacheWrite } = usage;
    if (input + cacheRead + cacheWrite === 0) return;
    if (previous) {
      const idle = timestamp - previous.timestamp;
      if (idle <= maxTtl && cacheRead < previous.cached)
        ctx.ui.notify(
          `Prompt cache miss (${model}): read ${cacheRead} of ${previous.cached} cached tokens, ${Math.round(idle / 60_000)} min after the previous request.`,
          "warning",
        );
    }
    const cached = cacheRead + cacheWrite;
    previous = cached > 0 ? { cached, timestamp } : undefined;
  });
}
