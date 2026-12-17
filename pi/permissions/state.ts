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
   * its command data do not know the call (`unknown-command`), with static
   * words, outside read code. It also caches the whole command when it has no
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
    const refused = new Set(decision.refused ?? []);
    const denied = new Set((decision.denies ?? []).map((d) => d.leaf));
    let whole = refused.size === 0 || denied.size > 0 || decision.verdict.causes.some((c) => !refused.has(c) && EFFECT_CODES.has(c.code));
    for (const u of analysis.unknowns) {
      if (u.code === "background") continue;
      const leaf = u.leaf === undefined ? undefined : analysis.leaves[u.leaf];
      const own =
        u.code === "unknown-command" && leaf && !leaf.readCode && !denied.has(u.leaf!) && leaf.words.every((w) => w.knowledge === "static");
      if (own) this.remembered.add(leaf.key);
      else whole = true;
    }
    if (whole) this.cache.set(decision.key, true);
  }
}
