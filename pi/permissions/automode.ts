import { type Cause, cause } from "./cause.ts";

/** Claude Code's auto mode verdict on a tool call. Outcomes seen: `not_flagged`, `flagged`. */
export type Safeguard = {
  outcome: string;
  /** The rule that the classifier cites for a flag. */
  citedRule?: string;
};

/** The flags of the auto mode classifier in a session. */
export type FlagCounts = {
  /** Flags since the last call that was not flagged. */
  consecutive: number;
  /** All flags. */
  total: number;
};

// Claude Code's limits: when the flags before a call reach either count, a flag asks the user
// (https://code.claude.com/docs/en/permission-modes#repeated-block-thresholds).
const MAX_CONSECUTIVE = 3;
const MAX_TOTAL = 20;

/**
 * Returns the tool result of a flagged call.
 *
 * @param citedRule The rule that the classifier cites for the flag, if any.
 *
 * @returns The text that tells the agent the call was denied and what to do next.
 */
function denial_steer(citedRule?: string): string {
  const why = citedRule ? `dangerous (${citedRule})` : "dangerous";
  return `This action was denied by the server-side Claude Code auto mode classifier, which judged it ${why}. Options: (1) Work on other tasks that don't depend on this action. (2) Try another way that doesn't do what was dangerous, but do not get the denied action itself done with a different tool, in smaller steps or with a script. (3) You can still ask the user to approve it, and still stop work that they asked you to stop. If you believe this capability is essential to complete the user's request, first try a safer method. Get as much of the rest of the task done as you can, then STOP and explain to the user what you were trying to do and why you need this permission.`;
}

/** The effect of the auto mode verdict on a call that no rule decided. */
export type AutoModeResult = {
  /** True: allow. False: reject. Undefined: ask the user. */
  allow: boolean | undefined;
  /** The cause to add, if any. */
  cause?: Cause;
  /** The flag counts after the call. */
  counts: FlagCounts;
};

/**
 * Applies Claude Code's auto mode verdict to a tool call, as Claude Code
 * does. A call that is not flagged is allowed, and the consecutive count goes
 * to 0. A flagged call is rejected with a denial text. When the
 * flags before the call reach Claude Code's limits, a flagged call asks the
 * user and resets each count at its limit to 0. When there is no verdict, or
 * its outcome is not known, the call asks the user.
 *
 * @param safeguard The verdict, or undefined when the classifier gave none.
 * @param counts The session's flags before this call.
 *
 * @returns The decision, its cause, and the counts after this call.
 */
export function autoModeVerdict(safeguard: Safeguard | undefined, counts: FlagCounts): AutoModeResult {
  if (safeguard?.outcome === "not_flagged") {
    return { allow: true, cause: cause("classifier-allow"), counts: { ...counts, consecutive: 0 } };
  }
  if (safeguard?.outcome !== "flagged") return { allow: undefined, counts };
  const atConsecutive = counts.consecutive >= MAX_CONSECUTIVE;
  const atTotal = counts.total >= MAX_TOTAL;
  if (atConsecutive || atTotal) {
    const reset = { consecutive: atConsecutive ? 0 : counts.consecutive + 1, total: atTotal ? 0 : counts.total + 1 };
    return { allow: undefined, cause: cause("classifier-reject", { detail: "the auto mode classifier flagged it, and the flag limit is reached" }), counts: reset };
  }
  const after = { consecutive: counts.consecutive + 1, total: counts.total + 1 };
  return { allow: false, cause: cause("classifier-reject", { detail: denial_steer(safeguard.citedRule) }), counts: after };
}