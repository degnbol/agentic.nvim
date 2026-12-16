// pi extension loaded by agentic.nvim (`pi --extension`): the worktree tool,
// which moves the agent into a wt worktree and back. pi cannot change the cwd
// of a running process, so the tool asks agentic.nvim (./agents/host.ts) to
// run wt and continue the session in a new pi process in the target
// directory. The tool's result ends the run; agentic.nvim then starts the new
// process's turn with `/worktree-moved`. An enter's result details hold the
// branch it came from and the directory it came from, which a fork of the
// session copies, so exit finds them after a resume. A child agent has no
// worktree tool: its parent decides the checkout. Load it after
// ./extensions/agents/index.ts, whose `agents:self` event it reads.
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { request } from "./agents/host.ts";
import type { Self } from "./extensions/agents/index.ts";

/** The tool's name. */
export const TOOL = "worktree";

/** The command that agentic.nvim sends to the new process after a move. */
export const MOVED_COMMAND = "worktree-moved";

/** The custom message type of the message that `MOVED_COMMAND` sends. */
const MOVED_TYPE = "worktree-moved";

/** The details of an enter's result. */
export type Entered = {
  action: "enter";
  /** The agent's directory in the worktree. */
  cwd: string;
  /** The branch the worktree was made from. */
  base: string;
  /** The directory the agent entered the worktree from. */
  origin: string;
};

/** The details of an exit's result. */
export type Exited = { action: "exit"; cwd: string };

const DESCRIPTION =
  "Move this session into a git worktree and back, with wt. `enter` makes a worktree of `branch` (a new branch from " +
  "your current branch, or an existing branch) and continues this session there, in a new process, in the same " +
  "subdirectory. `exit` needs a clean worktree: it merges the worktree's branch into the branch you entered from " +
  "(rebase, squash, fast-forward), returns this session to the directory you entered from, and removes the worktree; " +
  "wt deletes the branch only when it is merged into the default branch. Call it as the only tool call of its message: your turn ends with it and continues in the new " +
  "directory. When wt fails, the session stays where it is and the result gives wt's message.";

const Params = Type.Object({
  action: Type.Enum(["enter", "exit"]),
  branch: Type.Optional(Type.String({ minLength: 1, description: "For enter: the worktree's branch." })),
});

/**
 * Returns the details of the last enter on `branch`, unless an exit
 * follows it. Failed calls do not count.
 * @param branch The session entries from the root to the leaf.
 * @returns The details, or undefined when the session is not in a worktree it entered.
 */
export function lastEnter(branch: readonly SessionEntry[]): Entered | undefined {
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]!;
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role !== "toolResult" || message.toolName !== TOOL || message.isError) continue;
    const details = message.details as Entered | Exited | undefined;
    return details?.action === "enter" ? details : undefined;
  }
  return undefined;
}

/**
 * Returns the number of tool calls in the last assistant message of `branch`.
 * @param branch The session entries from the root to the leaf.
 * @returns The count; 0 without an assistant message.
 */
export function lastToolCallCount(branch: readonly SessionEntry[]): number {
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]!;
    if (entry.type === "message" && entry.message.role === "assistant")
      return entry.message.content.filter((block) => block.type === "toolCall").length;
  }
  return 0;
}

export default function (pi: ExtensionAPI) {
  /** This agent, as of the last session start. */
  let self: Self | undefined;
  pi.events.on("agents:self", (data) => {
    self = data as Self;
  });

  pi.on("session_start", () => {
    if (self?.parent !== undefined) pi.setActiveTools(pi.getActiveTools().filter((name) => name !== TOOL));
  });

  pi.registerCommand(MOVED_COMMAND, {
    description: "Start a turn that tells the agent its session moved (JSON {cwd, branch}).",
    handler: async (args) => {
      const { cwd, branch } = JSON.parse(args) as { cwd: string; branch: string };
      const content = `This session now runs in ${cwd}, on branch ${branch}. Continue the task there.`;
      pi.sendMessage({ customType: MOVED_TYPE, content, display: false, details: { cwd, branch } }, { triggerTurn: true });
    },
  });

  pi.registerTool({
    name: TOOL,
    label: "Worktree",
    description: DESCRIPTION,
    parameters: Params,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const branch = ctx.sessionManager.getBranch();
      if (lastToolCallCount(branch) > 1) throw new Error("Call worktree as the only tool call of its message.");
      if (params.action === "enter") {
        if (params.branch === undefined) throw new Error("enter needs `branch`.");
        const reply = await request(ctx.ui, { op: "enter", branch: params.branch }, signal);
        const details: Entered = { action: "enter", cwd: reply.cwd!, base: reply.base!, origin: reply.origin! };
        const text = `Entered the worktree of ${params.branch} at ${details.cwd}, made from ${details.base}. This session continues there.`;
        return { content: [{ type: "text", text }], details, terminate: true };
      }
      const entered = lastEnter(branch);
      if (entered === undefined) throw new Error("This session is not in a worktree that it entered with this tool.");
      const reply = await request(ctx.ui, { op: "exit", base: entered.base, origin: entered.origin }, signal);
      const details: Exited = { action: "exit", cwd: reply.cwd! };
      const text = `Merged into ${entered.base}. This session continues in ${details.cwd}; the worktree is removed.`;
      return { content: [{ type: "text", text }], details, terminate: true };
    },
  });
}
