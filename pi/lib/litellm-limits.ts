// Reads the limits a LiteLLM proxy sends in its response headers:
// https://docs.litellm.ai/docs/proxy/response_headers. The rate limits are
// the key's own, or the upstream provider's when the key has none.
import { parseGoDuration } from "./duration.ts";
import { numericHeader } from "./headers.ts";
import { withoutUndefined } from "./object.ts";

/** One rate limit: requests or tokens. */
export type RateLimit = {
  limit?: number;
  remaining?: number;
  /** The time from the response until the limit resets, in ms. */
  resetAfterMs?: number;
};

/** The limits of a LiteLLM response. */
export type LitellmLimits = {
  /** The key's spend, in USD. */
  spend?: number;
  /** The key's budget, in USD. */
  maxBudget?: number;
  requests?: RateLimit;
  tokens?: RateLimit;
};

/** Returns `fields` without its undefined values, or undefined when none is left. */
function nonEmpty<T extends object>(fields: T): T | undefined {
  const kept = withoutUndefined(fields);
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * Reads the limits of a LiteLLM response.
 *
 * @param headers The response headers, with lower-case names.
 *
 * @returns The key's spend and budget (`x-litellm-key-spend`,
 *          `x-litellm-key-max-budget`), and the limit, remaining amount and
 *          time to reset of requests and tokens
 *          (`x-ratelimit-{limit,remaining,reset}-{requests,tokens}`; a reset in
 *          seconds or as a Go duration such as `6m0s`). Values that are absent
 *          or not numeric are left out; undefined when none is left.
 */
export function litellmLimits(headers: Record<string, string>): LitellmLimits | undefined {
  const rateLimit = (kind: string) => {
    const reset = headers[`x-ratelimit-reset-${kind}`];
    const resetS = numericHeader(reset);
    return nonEmpty({
      limit: numericHeader(headers[`x-ratelimit-limit-${kind}`]),
      remaining: numericHeader(headers[`x-ratelimit-remaining-${kind}`]),
      resetAfterMs: resetS !== undefined ? resetS * 1000 : reset !== undefined ? parseGoDuration(reset) : undefined,
    });
  };
  return nonEmpty({
    spend: numericHeader(headers["x-litellm-key-spend"]),
    maxBudget: numericHeader(headers["x-litellm-key-max-budget"]),
    requests: rateLimit("requests"),
    tokens: rateLimit("tokens"),
  });
}
