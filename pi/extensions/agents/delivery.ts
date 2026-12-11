// Messages from other agents to the agent of this pi session.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** When a note reaches a busy agent: pi's delivery choices for a queued message. */
export type DeliverAs = "steer" | "followUp";

/** A message from one agent to another. */
export type Note = {
  /** The custom message type. */
  customType: "agent-message" | "agent-report";
  text: string;
  /** The sending agent's id. */
  from: string;
  /** The sending agent's session title. */
  title?: string;
  /** The sending agent's working directory. */
  cwd?: string;
  /** Default `followUp`. */
  deliverAs?: DeliverAs;
};

/**
 * Returns `message` as a note from a peer agent. Its type is always
 * `agent-message`, whatever the sender wrote, so a peer cannot pose as a
 * child's report.
 *
 * @param message A parsed JSON value.
 * @returns The note.
 * @throws {Error} A field is missing or has the wrong type.
 */
export function peerNote(message: unknown): Note {
  if (typeof message !== "object" || message === null) throw new Error("A note is a JSON object.");
  const { text, from, title, cwd, deliverAs } = message as Record<string, unknown>;
  if (typeof text !== "string") throw new Error("A note needs a string `text`.");
  if (typeof from !== "string") throw new Error("A note needs a string `from`.");
  if (title !== undefined && typeof title !== "string") throw new Error("A note's `title` is a string.");
  if (cwd !== undefined && typeof cwd !== "string") throw new Error("A note's `cwd` is a string.");
  if (deliverAs !== undefined && deliverAs !== "steer" && deliverAs !== "followUp")
    throw new Error("A note's `deliverAs` is `steer` or `followUp`.");
  return { customType: "agent-message", text, from, title, cwd, deliverAs };
}

/**
 * The inbox of one agent. A note to an idle agent starts a turn. A busy agent
 * gets a `steer` note from pi after its current tool calls, and its
 * `followUp` notes when its run settles. Follow-up notes are held outside
 * pi's queue, so an interrupt that clears that queue does not lose them.
 */
export class Delivery {
  private readonly pi: Pick<ExtensionAPI, "sendMessage">;
  private readonly isIdle: () => boolean;
  private busy = false;
  private readonly inbox: Note[] = [];

  /**
   * @param pi The API of the receiving agent's session.
   * @param isIdle Whether pi streams no run. A run starts streaming before
   *   its `agent_start`, so this covers the time before `startRun`.
   */
  constructor(pi: Pick<ExtensionAPI, "sendMessage">, isIdle: () => boolean) {
    this.pi = pi;
    this.isIdle = isIdle;
  }

  /**
   * Give `note` to the agent, prefixed with the sender. Returns without
   * waiting for the turn.
   * @param note The note.
   */
  deliver(note: Note): void {
    if (!this.busy && this.isIdle()) this.send([note]);
    // With triggerTurn: a run that ends before pi takes the steer, as in
    // agent_settled, gets a turn from it.
    else if (note.deliverAs === "steer") this.pi.sendMessage(message(note), { deliverAs: "steer", triggerTurn: true });
    else this.inbox.push(note);
  }

  /** Mark the agent busy: follow-up notes wait until its run settles. */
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
      this.pi.sendMessage(message(note), { triggerTurn: i === notes.length - 1, deliverAs: "followUp" });
    });
  }
}

/**
 * Returns the custom message of `note`: its text under a header that names
 * the sender, and the note's fields as details.
 * @param note The note.
 * @returns The message.
 */
function message(note: Note) {
  const about = [note.title && `"${note.title}"`, note.cwd && `in ${note.cwd}`].filter(Boolean).join(", ");
  const sender = about ? `agent ${note.from} (${about})` : `agent ${note.from}`;
  const details: Record<string, string> = { from: note.from, text: note.text };
  if (note.title) details.title = note.title;
  if (note.cwd) details.cwd = note.cwd;
  return { customType: note.customType, content: `From ${sender}:\n\n${note.text}`, display: true, details };
}
