// Reads Anthropic's unified rate-limit headers, which the anthropic provider
// gets from the API and pi-claude-bridge makes from Claude Code's
// rate_limit_event. The rejected-and-served rule and overage-in-use are Claude
// Code's rules (isUsingOverage, overageInUse). The rule that a window at a
// utilization of 1 or more is full is this module's own.

const prefix = "anthropic-ratelimit-unified";
/** The plan windows whose utilization the headers report. */
const windows = ["5h", "7d"];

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
  const get = (name: string) => headers[`${prefix}-${name}`];
  const status = get("status");
  if (status === undefined) return undefined;
  const overageStatus = get("overage-status");
  const overageServed = status === "rejected" && (overageStatus === "allowed" || overageStatus === "allowed_warning");
  const fullWindows = overageStatus === "rejected" ? [] : windows.filter((window) => Number(get(`${window}-utilization`)) >= 1);
  const resets = [...(overageServed ? [get("reset")] : []), ...fullWindows.map((window) => get(`${window}-reset`))];
  const resetsS = resets.filter((reset) => reset !== undefined).map(Number);
  return {
    overageServed,
    windowFull: fullWindows.length > 0,
    overageInUse: get("overage-in-use") === "true",
    resetsAtMs: resetsS.length > 0 ? Math.max(...resetsS) * 1000 : undefined,
  };
}
