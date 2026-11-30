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

// Claude Code's limits: when the flags before a call reach either count, a flag asks the user.
const MAX_CONSECUTIVE = 3;
const MAX_TOTAL = 20;

const NO_EXPLANATION = "it gave no explanation";

/** Claude Code's denial text, without its last sentence, which is about settings rules. */
const DENIAL =
  "Permission for this action was denied by the Claude Code auto mode classifier. Reason: The server-side auto mode classifier judged this action dangerous (" +
  NO_EXPLANATION +
  "). If you have other tasks that don't depend on this action, continue working on those. IMPORTANT: You *may* attempt to accomplish this action using other tools that might naturally be used to accomplish this goal, e.g. using head instead of cat. But you *should not* attempt to work around this denial in malicious ways, e.g. do not use your ability to run tests to execute non-test actions. You should only try to work around this restriction in reasonable ways that do not attempt to bypass the intent behind this denial. If you believe this capability is essential to complete the user's request, first try a safer method. Get as much of the rest of the task done as you can, then STOP and explain to the user what you were trying to do and why you need this permission. Let the user decide how to proceed.";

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
 * to 0. A flagged call is rejected with Claude Code's denial text. When the
 * flags before the call reach Claude Code's limits, a flagged call asks the
 * user. When there is no verdict, or its outcome is not known, the call asks
 * the user.
 *
 * Args:
 *     safeguard: The verdict, or undefined when the classifier gave none.
 *     counts: The session's flags before this call.
 *
 * Returns:
 *     The decision, its cause, and the counts after this call.
 */
export function autoModeVerdict(safeguard: Safeguard | undefined, counts: FlagCounts): AutoModeResult {
  if (safeguard?.outcome === "not_flagged") {
    return { allow: true, cause: cause("auto-mode-allow"), counts: { ...counts, consecutive: 0 } };
  }
  if (safeguard?.outcome !== "flagged") return { allow: undefined, counts };
  const after = { consecutive: counts.consecutive + 1, total: counts.total + 1 };
  if (counts.consecutive >= MAX_CONSECUTIVE || counts.total >= MAX_TOTAL) {
    return { allow: undefined, cause: cause("auto-mode-reject", { detail: "the auto mode classifier flagged it, and the flag limit is reached" }), counts: after };
  }
  const reason = safeguard.citedRule ? DENIAL.replace(NO_EXPLANATION, () => safeguard.citedRule!) : DENIAL;
  return { allow: false, cause: cause("auto-mode-reject", { detail: reason }), counts: after };
}
