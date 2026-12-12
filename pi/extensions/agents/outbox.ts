/** A note that the receiving pi took and that its agent did not yet take. */
export type Sent = {
  /** The note's id. */
  id: string;
  /** The receiving agent's id. */
  to: string;
  /** The receiving agent's process. */
  pid: number;
  text: string;
};

/** The sent notes that wait for a receipt. */
export class Outbox {
  private readonly pending = new Map<string, Sent>();

  /** The number of notes that wait. */
  get size(): number {
    return this.pending.size;
  }

  /**
   * Adds `sent`. A note with the same id is replaced.
   * @param sent The note.
   */
  add(sent: Sent): void {
    this.pending.set(sent.id, sent);
  }

  /**
   * Removes the note with id `id`.
   * @param id A note id.
   * @returns The note, or undefined when none waits with that id.
   */
  take(id: string): Sent | undefined {
    const sent = this.pending.get(id);
    this.pending.delete(id);
    return sent;
  }

  /**
   * Removes the notes whose receiving process is gone.
   * @param exists Whether the process with a pid exists.
   * @returns The removed notes, oldest first.
   */
  takeGone(exists: (pid: number) => boolean): Sent[] {
    const gone = [...this.pending.values()].filter((sent) => !exists(sent.pid));
    for (const sent of gone) this.pending.delete(sent.id);
    return gone;
  }
}
