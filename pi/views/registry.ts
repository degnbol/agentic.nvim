// The views that `/view open <id>` can open.
import type { Row } from "./protocol.ts";
import type { ToolEvent } from "./replay.ts";

/**
 * A view: a set of tool calls, and optional rows folded from events.
 *
 * `member` decides at one phase whether the call of an event is a member.
 * It returns undefined at the other phase, which leaves membership as it is.
 * A view that decides at end adds its members in completion order when live,
 * and in call order on replay.
 *
 * `fold` gets every event, also those of calls that are not members.
 */
export type View = {
  id: string;
  member(event: ToolEvent): boolean | undefined;
  fold?(event: ToolEvent): Row[];
};

/**
 * The view with an id.
 * @param id `tool:<name>`: the calls of tool `<name>`, decided at start.
 *   `failed`: the calls that failed, decided at end.
 * @returns The view, or undefined for any other id.
 */
export function resolveView(id: string): View | undefined {
  if (id === "failed") {
    return { id, member: (event) => (event.phase === "end" ? event.isError === true : undefined) };
  }
  const tool = /^tool:(.+)$/.exec(id)?.[1];
  if (tool !== undefined) {
    return { id, member: (event) => (event.phase === "start" ? event.toolName === tool : undefined) };
  }
  return undefined;
}
