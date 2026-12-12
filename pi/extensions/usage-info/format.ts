// Formats the sections of the usage_info tool. Each limit names its scope
// (the Anthropic account, the LiteLLM key, user or team), so numbers of
// different scopes are not mixed. Values known only from the last response of
// some session give the time they were seen and the session.
import type { ContextUsage, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type UnifiedRateLimit, WINDOWS } from "../../lib/anthropic-ratelimit.ts";
import { formatMs } from "../../lib/duration.ts";
import { type LitellmLimits, type RateLimit, SCOPES } from "../../lib/litellm-limits.ts";
import { markdownTable } from "../../lib/markdown-table.ts";
import type { SeenLimits } from "../../lib/usage-limits.ts";

/** A chat model of pi's model registry. */
export type Model = NonNullable<ExtensionContext["model"]>;

const UNKNOWN = "unknown";
const NO_DATA = "no data yet";
const NONE = "—";
const ANTHROPIC = "Anthropic account";

/** Returns a count with thousands separators. */
const count = (n: number) => n.toLocaleString("en-US");

/** Returns a fraction as a whole percent. */
const percent = (fraction: number) => `${Math.round(fraction * 100)}%`;

/**
 * Returns a time in UTC ISO 8601 to the second, with its distance from now.
 *
 * @param ms The time, in ms since the Unix epoch.
 * @param nowMs The current time, in ms since the Unix epoch.
 */
function when(ms: number, nowMs: number): string {
  const distance = ms <= nowMs ? `${formatMs(nowMs - ms)} ago` : `in ${formatMs(ms - nowMs)}`;
  return `${new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")} (${distance})`;
}

/**
 * Formats the available models as a table.
 *
 * @param models The available models.
 * @param current The session's model.
 * @param scoped The models of the session's scope; empty when every model is usable.
 *
 * @returns A heading and one row per model: `provider/id`, context window, max
 *          output, thinking support, price per million tokens, and its marks.
 *          The price is `unset` when all four prices are 0, which is pi's default
 *          for a model defined without prices; pi then counts its use as $0.
 */
export function formatModels(models: readonly Model[], current: Model | undefined, scoped: readonly Model[]): string {
  const same = (a: Model, b: Model) => a.provider === b.provider && a.id === b.id;
  const rows = models.map((model) => {
    const marks = [
      ...(current && same(model, current) ? ["current"] : []),
      ...(scoped.length > 0 && !scoped.some((other) => same(model, other)) ? ["not in this session's model scope"] : []),
    ];
    return [
      `${model.provider}/${model.id}`,
      count(model.contextWindow),
      count(model.maxTokens),
      model.reasoning ? "yes" : "no",
      [model.cost.input, model.cost.output, model.cost.cacheRead, model.cost.cacheWrite].every((price) => price === 0)
        ? "unset"
        : `${model.cost.input} / ${model.cost.output}`,
      marks.join(", "),
    ];
  });
  return `## Models\n${markdownTable(["Model", "Context", "Max output", "Thinking", "$/Mtok in / out", "Mark"], rows)}`;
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
 * Returns the cell that says when and in which session values were seen.
 *
 * @param seen The values with their time and session.
 * @param sessionId The current session's id.
 * @param nowMs The current time, in ms since the Unix epoch.
 */
function seenCell(seen: SeenLimits<unknown>, sessionId: string, nowMs: number): string {
  const session = seen.sessionId === sessionId ? "this session" : `another session (${seen.sessionId})`;
  return `${when(seen.seenAtMs, nowMs)}, ${session}`;
}

/**
 * Returns the value and reset cells of a value that holds until a reset.
 *
 * @param value The value as seen.
 * @param resetsAtMs The reset time, in ms since the Unix epoch, undefined when unknown.
 * @param nowMs The current time, in ms since the Unix epoch.
 *
 * @returns The value, marked unknown now when the reset is at or before `nowMs`, and the reset.
 */
function untilReset(value: string, resetsAtMs: number | undefined, nowMs: number): [string, string] {
  if (resetsAtMs === undefined) return [value, UNKNOWN];
  return [resetsAtMs <= nowMs ? `${value} when seen, ${UNKNOWN} now` : value, when(resetsAtMs, nowMs)];
}

/**
 * Returns the rows of the Anthropic plan: status, each window and Extra Usage.
 *
 * @param seen The last-seen unified headers, undefined when none were seen.
 * @param sessionId The current session's id.
 * @param nowMs The current time, in ms since the Unix epoch.
 */
function anthropicRows(seen: SeenLimits<UnifiedRateLimit> | undefined, sessionId: string, nowMs: number): string[][] {
  if (!seen) return [["Plan", ANTHROPIC, NO_DATA, NONE, NONE]];
  const { values } = seen;
  const seenText = seenCell(seen, sessionId, nowMs);
  const windows = WINDOWS.map((name) => {
    const window = values.windows[name];
    return [`${name} window`, ANTHROPIC, ...(window ? untilReset(percent(window.utilization), window.resetsAtMs, nowMs) : [UNKNOWN, UNKNOWN]), seenText];
  });
  const extraUsage = `${values.overageStatus ?? UNKNOWN}; ${values.overageInUse ? "used" : "not used"} by that response`;
  return [
    ["Plan status", ANTHROPIC, ...untilReset(values.status, values.resetsAtMs, nowMs), seenText],
    ...windows,
    ["Extra Usage", ANTHROPIC, extraUsage, NONE, seenText],
  ];
}

/** Returns the value cell of a rate limit. */
const rateLimitCell = (limit: RateLimit | undefined) =>
  limit ? `${limit.remaining === undefined ? UNKNOWN : count(limit.remaining)} of ${limit.limit === undefined ? UNKNOWN : count(limit.limit)} remaining` : UNKNOWN;

/**
 * Returns the LiteLLM rows: the key's spend, and the requests and tokens of each scope.
 *
 * @param seen The last-seen LiteLLM headers, undefined when none were seen.
 * @param sessionId The current session's id.
 * @param nowMs The current time, in ms since the Unix epoch.
 */
function litellmRows(seen: SeenLimits<LitellmLimits> | undefined, sessionId: string, nowMs: number): string[][] {
  if (!seen) return [["LiteLLM", "LiteLLM", NO_DATA, NONE, NONE]];
  const { values } = seen;
  const seenText = seenCell(seen, sessionId, nowMs);
  const spend = values.spend === undefined ? UNKNOWN : `$${values.spend}, can miss the latest requests`;
  const rateLimits = SCOPES.flatMap((scope) =>
    (["requests", "tokens"] as const).map((kind) => [kind === "requests" ? "Requests" : "Tokens", `LiteLLM ${scope}`, rateLimitCell(values[scope]?.[kind]), UNKNOWN, seenText]),
  );
  return [["Spend", "LiteLLM key", spend, NONE, seenText], ...rateLimits];
}

/**
 * Formats the usage limits as a table: the Anthropic plan's status, windows and Extra Usage, and LiteLLM.
 *
 * @param anthropic The last-seen Anthropic unified headers, undefined when none were seen.
 * @param litellm The last-seen LiteLLM headers, undefined when none were seen.
 * @param sessionId The current session's id.
 * @param nowMs The current time, in ms since the Unix epoch.
 *
 * @returns A heading and one row per limit, with its scope, value, reset and when it was seen.
 */
export function formatLimits(
  anthropic: SeenLimits<UnifiedRateLimit> | undefined,
  litellm: SeenLimits<LitellmLimits> | undefined,
  sessionId: string,
  nowMs: number,
): string {
  const rows = [...anthropicRows(anthropic, sessionId, nowMs), ...litellmRows(litellm, sessionId, nowMs)];
  return `## Limits\n${markdownTable(["Limit", "Scope", "Value", "Resets", "Seen"], rows)}`;
}
