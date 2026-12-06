// pi extension loaded by agentic.nvim (`pi --extension`): agents that spawn,
// message and stop agents. Each agent is a chat session in agentic.nvim on
// its own pi process, and its id is that process's pi session id. The tools
// ask agentic.nvim to run each operation (./agents/host.ts), so they work
// only when agentic.nvim hosts pi. A child agent gets the cwd, model and
// thinking level of its parent, and `--agent-parent <parent id>`.
// A child agent's extension sends the report of each run that is not aborted
// to its parent (./agents/report.ts). agentic.nvim delivers notes to an agent as the
// command `/agent-message <JSON of a Note>`.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Delivery, type Note } from "./agents/delivery.ts";
import { request } from "./agents/host.ts";
import { reportText } from "./agents/report.ts";

/**
 * Adapted from the Claude Code 2.1.332 system prompt sentence on waiting for a
 * background task or monitor. Pi has neither, and an agent has no output to
 * re-read, so "or re-read its output" is dropped.
 */
const WAIT =
  "If the only work left is waiting for an agent you spawned, end your turn now: " +
  "you will be notified when it finishes. Do not poll or sleep while you wait.";

/**
 * Adapted from the background-agent part of the Claude Code 2.1.332 Agent tool
 * description. In pi every agent runs in parallel, so there is no
 * `run_in_background`.
 */
const SPAWN_DESCRIPTION =
  "Start a new agent on `prompt`. It runs in parallel, in your working directory, on your model. " +
  "The call returns at once without its report, and you will be automatically notified when it completes " +
  "— do NOT sleep, poll, or proactively check on its progress. " +
  "Continue with other work or respond to the user instead. " +
  "After launching an agent, you know nothing about its results. " +
  "Never fabricate or predict them in any format — not as prose, summary, or structured output. " +
  "The completion notification arrives in a later turn; it is never something you write yourself. " +
  "If the user asks before it lands, say the agent is still running — give status, not a guess. " +
  "Message it with send_message.";

/**
 * The system prompt section that gives an agent its id, its parent if any,
 * and the rule to end its turn while it waits for an agent it spawned.
 * @param id The agent's id.
 * @param parentId The id of the agent that spawned it, if any.
 * @returns The section text.
 */
function identity(id: string, parentId: string | undefined): string {
  const self =
    parentId === undefined
      ? `You are agent ${id}.`
      : `You are agent ${id}, spawned by agent ${parentId}; your final reply is sent to it automatically.`;
  return `${self} ${WAIT}`;
}

export default function (pi: ExtensionAPI) {
  const delivery = new Delivery(pi);

  pi.registerFlag("agent-parent", {
    description: "The id of the agent that spawned this one.",
    type: "string",
  });

  pi.on("before_agent_start", (event, ctx) => {
    const parentId = pi.getFlag("agent-parent");
    event.systemPromptOptions.sections.agent = identity(
      ctx.sessionManager.getSessionId(),
      typeof parentId === "string" ? parentId : undefined,
    );
  });

  pi.on("agent_start", () => delivery.startRun());
  pi.on("agent_settled", () => delivery.settle());

  // Before settle, so the parent knows a report is due before this agent is
  // idle. An aborted run skips this event and sends no report. A later
  // handler that returns `continue` makes the run go on, and its next
  // settle sends a second report.
  pi.on("agent_before_settle", async (_event, ctx) => {
    if (typeof pi.getFlag("agent-parent") !== "string") return;
    const text = reportText(ctx.sessionManager.getBranch());
    if (text === undefined) return;
    try {
      await request(ctx.ui, { op: "report", text });
    } catch {
      // The dialog was dismissed, or the host is not agentic.nvim.
    }
  });

  pi.registerCommand("agent-message", {
    description: "Deliver a note from another agent (JSON {customType, text, from}).",
    handler: async (args, ctx) => delivery.deliver(JSON.parse(args) as Note, ctx.isIdle()),
  });

  pi.registerTool({
    name: "spawn_agent",
    label: "Spawn agent",
    description: SPAWN_DESCRIPTION,
    parameters: Type.Object({ prompt: Type.String({ description: "The new agent's task." }) }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const { id } = await request(ctx.ui, { op: "spawn", prompt: params.prompt }, signal);
      return { content: [{ type: "text", text: `Spawned agent ${id}.` }], details: { id } };
    },
  });

  pi.registerTool({
    name: "send_message",
    label: "Send message",
    description:
      "Send `text` to the agent with id `to`. It starts a turn in that agent when it is idle, " +
      "else reaches it when its run ends. Does not wait for a reply.",
    parameters: Type.Object({
      to: Type.String({ description: "The receiving agent's id." }),
      text: Type.String(),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      await request(ctx.ui, { op: "send", to: params.to, text: params.text }, signal);
      return { content: [{ type: "text", text: `Sent to agent ${params.to}.` }], details: {} };
    },
  });

  pi.registerTool({
    name: "stop_agent",
    label: "Stop agent",
    description: "Abort the run of an agent that you spawned. The agent stays; send_message starts it again.",
    parameters: Type.Object({ id: Type.String({ description: "The agent's id." }) }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      await request(ctx.ui, { op: "stop", id: params.id }, signal);
      return { content: [{ type: "text", text: `Stopped agent ${params.id}.` }], details: {} };
    },
  });
}
