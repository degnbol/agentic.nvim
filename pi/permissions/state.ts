import type { FlagCounts } from "./automode.ts";
import type { Decision, DecideState } from "./decide.ts";
import type { EditRecord } from "./grants/edits.ts";
import type { Scope } from "./grants/scope.ts";

/** Refusal codes of a simple command that only lacks an allow rule. */
const REMEMBERABLE_CODES = new Set(["no-allow", "tier"]);

/** The permission state of one pi session. */
export class SessionState implements DecideState {
  readonly cache = new Map<string, boolean>();
  readonly remembered = new Set<string>();
  readonly scopes = new Map<string, Scope>();
  readonly edits = new Map<string, EditRecord[]>();
  flags: FlagCounts = { consecutive: 0, total: 0 };
  /** The records of edits that were allowed and have not ended, by tool call. */
  private readonly pendingEdits = new Map<string, EditRecord[]>();

  /**
   * Keeps an `allow_always` or `reject_always` answer for later calls. A
   * shell allow remembers each simple command whose only refusal is a
   * missing allow rule. It also caches the whole command when it has no
   * refusals, or when a refusal has no such simple command.
   *
   * Args:
   *     decision: The decision the user answered.
   *     allow: True for `allow_always`, false for `reject_always`.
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

  /**
   * Holds the records of an edit until it ends.
   *
   * Args:
   *     toolCallId: The edit's tool call.
   *     records: The lines it will write.
   */
  recordPendingEdit(toolCallId: string, records: EditRecord[]): void {
    this.pendingEdits.set(toolCallId, records);
  }

  /**
   * Ends an edit: its records count for the session when it applied, and are
   * dropped when it did not.
   *
   * Args:
   *     toolCallId: The edit's tool call.
   *     applied: The edit reached the file.
   */
  endEdit(toolCallId: string, applied: boolean): void {
    const records = this.pendingEdits.get(toolCallId);
    this.pendingEdits.delete(toolCallId);
    if (records && applied) this.edits.set(toolCallId, records);
  }
}
