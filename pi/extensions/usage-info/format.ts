// Formats the sections of the usage_info tool. Each section starts with a
// heading that names its scope (this session, the account, the LiteLLM key),
// so numbers of different scopes are not mixed. Values known only from the
// last response of some session give the time they were seen and the session.
import type { ContextUsage, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type UnifiedRateLimit, WINDOWS } from "../../lib/anthropic-ratelimit.ts";
import { formatMs } from "../../lib/duration.ts";
import type { LitellmLimits, RateLimit } from "../../lib/litellm-limits.ts";
import type { SeenLimits } from "../../lib/usage-limits.ts";

/** A chat model of pi's model registry. */
export type Model = NonNullable<ExtensionContext["model"]>;

const UNKNOWN = "unknown";
const NO_DATA = "No data yet.";

/** Returns a count with thousands separators. */
const count = (n: number) => n.toLocaleString("en-US");

/** Returns a fraction as a whole percent. */
const percent = (fraction: number) => `${Math.round(fraction * 100)}%`;

/**
 * Returns a time in UTC ISO 8601, with its distance from now.
 *
 * @param ms The time, in ms since the Unix epoch.
 * @param nowMs The current time, in ms since the Unix epoch.
 */
function when(ms: number, nowMs: number): string {
  const distance = ms <= nowMs ? `${formatMs(nowMs - ms)} ago` : `in ${formatMs(ms - nowMs)}`;
  return `${new Date(ms).toISOString()} (${distance})`;
}

/**
 * Formats the available models.
 *
 * @param models The available models.
 * @param current The session's model.
 * @param scoped The models of the session's scope; empty when every model is usable.
 *
 * @returns One line per model: `provider/id`, its marks, context window, max
 *          output, thinking support and price per million tokens.
 */
export function formatModels(models: readonly Model[], current: Model | undefined, scoped: readonly Model[]): string {
  const same = (a: Model, b: Model) => a.provider === b.provider && a.id === b.id;
  const lines = models.map((model) => {
    const marks = [
      ...(current && same(model, current) ? ["current"] : []),
      ...(scoped.length > 0 && !scoped.some((other) => same(model, other)) ? ["not in this session's model scope"] : []),
    ];
    const mark = marks.length > 0 ? ` (${marks.join(", ")})` : "";
    return (
      `${model.provider}/${model.id}${mark}: context ${count(model.contextWindow)} tokens, max output ${count(model.maxTokens)} tokens, ` +
      `thinking: ${model.reasoning ? "yes" : "no"}, $${model.cost.input} / $${model.cost.output} per Mtok input / output`
    );
  });
  return ["## Models", ...lines].join("\n");
}

/**
 * Formats the session's context use.
 *
 * @param usage pi's context usage, undefined without a model or context window.
 *
 * @returns The tokens in context of the context window, with the percent.
 */
export function formatContext(usage: ContextUsage | undefined): string {
  const line =
    usage === undefined
      ? `${UNKNOWN}: no model or no context window.`
      : usage.tokens === null
        ? `${UNKNOWN} of ${count(usage.contextWindow)} tokens: no count since the last compaction until the next response.`
        : `${count(usage.tokens)} of ${count(usage.contextWindow)} tokens (${usage.percent === null ? UNKNOWN : `${Math.round(usage.percent)}%`}).`;
  return `## Context (this session)\n${line}`;
}

/**
 * Returns the line that says when and in which session values were seen.
 *
 * @param seen The values with their time and session.
 * @param sessionId The current session's id.
 * @param nowMs The current time, in ms since the Unix epoch.
 */
function seenLine(seen: SeenLimits<unknown>, sessionId: string, nowMs: number): string {
  const session = seen.sessionId === sessionId ? "this session" : `another session (${seen.sessionId})`;
  return `Seen ${when(seen.seenAtMs, nowMs)}, in a response of ${session}.`;
}

/**
 * Returns a value with its reset time. After the reset, it marks the value as the one before the reset and the current value as unknown.
 *
 * @param value The value as seen.
 * @param resetsAtMs The reset time, in ms since the Unix epoch, undefined when unknown.
 * @param nowMs The current time, in ms since the Unix epoch.
 */
function untilReset(value: string, resetsAtMs: number | undefined, nowMs: number): string {
  if (resetsAtMs === undefined) return `${value}; resets: ${UNKNOWN}`;
  if (resetsAtMs <= nowMs) return `${value} when seen; it reset at ${when(resetsAtMs, nowMs)}, so it is ${UNKNOWN} now`;
  return `${value}; resets ${when(resetsAtMs, nowMs)}`;
}

/**
 * Formats the Anthropic plan sections: status, then one per window.
 *
 * @param seen The last-seen unified headers, undefined when none were seen.
 * @param sessionId The current session's id.
 * @param nowMs The current time, in ms since the Unix epoch.
 */
function anthropicSections(seen: SeenLimits<UnifiedRateLimit> | undefined, sessionId: string, nowMs: number): string[] {
  const headings = ["## Anthropic plan, status (account)", ...WINDOWS.map((window) => `## Anthropic plan, ${window} window (account)`)];
  if (!seen) return headings.map((heading) => `${heading}\n${NO_DATA}`);
  const { values } = seen;
  const seenText = seenLine(seen, sessionId, nowMs);
  const status = [
    `Status: ${untilReset(values.status, values.resetsAtMs, nowMs)}.`,
    `Extra Usage: status ${values.overageStatus ?? UNKNOWN}, used by that response: ${values.overageInUse ? "yes" : "no"}.`,
  ];
  const windows = WINDOWS.map((name) => {
    const window = values.windows[name];
    return [window ? `Utilization: ${untilReset(percent(window.utilization), window.resetsAtMs, nowMs)}.` : `Utilization: ${UNKNOWN}.`];
  });
  return [status, ...windows].map((lines, i) => [headings[i], seenText, ...lines].join("\n"));
}

/**
 * Returns a rate limit line.
 *
 * @param limit The rate limit, undefined when the response gave none.
 * @param seenAtMs When the response was seen, in ms since the Unix epoch.
 * @param nowMs The current time, in ms since the Unix epoch.
 */
function rateLimitText(limit: RateLimit | undefined, seenAtMs: number, nowMs: number): string {
  if (!limit) return UNKNOWN;
  const amount = `${limit.remaining ?? UNKNOWN} of ${limit.limit ?? UNKNOWN} remaining`;
  return untilReset(amount, limit.resetAfterMs === undefined ? undefined : seenAtMs + limit.resetAfterMs, nowMs);
}

/**
 * Formats the LiteLLM section.
 *
 * @param seen The last-seen LiteLLM headers, undefined when none were seen.
 * @param sessionId The current session's id.
 * @param nowMs The current time, in ms since the Unix epoch.
 */
function litellmSection(seen: SeenLimits<LitellmLimits> | undefined, sessionId: string, nowMs: number): string {
  if (!seen) return `## LiteLLM\n${NO_DATA}`;
  const { values, seenAtMs } = seen;
  const usd = (value: number | undefined) => (value === undefined ? UNKNOWN : `$${value}`);
  return [
    "## LiteLLM",
    seenLine(seen, sessionId, nowMs),
    `Key spend: ${usd(values.spend)}.`,
    `Key max budget: ${usd(values.maxBudget)}.`,
    `Requests (key or upstream provider): ${rateLimitText(values.requests, seenAtMs, nowMs)}.`,
    `Tokens (key or upstream provider): ${rateLimitText(values.tokens, seenAtMs, nowMs)}.`,
  ].join("\n");
}

/**
 * Formats the usage limit sections: the Anthropic plan's status and windows, and LiteLLM.
 *
 * @param anthropic The last-seen Anthropic unified headers, undefined when none were seen.
 * @param litellm The last-seen LiteLLM headers, undefined when none were seen.
 * @param sessionId The current session's id.
 * @param nowMs The current time, in ms since the Unix epoch.
 *
 * @returns The sections, separated by blank lines.
 */
export function formatLimits(
  anthropic: SeenLimits<UnifiedRateLimit> | undefined,
  litellm: SeenLimits<LitellmLimits> | undefined,
  sessionId: string,
  nowMs: number,
): string {
  return [...anthropicSections(anthropic, sessionId, nowMs), litellmSection(litellm, sessionId, nowMs)].join("\n\n");
}
