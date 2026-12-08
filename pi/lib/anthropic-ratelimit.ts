// Reads Anthropic's unified rate-limit headers (`anthropic-ratelimit-unified-*`),
// which the anthropic provider gets from the API and pi-claude-bridge makes
// from Claude Code's rate_limit_event. They describe the account's plan, not
// one session.
import { numericHeader } from "./headers.ts";
import { withoutUndefined } from "./object.ts";

const prefix = "anthropic-ratelimit-unified";

/** The plan windows whose utilization the headers report. */
export const WINDOWS = ["5h", "7d"] as const;
type WindowName = (typeof WINDOWS)[number];

/** One plan window. */
export type UnifiedWindow = {
  /** The fraction of the window's limit in use; 1 or more is full. */
  utilization: number;
  /** The window's reset time, in ms since the Unix epoch. */
  resetsAtMs?: number;
};

/** The unified rate-limit state of a response. */
export type UnifiedRateLimit = {
  /** `allowed`, `allowed_warning` or `rejected`. */
  status: string;
  /** The reset time of the status, in ms since the Unix epoch. */
  resetsAtMs?: number;
  /** The Extra Usage status: `allowed`, `allowed_warning` or `rejected`. */
  overageStatus?: string;
  /** The request was billed to Extra Usage. */
  overageInUse: boolean;
  /** The windows with a numeric utilization. */
  windows: Partial<Record<WindowName, UnifiedWindow>>;
};

/**
 * Reads the unified rate-limit headers of a response.
 *
 * @param headers The response headers, with lower-case names.
 *
 * @returns The state, or undefined without the unified status header. Resets
 *          given in Unix seconds become ms. A reset that is not numeric is
 *          left out.
 */
export function unifiedRateLimit(headers: Record<string, string>): UnifiedRateLimit | undefined {
  const get = (name: string) => headers[`${prefix}-${name}`];
  const status = get("status");
  if (status === undefined) return undefined;
  const resetMs = (name: string) => {
    const seconds = numericHeader(get(name));
    return seconds === undefined ? undefined : seconds * 1000;
  };
  const windows: UnifiedRateLimit["windows"] = {};
  for (const window of WINDOWS) {
    const utilization = numericHeader(get(`${window}-utilization`));
    if (utilization === undefined) continue;
    windows[window] = withoutUndefined({ utilization, resetsAtMs: resetMs(`${window}-reset`) });
  }
  return withoutUndefined({
    status,
    resetsAtMs: resetMs("reset"),
    overageStatus: get("overage-status"),
    overageInUse: get("overage-in-use") === "true",
    windows,
  });
}
