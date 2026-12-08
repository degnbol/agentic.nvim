// Agent operations that the host runs. The host owns the pi processes, one
// per agent. A request is an `input` dialog: the title is a prefix, then JSON
// of the operation. The host answers with JSON of the reply.
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";

const TITLE_PREFIX = "agentic-agent:";

/** An operation on agents. */
export type HostOp =
  /**
   * Start a new agent on `prompt`, with pi's `--model` and `--thinking`
   * values if given, else the parent's.
   */
  | { op: "spawn"; prompt: string; model?: string; thinking?: string }
  /** Send `text` to agent `to`. */
  | { op: "send"; to: string; text: string }
  /** Abort the run of agent `id`. */
  | { op: "stop"; id: string }
  /** Send `text` to this agent's parent as its report. */
  | { op: "report"; text: string };

/** The host's answer to an operation. */
export type HostReply = { id?: string } | { error: string };

/**
 * Ask the host to run `op`.
 * @param ui The UI context of the requesting agent.
 * @param op The operation.
 * @param signal Dismisses the request when aborted.
 * @returns The reply. For spawn, `id` is the new agent's id.
 * @throws When the request is cancelled or the host replies with an error.
 */
export async function request(
  ui: Pick<ExtensionUIContext, "input">,
  op: HostOp,
  signal?: AbortSignal,
): Promise<{ id?: string }> {
  const answer = await ui.input(TITLE_PREFIX + JSON.stringify(op), undefined, { signal });
  if (answer === undefined) throw new Error(`Agent ${op.op} was cancelled.`);
  const reply = JSON.parse(answer) as HostReply;
  if ("error" in reply) throw new Error(reply.error);
  return reply;
}
