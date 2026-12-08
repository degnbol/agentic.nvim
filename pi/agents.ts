// pi extension loaded by agentic.nvim (`pi --extension`): agents that spawn,
// message and stop agents. Each agent is a chat session in agentic.nvim on
// its own pi process, and its id is that process's pi session id. The tools
// ask agentic.nvim to run each operation (./agents/host.ts), so they work
// only when agentic.nvim hosts pi. A child agent gets the cwd of its parent,
// the model and thinking level given to spawn_agent or set by its
// definition, else its parent's, and `--agent-parent <parent id>`.
// A child agent's extension sends the report of each run that is not aborted
// to its parent (./agents/report.ts). agentic.nvim delivers notes to an agent as the
// command `/agent-message <JSON of a Note>`. Before a child agent's task,
// agentic.nvim sends `/agent-author`, which marks the next user entry, the task,
// as written by an agent (./agents/prompt-author.ts). spawn_agent can start an agent from an
// agent definition (./agents/definitions.ts); the list of definitions is read
// once, when pi loads this extension.
import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { Type } from "typebox";
import {
  type Definition,
  definitionDirs,
  findDefinition,
  loadDefinitions,
  spawnPrompt,
} from "./agents/definitions.ts";
import { Delivery, type Note } from "./agents/delivery.ts";
import { request } from "./agents/host.ts";
import { PROMPT_AUTHOR_TYPE } from "./agents/prompt-author.ts";
import { reportText } from "./agents/report.ts";
import { THINKING_LEVELS } from "./lib/thinking.ts";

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
  "Start a new agent on `prompt`. It runs in parallel, in your working directory, " +
  "on `model` and `thinking` if given, else on your model and thinking level. " +
  "The call returns at once without its report, and you will be automatically notified when it completes " +
  "— do NOT sleep, poll, or proactively check on its progress. " +
  "Continue with other work or respond to the user instead. " +
  "After launching an agent, you know nothing about its results. " +
  "Never fabricate or predict them in any format — not as prose, summary, or structured output. " +
  "The completion notification arrives in a later turn; it is never something you write yourself. " +
  "If the user asks before it lands, say the agent is still running — give status, not a guess. " +
  "Message it with send_message.";

/**
 * Returns the spawn_agent tool description. It lists each of `definitions` as
 * `- name: description`, as Claude Code's Agent tool lists each `subagent_type`.
 * @param definitions The agent definitions by name.
 * @returns The description.
 */
function spawnDescription(definitions: Map<string, Definition>): string {
  if (definitions.size === 0) return SPAWN_DESCRIPTION;
  const lines = [...definitions.values()].map((d) => `- ${d.name}: ${d.description.replace(/\s+/g, " ").trim()}`);
  return (
    `${SPAWN_DESCRIPTION}\n\n` +
    "Set `agent` to start the agent from a definition: it gets the definition's instructions and skills, " +
    "and the model and thinking level it sets where you give none, and `prompt` is its task. Available agents:\n" +
    lines.join("\n")
  );
}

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
  const dirs = definitionDirs(process.cwd(), homedir());
  const { definitions, problems } = loadDefinitions(dirs);
  /** The skills in the system prompt of the current run. */
  let skills: Skill[] = [];

  // Each child agent is a pi process of its own: only the root agent reports.
  pi.on("session_start", (event, ctx) => {
    if (event.reason !== "startup" || typeof pi.getFlag("agent-parent") === "string") return;
    for (const problem of problems) ctx.ui.notify(`agent definition skipped: ${problem}`, "error");
  });

  pi.registerFlag("agent-parent", {
    description: "The id of the agent that spawned this one.",
    type: "string",
  });

  pi.on("before_agent_start", (event, ctx) => {
    skills = event.systemPromptOptions.skills;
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

  // Sends nothing and starts no turn: the entry becomes the leaf, so the next
  // prompt's user entry is its child.
  pi.registerCommand("agent-author", {
    description: "Mark the next prompt as written by an agent.",
    handler: async () => pi.appendEntry(PROMPT_AUTHOR_TYPE, { author: "agent" }),
  });

  pi.registerTool({
    name: "spawn_agent",
    label: "Spawn agent",
    description: spawnDescription(definitions),
    parameters: Type.Object({
      prompt: Type.String({ description: "The new agent's task." }),
      model: Type.Optional(
        Type.String({
          minLength: 1,
          description: "The new agent's model: `provider/id`, an id, or a pattern that matches one. usage_info lists the available models.",
        }),
      ),
      thinking: Type.Optional(Type.Enum([...THINKING_LEVELS], { description: "The new agent's thinking level." })),
      ...(definitions.size > 0
        ? { agent: Type.Optional(Type.Enum([...definitions.keys()], { description: "The agent definition to start from." })) }
        : {}),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      // Read again, so an edit to the definition applies without a new session.
      const definition = typeof params.agent === "string" ? findDefinition(dirs, params.agent) : undefined;
      const prompt = definition === undefined ? params.prompt : spawnPrompt(definition, skills, params.prompt);
      const model = params.model ?? definition?.model;
      const thinking = params.thinking ?? definition?.thinking;
      const { id } = await request(ctx.ui, { op: "spawn", prompt, model, thinking }, signal);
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
