// The usage_info tool: the available models, this session's context use, and
// the last-seen usage limits. The limits come from response headers, which
// every response writes to the shared state of usage-limits.ts, so a session
// sees the values of the last response of any session.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { unifiedRateLimit } from "../../lib/anthropic-ratelimit.ts";
import { litellmLimits } from "../../lib/litellm-limits.ts";
import { readLimits, writeLimits } from "../../lib/usage-limits.ts";
import { formatContext, formatLimits, formatModels } from "./format.ts";

const SECTIONS = ["models", "context", "limits"] as const;

export default function (pi: ExtensionAPI) {
  pi.on("after_provider_response", async (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const anthropic = unifiedRateLimit(event.headers);
    if (anthropic) await writeLimits("anthropic", anthropic, sessionId);
    // Other providers can send x-ratelimit-* headers of their own.
    if (ctx.model?.provider !== "litellm") return;
    const litellm = litellmLimits(event.headers);
    if (litellm) await writeLimits("litellm", litellm, sessionId);
  });

  pi.registerTool({
    name: "usage_info",
    label: "Usage info",
    description:
      "Report the available models (context window, max output, thinking, price), this session's context use, " +
      "and the last-seen usage limits: the Anthropic plan's 5h and 7d windows (account) and the LiteLLM key's spend and the user and team rate limits. " +
      "Each limit names its scope and when and in which session it was seen.",
    promptSnippet: "Available models, this session's context use, and usage limits",
    parameters: Type.Object({
      sections: Type.Optional(Type.Array(Type.Enum([...SECTIONS]), { uniqueItems: true, description: "The sections to return. Default: all." })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const wanted = new Set(params.sections ?? SECTIONS);
      const sessionId = ctx.sessionManager.getSessionId();
      const texts = {
        models: () => formatModels(ctx.modelRegistry.getAvailable(), ctx.model, ctx.scopedModels.map((scoped) => scoped.model)),
        context: () => formatContext(ctx.getContextUsage()),
        limits: () => formatLimits(readLimits("anthropic"), readLimits("litellm"), sessionId, Date.now()),
      };
      const text = SECTIONS.filter((section) => wanted.has(section))
        .map((section) => texts[section]())
        .join("\n\n");
      return { content: [{ type: "text" as const, text }], details: undefined };
    },
  });
}
