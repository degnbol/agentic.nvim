// Messages from other agents to the agent of this pi session.
import type { AgentActivityOutcome, ExtensionAPI } from "@earendil-works/pi-coding-agent";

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
  /** The note's id, from a sender that wants a receipt. */
  id?: string;
  /** The sending process, with `id`. */
  senderPid?: number;
};

/** What became of a note with an id: its agent took it, or its session ended first. */
export type Receipt = {
  kind: "receipt";
  id: string;
  outcome: "taken" | "dropped";
  /** Why, with `dropped`. */
  reason?: string;
};

/** A message on an agent's socket. */
export type PeerMessage = { kind: "note"; note: Note } | Receipt;

/** A custom message for pi's `sendMessage`. */
export type NoteMessage = { customType: string; content: string; display: true; details: Record<string, string> };

/** A message for the agent, with how it reaches a busy agent and whom to send its receipt. */
export type Envelope = {
  message: NoteMessage;
  /** Default `followUp`. */
  deliverAs?: DeliverAs;
  /** The note's id, with `senderPid`. */
  id?: string;
  /** The process to send the receipt to. */
  senderPid?: number;
};

/**
 * Returns `message` as a message on an agent's socket. A note's type is
 * always `agent-message`, whatever the sender wrote, so a peer cannot pose as
 * a child's report.
 *
 * @param message A parsed JSON value.
 * @returns The message.
 * @throws {Error} A field is missing or has the wrong type.
 */
export function peerMessage(message: unknown): PeerMessage {
  if (typeof message !== "object" || message === null) throw new Error("A message is a JSON object.");
  const { kind, id, text, from, title, cwd, deliverAs, senderPid, outcome, reason } = message as Record<string, unknown>;
  if (kind !== "note" && kind !== "receipt") throw new Error("A message's `kind` is `note` or `receipt`.");
  if (typeof id !== "string") throw new Error("A message needs a string `id`.");
  if (kind === "receipt") {
    if (outcome !== "taken" && outcome !== "dropped") throw new Error("A receipt's `outcome` is `taken` or `dropped`.");
    if (reason !== undefined && typeof reason !== "string") throw new Error("A receipt's `reason` is a string.");
    return { kind, id, outcome, reason };
  }
  if (typeof text !== "string") throw new Error("A note needs a string `text`.");
  if (typeof from !== "string") throw new Error("A note needs a string `from`.");
  if (!Number.isInteger(senderPid) || (senderPid as number) <= 0) throw new Error("A note needs a positive integer `senderPid`.");
  if (title !== undefined && typeof title !== "string") throw new Error("A note's `title` is a string.");
  if (cwd !== undefined && typeof cwd !== "string") throw new Error("A note's `cwd` is a string.");
  if (deliverAs !== undefined && deliverAs !== "steer" && deliverAs !== "followUp")
    throw new Error("A note's `deliverAs` is `steer` or `followUp`.");
  return { kind, note: { customType: "agent-message", text, from, title, cwd, deliverAs, id, senderPid: senderPid as number } };
}

/**
 * The inbox of one agent. A note to an idle agent starts a turn. A busy agent
 * gets a `steer` note from pi after its current tool calls, and its
 * `followUp` notes when its run would end: a completed run goes on with
 * them, and an aborted or failed run settles and starts a new run on the
 * first, which goes on with the others. Each follow-up note goes to pi's
 * queue as a message of its own; pi's `followUpMode` decides how many go in
 * one model call.
 *
 * Notes with an id are tracked from their arrival until `taken`. A note
 * with an id that pi's queue held and the agent did not take by the time
 * the run settles was cleared from the queue by an interrupt, and is given
 * again. An abort that keeps pi's queue, as a manual compaction's, gives
 * such a note twice: pi shows extensions no queue of its agent.
 */
export class Delivery {
  private readonly pi: Pick<ExtensionAPI, "sendMessage">;
  private readonly isIdle: () => boolean;
  private busy = false;
  private readonly inbox: Envelope[] = [];
  /** The notes with an id given to pi and not yet taken, by id, with whether they went to pi's queue. */
  private readonly given = new Map<string, { envelope: Envelope; queued: boolean }>();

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
   * Give `envelope` to the agent. Returns without waiting for the turn. A
   * note with the id of a note that waits is ignored, as a retried send.
   * @param envelope The message.
   */
  deliver(envelope: Envelope): void {
    const id = envelope.id;
    if (id !== undefined && (this.given.has(id) || this.inbox.some((e) => e.id === id))) return;
    if (!this.busy && this.isIdle()) this.give(envelope, "followUp");
    else if (envelope.deliverAs === "steer") this.give(envelope, "steer");
    else this.inbox.push(envelope);
  }

  /** Mark the agent busy: follow-up notes wait until its run would end. */
  startRun(): void {
    this.busy = true;
  }

  /**
   * Give the held notes to pi's follow-up queue when the run completed, so
   * the run goes on with them. Otherwise keep them.
   * @param outcome The run's outcome.
   */
  beforeSettle(outcome: AgentActivityOutcome): void {
    if (outcome !== "completed") return;
    for (const envelope of this.inbox.splice(0)) this.give(envelope, "followUp");
  }

  /**
   * Mark the agent idle. Of the notes that wait (the notes pi's queue held
   * and the agent did not take, then the held notes), give the first, which
   * starts a run, and hold the others for that run's end. An aborted run
   * settles too.
   */
  settle(): void {
    this.busy = false;
    const cleared = [...this.given.values()].filter((g) => g.queued).map((g) => g.envelope);
    for (const envelope of cleared) this.given.delete(envelope.id!);
    const [first, ...others] = [...cleared, ...this.inbox.splice(0)];
    this.inbox.push(...others);
    if (first !== undefined) this.give(first, "followUp");
  }

  /**
   * Record that the agent took the note with id `id`.
   * @param id A note id.
   * @returns The note, or undefined when no note with that id waits.
   */
  taken(id: string): Envelope | undefined {
    const entry = this.given.get(id);
    this.given.delete(id);
    return entry?.envelope;
  }

  /**
   * Forget every note that waits.
   * @returns The notes with an id that the agent did not take.
   */
  close(): Envelope[] {
    const untaken = [...[...this.given.values()].map((g) => g.envelope), ...this.inbox.filter((e) => e.id !== undefined)];
    this.given.clear();
    this.inbox.length = 0;
    return untaken;
  }

  /**
   * Give `envelope` to pi: to an idle agent it starts a run, and to a
   * streaming one it goes to the queue of `as`. Its details record `as`.
   * @param envelope The message.
   * @param as The queue.
   */
  private give(envelope: Envelope, as: DeliverAs): void {
    if (envelope.id !== undefined) this.given.set(envelope.id, { envelope, queued: !this.isIdle() });
    const message = { ...envelope.message, details: { ...envelope.message.details, deliverAs: as } };
    this.pi.sendMessage(message, { deliverAs: as, triggerTurn: true });
  }
}

/**
 * Returns the envelope of `note`: its message, its `deliverAs`, and its
 * receipt address.
 * @param note The note.
 * @returns The envelope.
 */
export function envelope(note: Note): Envelope {
  return { message: message(note), deliverAs: note.deliverAs, id: note.id, senderPid: note.senderPid };
}

/**
 * Returns the custom message of `note`: its text under a header that names
 * the sender, and the note's fields as details.
 * @param note The note.
 * @returns The message.
 */
export function message(note: Note): NoteMessage {
  const about = [note.title && `"${note.title}"`, note.cwd && `in ${note.cwd}`].filter(Boolean).join(", ");
  const sender = about ? `agent ${note.from} (${about})` : `agent ${note.from}`;
  const details: Record<string, string> = { from: note.from, text: note.text };
  if (note.title) details.title = note.title;
  if (note.cwd) details.cwd = note.cwd;
  if (note.id) details.id = note.id;
  return { customType: note.customType, content: `From ${sender}:\n\n${note.text}`, display: true, details };
}

/**
 * Returns the message that tells the sender of a note that its receiver did
 * not take it.
 * @param to The receiving agent's id.
 * @param reason Why, a clause such as `the agent started a new session`.
 * @param text The note's text.
 * @returns The message, of type `agent-undelivered`.
 */
export function undelivered(to: string, reason: string, text: string): NoteMessage {
  return {
    customType: "agent-undelivered",
    content: `Message to agent ${to} not delivered: ${reason}.\n\n${text}`,
    display: true,
    details: { to, reason, text },
  };
}
