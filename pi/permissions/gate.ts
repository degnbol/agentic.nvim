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
 * synchronously, as pi's event bus does not await listeners. All thunks run in
 * push order, also the thunks after a block. A thunk that rejects is a block.
 * A gate may change `event.input`: the decision reads it after the gates.
 */
export type GateCheck = {
  event: ToolCallEvent;
  ctx: ExtensionContext;
  /** One thunk per gate. */
  gates: (() => Promise<ToolCallEventResult | undefined>)[];
};

/**
 * Returns the result text of a blocked tool call: a line that says the call
 * did not run, then `reason`. The agent gets only this text as the result.
 *
 * @param toolName The name of the blocked tool.
 * @param reason Why the call was blocked, and what to do next.
 *
 * @returns The not-run line, then a newline and `reason` when it is not empty.
 */
export function blockedReason(toolName: string, reason?: string): string {
  const line = `Not run: this ${toolName} call was blocked, so it changed nothing.`;
  return reason ? `${line}\n${reason}` : line;
}

/**
 * Returns the result of a gate, or on a rejection a block with the error
 * message as reason, as pi treats a `tool_call` handler that throws.
 *
 * @param gate Runs the gate.
 */
async function settled(gate: () => Promise<ToolCallEventResult | undefined>): Promise<ToolCallEventResult | undefined> {
  try {
    return await gate();
  } catch (error) {
    return { block: true, reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Asks the gates that listen to `gate:check` about a tool call.
 *
 * @param events The event bus of the extensions.
 * @param event The tool call.
 * @param ctx The handler context.
 *
 * @returns One block that merges the blocks of all gates, or undefined when no
 *          gate blocks. Its `reason` is the non-empty reasons in push order,
 *          separated by a blank line, and is absent when no block has a
 *          reason. It sets `terminate` when a block sets it. A thunk that
 *          rejects is a block with the error message as reason, as pi treats
 *          a `tool_call` handler that throws.
 */
export async function gateBlock(
  events: ExtensionAPI["events"],
  event: ToolCallEvent,
  ctx: ExtensionContext,
): Promise<ToolCallEventResult | undefined> {
  const check: GateCheck = { event, ctx, gates: [] };
  events.emit(GATE_CHANNEL, check);
  const blocks: ToolCallEventResult[] = [];
  for (const gate of check.gates) {
    const result = await settled(gate);
    if (result?.block) blocks.push(result);
  }
  if (blocks.length === 0) return undefined;
  const reason = blocks
    .map((b) => b.reason)
    .filter(Boolean)
    .join("\n\n");
  const joined: ToolCallEventResult = { block: true };
  if (reason) joined.reason = reason;
  if (blocks.some((b) => b.terminate)) joined.terminate = true;
  return joined;
}

/**
 * The property key, set to true, of each `tool_call` handler that
 * `registerGate` registers: a test checks with it that an extension's
 * `tool_call` handlers all go through `registerGate`.
 */
export const GATED = Symbol("gated");

/**
 * Registers `gate` as a `gate:check` listener and as a `tool_call` handler.
 * The gate runs once per tool call, on whichever asks first; the other gets
 * the same result. The `tool_call` handler prefixes the reason of a block
 * with the not-run line of `blockedReason`, and turns a throw into a block
 * with the error message. Without a `gate:check` emitter,
 * as when the permission extension is not loaded, the `tool_call` handler
 * gates alone.
 *
 * @param pi The extension API.
 * @param gate Returns a block for a call it stops. A throw blocks the call, as
 *             it does in a `tool_call` handler.
 */
export function registerGate(
  pi: ExtensionAPI,
  gate: (event: ToolCallEvent, ctx: ExtensionContext) => Promise<ToolCallEventResult | undefined> | ToolCallEventResult | undefined,
): void {
  const runs = new Map<string, Promise<ToolCallEventResult | undefined>>();
  function run(event: ToolCallEvent, ctx: ExtensionContext): Promise<ToolCallEventResult | undefined> {
    let result = runs.get(event.toolCallId);
    if (result === undefined) {
      // The Promise executor turns a synchronous throw into a rejection.
      result = new Promise((resolve) => resolve(gate(event, ctx)));
      runs.set(event.toolCallId, result);
    }
    return result;
  }
  pi.events.on(GATE_CHANNEL, (data) => {
    const check = data as GateCheck;
    check.gates.push(() => run(check.event, check.ctx));
  });
  // pi uses the first block of the `tool_call` handlers, in extension load
  // order, so this block can reach the agent before the permission extension's.
  async function handle(event: ToolCallEvent, ctx: ExtensionContext): Promise<ToolCallEventResult | undefined> {
    const result = await settled(() => run(event, ctx));
    return result?.block ? { ...result, reason: blockedReason(event.toolName, result.reason) } : result;
  }
  pi.on("tool_call", Object.assign(handle, { [GATED]: true }));
  pi.on("tool_execution_end", (event) => {
    runs.delete(event.toolCallId);
  });
}
