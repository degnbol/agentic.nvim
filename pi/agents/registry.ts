// The agents of this pi process, shared by every pi session in it.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Note } from "./delivery.ts";

/** The part of an agent's `ExtensionAPI` that other agents use. */
export type AgentAPI = Pick<ExtensionAPI, "sendMessage" | "appendEntry">;

/** A registered agent. */
export type Agent = {
  /** The API of the agent's pi session. */
  pi: AgentAPI;
  /** The id of the agent that spawned it. Undefined for an agent with no spawner. */
  parentId?: string;
  /** A run is in progress. */
  busy: boolean;
  /** Notes held until the run in progress settles. */
  inbox: Note[];
};

/** The custom entry types that agents append to the root agent's session. */
export type RecordType = "agent-spawned" | "agent-error";

// pi loads an extension once per session and can load a new module instance
// for each, so the map is on `globalThis`, not in a module variable.
const KEY = Symbol.for("agentic.agents");

function agents(): Map<string, Agent> {
  const global = globalThis as { [KEY]?: Map<string, Agent> };
  global[KEY] ??= new Map();
  return global[KEY];
}

/**
 * Add an agent with no spawner.
 * @param id The agent's pi session id.
 * @param pi The API of the agent's pi session.
 */
export function register(id: string, pi: AgentAPI): void {
  agents().set(id, { pi, busy: false, inbox: [] });
}

/**
 * Record the agent that spawned `id`.
 * @param id The id of a registered agent.
 * @param parentId The id of the spawning agent.
 * @returns False when `id` is not registered.
 */
export function setParent(id: string, parentId: string): boolean {
  const agent = agents().get(id);
  if (!agent) return false;
  agent.parentId = parentId;
  return true;
}

/**
 * Remove an agent. The agents it spawned keep their `parentId`.
 * @param id The agent's pi session id.
 */
export function unregister(id: string): void {
  agents().delete(id);
}

/**
 * @param id An agent id.
 * @returns The agent, or undefined when `id` is not registered.
 */
export function get(id: string): Agent | undefined {
  return agents().get(id);
}

/**
 * The topmost registered ancestor of an agent.
 * @param id An agent id.
 * @returns The ancestor's id, or `id` when no spawner of `id` is registered.
 */
export function root(id: string): string {
  let current = id;
  for (;;) {
    const parentId = agents().get(current)?.parentId;
    if (parentId === undefined || !agents().has(parentId)) return current;
    current = parentId;
  }
}

/**
 * Append a custom entry to the session of the root agent of `id`. Nothing is
 * appended when `id` is not registered.
 * @param id An agent id.
 * @param customType The entry's type.
 * @param data The entry's data.
 */
export function appendToRoot(id: string, customType: RecordType, data: unknown): void {
  agents().get(root(id))?.pi.appendEntry(customType, data);
}
