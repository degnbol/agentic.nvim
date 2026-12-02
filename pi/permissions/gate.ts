// The gate check: extensions that must act on a tool call before the
// permission decision. Only type imports, so an extension loaded from source
// can import it without the permission extension's dependencies.
import type { ExtensionAPI, ExtensionContext, ToolCallEvent, ToolCallEventResult } from "@earendil-works/pi-coding-agent";

/**
 * The `pi.events` channel of the gate check, emitted with a `GateCheck`
 * before the decision of each tool call.
 */
export const GATE_CHANNEL = "gate:check";

/**
 * The payload of a `gate:check` event. Each gate pushes one thunk to `gates`
 * synchronously, as pi's event bus does not await listeners. The thunks run
 * in push order until the first block, which blocks the call; a thunk that
 * rejects is a block. A gate may change `event.input`: the decision reads it
 * after the gates.
 */
export type GateCheck = {
  event: ToolCallEvent;
  ctx: ExtensionContext;
  /** One thunk per gate. */
  gates: (() => Promise<ToolCallEventResult | undefined>)[];
};

/**
 * Asks the gates that listen to `gate:check` about a tool call.
 *
 * Args:
 *     events: The event bus of the extensions.
 *     event: The tool call.
 *     ctx: The handler context.
 *
 * Returns:
 *     The first block, in push order, or undefined when no gate blocks. A
 *     rejected thunk is a block with the error message as reason, as pi
 *     treats a `tool_call` handler that throws.
 */
export async function gateBlock(
  events: ExtensionAPI["events"],
  event: ToolCallEvent,
  ctx: ExtensionContext,
): Promise<ToolCallEventResult | undefined> {
  const check: GateCheck = { event, ctx, gates: [] };
  events.emit(GATE_CHANNEL, check);
  for (const gate of check.gates) {
    let result: ToolCallEventResult | undefined;
    try {
      result = await gate();
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : String(error) };
    }
    if (result?.block) return result;
  }
  return undefined;
}
