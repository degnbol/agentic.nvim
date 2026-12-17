import type { FlagCounts } from "./automode.ts";
import type { Decision, DecideState } from "./decide.ts";
import type { Scope } from "./grants/scope.ts";

/** Codes of the causes by which the policy or a guard leaves an effect undecided. */
const EFFECT_CODES = new Set(["ask", "may-ask", "guard"]);

/** The permission state of one pi session. */
export class SessionState implements DecideState {
  readonly cache = new Map<string, boolean>();
  readonly remembered = new Set<string>();
  readonly scopes = new Map<string, Scope>();
  flags: FlagCounts = { consecutive: 0, total: 0 };

  /**
   * Keeps an `allow_always` or `reject_always` answer for later calls. A
   * shell allow remembers each simple command whose only refusal is that
   * its command data do not know the call. It also caches the whole command when it has no
   * refusals, when a refusal has no such simple command, or when the policy
   * or a guard left an effect undecided.
   *
   * @param decision The decision the user answered.
   * @param allow True for `allow_always`, false for `reject_always`.
   */
  remember(decision: Decision, allow: boolean): void {
    const analysis = decision.analysis;
    if (!allow || !analysis) {
      this.cache.set(decision.key, allow);
      return;
    }
    const leaves = analysis.leaves.filter(
      (l) => !l.approved && !l.readCode && !l.class.known && l.class.deny === undefined && l.words.every((w) => w.knowledge === "static"),
    );
    const refused = new Set(analysis.refusals);
    let whole = analysis.refusals.length === 0 || decision.verdict.causes.some((c) => !refused.has(c) && EFFECT_CODES.has(c.code));
    for (const r of analysis.refusals) {
      const own = leaves.filter((l) => r.code === "no-allow" && l.range[0] === r.range?.[0] && l.range[1] === r.range[1]);
      if (own.length === 0) whole = true;
      for (const l of own) this.remembered.add(l.key);
    }
    if (whole) this.cache.set(decision.key, true);
  }
}
