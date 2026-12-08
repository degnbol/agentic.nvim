// Reads Extra Usage from Anthropic's unified rate-limit headers. The
// rejected-and-served rule and overage-in-use are Claude Code's rules
// (isUsingOverage, overageInUse). The rule that a window at a utilization of
// 1 or more is full is this module's own.
import { unifiedRateLimit } from "../../lib/anthropic-ratelimit.ts";

/**
 * Reads whether a response shows Extra Usage in use, or a plan window full so
 * that the next request goes to Extra Usage.
 *
 * @param headers The response headers, with lower-case names.
 *
 * @returns Undefined when the response has no unified status header. Else
 *          `overageServed`: a plan window is rejected and Extra Usage serves the
 *          request; `windowFull`: a 5h or 7d window has a utilization (fraction of
 *          the window's limit) of 1 or more and Extra Usage is not rejected;
 *          `overageInUse`: the request was billed to Extra Usage; `resetsAtMs`: the
 *          latest reset time of the conditions that are true (the status reset for
 *          `overageServed`, the window's reset for `windowFull`), in ms since the
 *          Unix epoch, undefined when the headers have none.
 */
export function extraUsageState(
  headers: Record<string, string>,
): { overageServed: boolean; windowFull: boolean; overageInUse: boolean; resetsAtMs?: number } | undefined {
  const state = unifiedRateLimit(headers);
  if (!state) return undefined;
  const { overageStatus } = state;
  const overageServed = state.status === "rejected" && (overageStatus === "allowed" || overageStatus === "allowed_warning");
  const fullWindows = overageStatus === "rejected" ? [] : Object.values(state.windows).filter((window) => window.utilization >= 1);
  const resets = [...(overageServed ? [state.resetsAtMs] : []), ...fullWindows.map((window) => window.resetsAtMs)];
  const resetsMs = resets.filter((reset) => reset !== undefined);
  return {
    overageServed,
    windowFull: fullWindows.length > 0,
    overageInUse: state.overageInUse,
    resetsAtMs: resetsMs.length > 0 ? Math.max(...resetsMs) : undefined,
  };
}
