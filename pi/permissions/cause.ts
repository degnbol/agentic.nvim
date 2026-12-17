/** Why a check decided a call, or why it could not. */
export type CauseCode =
  | "pure"
  | "policy"
  | "session-allow"
  | "session-reject"
  | "deny"
  | "guard"
  | "prompt-allow"
  | "prompt-reject"
  | "prompt-cancel"
  | "classifier-allow"
  | "classifier-reject"
  | "no-allow"
  | "ask"
  | "may-ask"
  | "dynamic"
  | "code-builtin"
  | "inner-code"
  | "dirty-subst"
  | "redirect"
  | "structure"
  | "unparsed"
  | "gate"
  | "steer"
  | "error";

/** Text for the agent, per code, for a cause with no `detail`. */
const CAUSE_TEXT: Record<CauseCode, string> = {
  pure: "no command in it has an effect",
  policy: "a policy rule allows its effect",
  "session-allow": "allowed for this session",
  "session-reject": "rejected for this session",
  deny: "a policy rule or a deny check rejects it",
  guard: "a fixed guard of writes refuses it",
  "prompt-allow": "the user allowed it",
  "prompt-reject": "the user rejected it",
  "prompt-cancel": "the prompt closed with no answer",
  "classifier-allow": "the classifier did not flag it",
  "classifier-reject": "the classifier flagged it",
  "no-allow": "no command data or tool declaration says what it does",
  ask: "a policy rule asks about its effect",
  "may-ask": "no policy rule decides its effect, or the effect is possible only",
  dynamic: "a word in it has no value until it runs",
  "code-builtin": "it runs code the check cannot see (eval, source, a redefined function)",
  "inner-code":
    "code it runs (-c code, a wrapped command, a script, makefile or config file, find -exec) is not approved",
  "dirty-subst": "a command or process substitution here is not checked",
  redirect: "a redirect, herestring or heredoc here may write a file",
  structure: "the check does not model this shell construct",
  unparsed: "the command, or code it runs, does not parse",
  gate: "a gate of another extension blocked it",
  steer: "prefer the edit tool for editing existing files; retry the command if it is one mechanical substitution across many files",
  error: "the permission check failed",
};

/** A byte range `[start, end)` in UTF-8 bytes. */
export type Range = readonly [number, number];

/** One reason behind a verdict. */
export type Cause = {
  code: CauseCode;
  /** Text for the agent: `detail` when set, else the code's text. */
  text: string;
  /** The command part or target that the check judged. */
  subject?: string;
  /** Why, where the code alone does not say. */
  detail?: string;
  /** Where in the command text, in UTF-8 bytes. */
  range?: Range;
};

/** A decision on a tool call: allow, reject, or undecided (a prompt), with the causes behind it. */
export type Verdict = {
  /** True: allow. False: reject. Undefined: undecided. */
  allow: boolean | undefined;
  causes: Cause[];
};

/**
 * Makes a cause with its text.
 *
 * @param code The cause code.
 * @param fields The optional fields of the cause.
 *
 * @returns The cause, with `text` from `detail` or else from the code.
 */
export function cause(code: CauseCode, fields: Omit<Cause, "code" | "text"> = {}): Cause {
  return { code, text: fields.detail ?? CAUSE_TEXT[code], ...fields };
}

/**
 * Converts a range of JavaScript string indices to UTF-8 bytes.
 *
 * @param text The text the indices are in.
 * @param start The first index, in UTF-16 code units.
 * @param end The index after the last, in UTF-16 code units.
 *
 * @returns The same range in UTF-8 bytes.
 */
export function utf8Range(text: string, start: number, end: number): Range {
  const first = Buffer.byteLength(text.slice(0, start));
  return [first, first + Buffer.byteLength(text.slice(start, end))];
}
