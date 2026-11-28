// pi extension: agents that spawn and send messages to agents. An agent is a
// pi session in this process, and its id is the session id. A spawned agent
// runs in parallel with the cwd, model and thinking level of its spawner and
// the `--extension` list of this process. It sends its final reply to its
// spawner. Any agent can send a message to any agent by id. Spawn and error
// entries go to the session of the root agent, the session that the RPC
// client reads.
import {
  type AgentSessionRuntime,
  type AgentSessionRuntimeDiagnostic,
  type CreateAgentSessionRuntimeFactory,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  parseArgs,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { deliver, report, settle, startRun } from "./agents/delivery.ts";
import { endAgent } from "./agents/lifetime.ts";
import * as registry from "./agents/registry.ts";

/**
 * Start a pi session runtime for a new agent spawned by the agent of `ctx`,
 * and register its spawner. The new session loads the `--extension` values
 * of this process; a relative path resolves against the spawner's cwd.
 * @param pi The spawning agent's API.
 * @param ctx The spawning agent's context.
 * @returns The runtime. Its session is the new agent.
 * @throws When an extension of the new session fails to load, or when the new
 *   session does not load this extension. The runtime is disposed first.
 */
async function spawnRuntime(pi: ExtensionAPI, ctx: ExtensionContext): Promise<AgentSessionRuntime> {
  const parentId = ctx.sessionManager.getSessionId();
  const model = ctx.model;
  const thinkingLevel = pi.getThinkingLevel();
  const projectTrusted = ctx.isProjectTrusted();
  const additionalExtensionPaths = parseArgs(process.argv.slice(2)).extensions;
  const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted }),
      resourceLoaderOptions: { additionalExtensionPaths },
    });
    const created = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model, thinkingLevel });
    const loadErrors = services.resourceLoader.getExtensions().errors.map(
      ({ path, error }): AgentSessionRuntimeDiagnostic => ({ type: "error", message: `${path}: ${error}` }),
    );
    return { ...created, services, diagnostics: [...services.diagnostics, ...loadErrors] };
  };
  const runtime = await createAgentSessionRuntime(createRuntime, {
    cwd: ctx.cwd,
    agentDir: getAgentDir(),
    sessionManager: SessionManager.create(ctx.cwd),
  });
  const id = runtime.session.sessionId;
  try {
    const errors = runtime.diagnostics.filter((diagnostic) => diagnostic.type === "error");
    if (errors.length > 0) throw new Error(errors.map((diagnostic) => diagnostic.message).join("\n"));
    await runtime.session.bindExtensions({
      uiContext: ctx.ui,
      mode: ctx.mode,
      onError: (error) => registry.appendToRoot(id, "agent-error", { id, ...error }),
    });
    if (!registry.setParent(id, parentId)) throw new Error("The spawned agent did not load agents.ts.");
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
  return runtime;
}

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
  const spawned: AgentSessionRuntime[] = [];

  pi.on("session_start", (_event, ctx) => {
    registry.register(ctx.sessionManager.getSessionId(), pi);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    await endAgent(ctx.sessionManager.getSessionId(), spawned.splice(0));
  });

  pi.on("before_agent_start", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    event.systemPromptOptions.sections.agent = identity(id, registry.get(id)?.parentId);
  });

  pi.on("agent_start", (_event, ctx) => {
    startRun(ctx.sessionManager.getSessionId());
  });

  pi.on("agent_settled", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    report(id, event.aborted, ctx.sessionManager.getBranch());
    settle(id);
  });

  pi.registerTool({
    name: "spawn_agent",
    label: "Spawn agent",
    description:
      "Start a new agent on `prompt`. It runs in parallel, in your working directory, on your model. " +
      "Returns its id at once; its final reply arrives later as a message from it. Message it with send_message.",
    parameters: Type.Object({ prompt: Type.String({ description: "The new agent's task." }) }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const parentId = ctx.sessionManager.getSessionId();
      const runtime = await spawnRuntime(pi, ctx);
      if (signal?.aborted) {
        await runtime.dispose();
        throw new Error("Aborted.");
      }
      spawned.push(runtime);
      const id = runtime.session.sessionId;
      registry.appendToRoot(parentId, "agent-spawned", { id, parentId, sessionFile: runtime.session.sessionFile });
      deliver(id, { customType: "agent-message", text: params.prompt, from: parentId });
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
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const from = ctx.sessionManager.getSessionId();
      if (!deliver(params.to, { customType: "agent-message", text: params.text, from })) {
        throw new Error(`No agent with id ${params.to}.`);
      }
      return { content: [{ type: "text", text: `Sent to agent ${params.to}.` }], details: {} };
    },
  });
}
