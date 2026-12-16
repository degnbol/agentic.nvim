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
  /** Abort the run of agent `id`. */
  | { op: "stop"; id: string }
  /** Send `text` to this agent's parent as its report. */
  | { op: "report"; text: string }
  /**
   * Move this agent into a worktree of branch `branch`, made from the current
   * branch when the branch does not exist.
   */
  | { op: "enter"; branch: string }
  /**
   * Merge this agent's worktree branch into `base`, then move this agent to
   * `origin` and remove the worktree.
   */
  | { op: "exit"; base: string; origin: string };

/**
 * The host's answer to an operation. For spawn, `id` is the new agent's id.
 * For enter, `cwd` is the agent's directory in the worktree, `base` the
 * branch it came from and `origin` the directory it came from. For exit,
 * `cwd` is the directory the agent returns to.
 */
export type Reply = { id?: string; cwd?: string; base?: string; origin?: string };

/** The host's answer to an operation, or why it failed. */
export type HostReply = Reply | { error: string };

/**
 * Ask the host to run `op`.
 * @param ui The UI context of the requesting agent.
 * @param op The operation.
 * @param signal Dismisses the request when aborted.
 * @returns The reply.
 * @throws When the request is cancelled or the host replies with an error.
 */
export async function request(
  ui: Pick<ExtensionUIContext, "input">,
  op: HostOp,
  signal?: AbortSignal,
): Promise<Reply> {
  const answer = await ui.input(TITLE_PREFIX + JSON.stringify(op), undefined, { signal });
  if (answer === undefined) throw new Error(`Agent ${op.op} was cancelled.`);
  const reply = JSON.parse(answer) as HostReply;
  if ("error" in reply) throw new Error(reply.error);
  return reply;
}
