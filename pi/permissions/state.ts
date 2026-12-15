import type { FlagCounts } from "./automode.ts";
import type { Decision, DecideState } from "./decide.ts";
import type { Scope } from "./grants/scope.ts";

/** Refusal codes of a simple command that only lacks an allow rule. */
const REMEMBERABLE_CODES = new Set(["no-allow", "tier"]);

/** The permission state of one pi session. */
export class SessionState implements DecideState {
  readonly cache = new Map<string, boolean>();
  readonly remembered = new Set<string>();
  readonly scopes = new Map<string, Scope>();
  flags: FlagCounts = { consecutive: 0, total: 0 };

  /**
   * Keeps an `allow_always` or `reject_always` answer for later calls. A
   * shell allow remembers each simple command whose only refusal is a
   * missing allow rule. It also caches the whole command when it has no
   * refusals, or when a refusal has no such simple command.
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
      (l) => !l.approved && !l.readCode && l.class.deny === undefined && !l.class.ask && l.words.every((w) => w.knowledge === "static"),
    );
    let whole = analysis.refusals.length === 0;
    for (const r of analysis.refusals) {
      const own = leaves.filter((l) => REMEMBERABLE_CODES.has(r.code) && l.range[0] === r.range?.[0] && l.range[1] === r.range[1]);
      if (own.length === 0) whole = true;
      for (const l of own) this.remembered.add(l.key);
    }
    if (whole) this.cache.set(decision.key, true);
  }
}
