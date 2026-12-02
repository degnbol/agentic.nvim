/**
 * The session entries (`pi.appendEntry`) through which a UI shows the
 * permission decision: a request record before each prompt, and one decision
 * record per tool call.
 */
import type { Cause } from "./cause.ts";
import { allowKind } from "./rules/classify.ts";
import type { Analysis, Effect } from "./shell/walk.ts";

/** The custom type of a request record. */
export const REQUEST_ENTRY = "agentic-permission-request";
/** The custom type of a decision record. */
export const DECISION_ENTRY = "agentic-permission";

/** A simple command that a shell call runs. */
export type RecordLeaf = {
  name: string;
  /** The words after the name: the delivered text when static, else the source text. */
  argv: string[];
  /** Per word of `argv`: its value is not known before the command runs. */
  argvDynamic: boolean[];
};

/** Written before a prompt: why the call is undecided. */
export type RequestRecord = {
  toolCallId: string;
  toolName: string;
  /** The input the prompt asks about. */
  input: Record<string, unknown>;
  /** The absolute directory the call runs in. */
  cwd: string;
  causes: Cause[];
  /** The rule that Claude Code's auto mode classifier cites for a flag. */
  citedRule?: string;
};

/** Written once per tool call: the final outcome, prompt answers included. */
export type DecisionRecord = {
  toolCallId: string;
  allow: boolean;
  causes: Cause[];
  /** The input that was approved or rejected. */
  input: Record<string, unknown>;
  /** A shell call only reads: every command passes a read_only rule, nothing is refused, and it writes no file. */
  readOnly: boolean;
  /** The simple commands of a shell call, with the command that `uv run` runs in place of `uv run`. */
  leaves: RecordLeaf[];
  /** The files a shell call writes or deletes. */
  effects: Effect[];
};

/**
 * The decision record of a tool call.
 *
 * Args:
 *     toolCallId: The tool call.
 *     allow: Whether the call runs.
 *     causes: The causes of the outcome.
 *     input: The call's input.
 *     analysis: The analysis of a shell call, if any.
 *
 * Returns:
 *     The record.
 */
export function decisionRecord(
  toolCallId: string,
  allow: boolean,
  causes: Cause[],
  input: Record<string, unknown>,
  analysis: Analysis | undefined,
): DecisionRecord {
  const leaves = (analysis?.leaves ?? []).map((l) => l.shows ?? l);
  const readOnly =
    analysis !== undefined &&
    analysis.refusals.length === 0 &&
    analysis.effects.length === 0 &&
    analysis.leaves.every((l) => allowKind(l.class, "read_only") === "read_only");
  return {
    toolCallId,
    allow,
    causes,
    input,
    readOnly,
    leaves: leaves.map((l) => ({
      name: l.name,
      argv: l.words.map((w) => w.text),
      argvDynamic: l.words.map((w) => w.knowledge !== "static"),
    })),
    effects: analysis?.effects ?? [],
  };
}

/**
 * The reason a rejected call gives the agent: one line per cause, `<subject>:
 * <text>`, or `<text>` for a cause with no subject or a subject equal to its
 * text. With no causes: "the permission check rejected it".
 *
 * Args:
 *     causes: The causes of the rejection.
 *
 * Returns:
 *     The reason.
 */
export function rejectReason(causes: readonly Cause[]): string {
  const lines = causes.map((c) => (c.subject !== undefined && c.subject !== c.text ? `${c.subject}: ${c.text}` : c.text));
  return lines.length > 0 ? lines.join("\n") : "the permission check rejected it";
}
