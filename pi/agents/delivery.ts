// Messages between agents.
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import * as registry from "./registry.ts";

/** A message from one agent to another. */
export type Note = {
  /** The custom message type. */
  customType: "agent-message" | "agent-report";
  text: string;
  /** The sending agent's id. */
  from: string;
};

/**
 * Add `notes` to an idle agent's conversation and start one turn on them.
 * @param agent The receiving agent.
 * @param notes The notes, oldest first. Not empty.
 */
function send(agent: registry.Agent, notes: readonly Note[]): void {
  notes.forEach((note, i) => {
    agent.pi.sendMessage(
      {
        customType: note.customType,
        content: `From agent ${note.from}:\n\n${note.text}`,
        display: true,
        details: { from: note.from },
      },
      { triggerTurn: i === notes.length - 1, deliverAs: "followUp" },
    );
  });
}

/**
 * Give `note` to agent `to`, prefixed with the sender's id. In an idle agent,
 * it starts a turn. A busy agent gets it when its run settles. The note is
 * held outside pi's follow-up queue, so an interrupt that clears that queue
 * does not lose it. Returns without waiting for the turn.
 * @param to The receiving agent's id.
 * @param note The note.
 * @returns False when `to` is not registered.
 */
export function deliver(to: string, note: Note): boolean {
  const target = registry.get(to);
  if (!target) return false;
  if (target.busy) target.inbox.push(note);
  else send(target, [note]);
  return true;
}

/**
 * Mark an agent busy: notes for it wait until its run settles.
 * @param id The agent's id.
 */
export function startRun(id: string): void {
  const agent = registry.get(id);
  if (agent) agent.busy = true;
}

/**
 * Mark an agent idle and give it the notes that arrived during its run, in
 * one turn. An aborted run settles too.
 * @param id The agent's id.
 */
export function settle(id: string): void {
  const agent = registry.get(id);
  if (!agent) return;
  agent.busy = false;
  const notes = agent.inbox.splice(0);
  if (notes.length > 0) send(agent, notes);
}

/**
 * The final reply of a run.
 * @param entries Session entries, oldest first.
 * @returns The text of the last assistant message, its error text when the
 *   request failed, or undefined when there is no assistant message.
 */
export function lastReply(entries: readonly SessionEntry[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const message = entry.message;
    if (message.stopReason === "error") return message.errorMessage ?? "";
    return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  }
  return undefined;
}

/**
 * Send the final reply of a spawned agent's run to its spawner as an
 * "agent-report". Nothing is sent for an aborted run, for a run with no
 * assistant message, for an agent that was not spawned, or to a spawner that
 * is not registered.
 * @param id The agent whose run settled.
 * @param aborted The run ended because it was aborted.
 * @param entries The agent's session branch, oldest first.
 */
export function report(id: string, aborted: boolean, entries: readonly SessionEntry[]): void {
  const parentId = registry.get(id)?.parentId;
  if (aborted || parentId === undefined) return;
  const text = lastReply(entries);
  if (text === undefined) return;
  deliver(parentId, { customType: "agent-report", text, from: id });
}
