// Messages from other agents to the agent of this pi session.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** A message from one agent to another. */
export type Note = {
  /** The custom message type. */
  customType: "agent-message" | "agent-report";
  text: string;
  /** The sending agent's id. */
  from: string;
};

/**
 * The inbox of one agent. A note to an idle agent starts a turn. A busy agent
 * gets its notes when its run settles. Notes are held outside pi's follow-up
 * queue, so an interrupt that clears that queue does not lose them.
 */
export class Delivery {
  private readonly pi: Pick<ExtensionAPI, "sendMessage">;
  private busy = false;
  private readonly inbox: Note[] = [];

  /** @param pi The API of the receiving agent's session. */
  constructor(pi: Pick<ExtensionAPI, "sendMessage">) {
    this.pi = pi;
  }

  /**
   * Give `note` to the agent, prefixed with the sender's id. Returns without
   * waiting for the turn.
   * @param note The note.
   * @param idle pi streams no run. A run starts streaming before its
   *   `agent_start`, so this covers the time before `startRun`.
   */
  deliver(note: Note, idle: boolean): void {
    if (this.busy || !idle) this.inbox.push(note);
    else this.send([note]);
  }

  /** Mark the agent busy: notes wait until its run settles. */
  startRun(): void {
    this.busy = true;
  }

  /**
   * Mark the agent idle and give it the notes that arrived during its run, in
   * one turn. An aborted run settles too.
   */
  settle(): void {
    this.busy = false;
    const notes = this.inbox.splice(0);
    if (notes.length > 0) this.send(notes);
  }

  /**
   * Add `notes` to the idle agent's conversation and start one turn on them.
   * @param notes The notes, oldest first. Not empty.
   */
  private send(notes: readonly Note[]): void {
    notes.forEach((note, i) => {
      this.pi.sendMessage(
        {
          customType: note.customType,
          content: `From agent ${note.from}:\n\n${note.text}`,
          display: true,
          details: { from: note.from, text: note.text },
        },
        { triggerTurn: i === notes.length - 1, deliverAs: "followUp" },
      );
    });
  }
}
