// pi extension loaded by agentic.nvim (`pi --extension`): agents that spawn,
// message and stop agents. Each agent is a chat session in agentic.nvim on
// its own pi process, and its id is that process's pi session id. The tools
// ask agentic.nvim to run each operation (./agents/host.ts), so they work
// only when agentic.nvim hosts pi. A spawned agent gets the cwd, model and
// thinking level of its spawner, and `--agent-parent <spawner id>`.
// agentic.nvim sends the final reply of each run of a spawned agent to its
// spawner. It delivers notes to an agent as the command
// `/agent-message <JSON of a Note>`.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Delivery, type Note } from "./agents/delivery.ts";
import { request } from "./agents/host.ts";

/**
 * The system prompt section that tells an agent who it is.
 * @param id The agent's id.
 * @param parentId The id of the agent that spawned it, if any.
 * @returns The section text.
 */
function identity(id: string, parentId: string | undefined): string {
  if (parentId === undefined) return `You are agent ${id}.`;
  return `You are agent ${id}, spawned by agent ${parentId}; your final reply is sent to it automatically.`;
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

  pi.registerCommand("agent-message", {
    description: "Deliver a note from another agent (JSON {customType, text, from}).",
    handler: async (args, ctx) => delivery.deliver(JSON.parse(args) as Note, ctx.isIdle()),
  });

  pi.registerTool({
    name: "spawn_agent",
    label: "Spawn agent",
    description:
      "Start a new agent on `prompt`. It runs in parallel, in your working directory, on your model. " +
      "Returns its id at once; its final reply arrives later as a message from it. Message it with send_message.",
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
