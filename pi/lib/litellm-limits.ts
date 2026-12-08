// Reads the limits a LiteLLM proxy sends in its response headers:
// https://docs.litellm.ai/docs/proxy/response_headers. Rate limits come per
// scope, as `x-ratelimit-{user,team}-{limit,remaining}-{requests,tokens}`,
// without a reset time.
import { numericHeader } from "./headers.ts";
import { withoutUndefined } from "./object.ts";

/** One rate limit of a scope. */
export type RateLimit = { limit?: number; remaining?: number };

/** The rate limits of one scope. */
export type ScopeLimits = { requests?: RateLimit; tokens?: RateLimit };

/** The scopes of LiteLLM's rate limit headers. */
export const SCOPES = ["user", "team"] as const;

/** The limits of a LiteLLM response. */
export type LitellmLimits = {
  /** The key's spend, in USD. The proxy updates it after a response, so it can miss the latest requests. */
  spend?: number;
} & Partial<Record<(typeof SCOPES)[number], ScopeLimits>>;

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
 * @returns The key's spend (`x-litellm-key-spend`), and per scope the limit
 *          and remaining amount of requests and tokens. Values that are absent
 *          or not numeric are left out; undefined when none is left.
 */
export function litellmLimits(headers: Record<string, string>): LitellmLimits | undefined {
  const rateLimit = (scope: string, kind: string) =>
    nonEmpty({
      limit: numericHeader(headers[`x-ratelimit-${scope}-limit-${kind}`]),
      remaining: numericHeader(headers[`x-ratelimit-${scope}-remaining-${kind}`]),
    });
  const scopes = Object.fromEntries(SCOPES.map((scope) => [scope, nonEmpty({ requests: rateLimit(scope, "requests"), tokens: rateLimit(scope, "tokens") })]));
  return nonEmpty({ spend: numericHeader(headers["x-litellm-key-spend"]), ...scopes });
}
