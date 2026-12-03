// The open views of a session and their members.
import type { Delta } from "./protocol.ts";
import { resolveView, type View } from "./registry.ts";
import type { ToolEvent } from "./replay.ts";

// A set, so a call that `open` replays and that is then seen live is added once.
type OpenView = { view: View; members: Set<string> };

/**
 * Applies an event to an open view.
 * @param open The view and its members, which this updates.
 * @param event The tool event.
 * @returns The deltas of the view: an add when the call becomes a member, a
 *   remove when it stops being one, then the rows of the fold.
 */
function step(open: OpenView, event: ToolEvent): Delta[] {
  const deltas: Delta[] = [];
  const isMember = open.view.member(event);
  const wasMember = open.members.has(event.toolCallId);
  if (isMember === true && !wasMember) {
    open.members.add(event.toolCallId);
    deltas.push({ type: "add", toolCallId: event.toolCallId });
  } else if (isMember === false && wasMember) {
    open.members.delete(event.toolCallId);
    deltas.push({ type: "remove", toolCallId: event.toolCallId });
  }
  if (open.view.fold) deltas.push(...open.view.fold(event));
  return deltas;
}

/**
 * The views that are open, by id. Each call is added at most once per view.
 */
export class OpenViews {
  private readonly views = new Map<string, OpenView>();

  /**
   * Opens a view, or opens it again from the start.
   * @param id The view id.
   * @param history The tool events so far.
   * @returns A reset and the deltas of `history`, or undefined for an
   *   unknown id.
   */
  open(id: string, history: ToolEvent[]): Delta[] | undefined {
    const view = resolveView(id);
    if (!view) return undefined;
    const open: OpenView = { view, members: new Set() };
    this.views.set(id, open);
    return [{ type: "reset" }, ...history.flatMap((event) => step(open, event))];
  }

  /**
   * Closes a view.
   * @param id The view id.
   * @returns False when the view was not open.
   */
  close(id: string): boolean {
    return this.views.delete(id);
  }

  /**
   * Opens every open view again from the start, e.g. on another branch.
   * @param history The tool events of the branch.
   * @returns The deltas of `open` per view id.
   */
  reopenAll(history: ToolEvent[]): Map<string, Delta[]> {
    const changes = new Map<string, Delta[]>();
    // `open` stores only ids that resolve, so each opens again.
    for (const id of this.views.keys()) changes.set(id, this.open(id, history)!);
    return changes;
  }

  /**
   * Applies a live event to every open view.
   * @param event The tool event.
   * @returns The deltas per view id, for the views that changed.
   */
  apply(event: ToolEvent): Map<string, Delta[]> {
    const changes = new Map<string, Delta[]>();
    for (const [id, open] of this.views) {
      const deltas = step(open, event);
      if (deltas.length > 0) changes.set(id, deltas);
    }
    return changes;
  }
}
