// pi extension loaded by agentic.nvim (`pi --extension`): every tool call
// goes to the client for a permission decision before it runs. The client
// reads the select's title (a prefix, then JSON of the call and `cwd`, the
// directory pi's tools run the call in) and answers with one of the option
// ids.
//
// A patched pi-claude-bridge emits Claude Code's auto mode verdict for each
// tool call on `claude-bridge:safeguard` before pi's `tool_call`. The title
// JSON carries it as `safeguard`.
//
// pi runs `tool_call` handlers in load order and loads `--extension` paths
// first, so this handler runs before the gates of other extensions. Before
// the select, it emits `gate:check` on `pi.events` with the payload
// `GateCheck`: each gate pushes a thunk to `gates` synchronously (pi's event
// bus does not await listeners), and the thunks run in push order until the
// first block, which blocks the call without a select. A `tool_call` handler
// that does not listen to `gate:check` runs only after the user answers. The
// listeners' side defines the same contract; a test on each side pins it.
import type { ExtensionAPI, ExtensionContext, ToolCallEvent, ToolCallEventResult } from "@earendil-works/pi-coding-agent";

const TITLE_PREFIX = "agentic-permission:";
const OPTION_IDS = ["allow_once", "allow_always", "reject_once", "reject_always"];
/** The `pi.events` channel of the check. */
export const GATE_CHANNEL = "gate:check";

type Safeguard = { outcome: string; citedRule?: string };

/** The payload of a `gate:check` event. */
export type GateCheck = {
  event: ToolCallEvent;
  ctx: ExtensionContext;
  /** One thunk per gate, which the listeners push to and `gateBlock` runs. */
  gates: (() => Promise<ToolCallEventResult | undefined>)[];
};

/**
 * Asks the gates that listen to `gate:check` about a tool call.
 *
 * Args:
 *     pi: The extension API.
 *     event: The tool call.
 *     ctx: The handler context.
 *
 * Returns:
 *     The first block, in push order, or undefined when no gate blocks. A
 *     rejected thunk is a block with the error message as reason, as pi
 *     treats a `tool_call` handler that throws.
 */
async function gateBlock(pi: ExtensionAPI, event: ToolCallEvent, ctx: ExtensionContext): Promise<ToolCallEventResult | undefined> {
  const check: GateCheck = { event, ctx, gates: [] };
  pi.events.emit(GATE_CHANNEL, check);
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

export default function (pi: ExtensionAPI) {
  const safeguards = new Map<string, Safeguard>();

  pi.events.on("claude-bridge:safeguard", (data) => {
    const { toolCallId, outcome, citedRule } = data as Safeguard & { toolCallId: string };
    safeguards.set(toolCallId, { outcome, citedRule });
  });
  pi.on("turn_end", () => safeguards.clear());

  pi.on("tool_call", async (event, ctx) => {
    const safeguard = safeguards.get(event.toolCallId);
    safeguards.delete(event.toolCallId);
    const block = await gateBlock(pi, event, ctx);
    if (block) return block;
    // After the gates, which may change `event.input`.
    const title =
      TITLE_PREFIX +
      JSON.stringify({
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        input: event.input,
        cwd: ctx.cwd,
        safeguard,
      });
    const choice = await ctx.ui.select(title, OPTION_IDS, {
      signal: ctx.signal,
      blockedKind: "permission",
    });
    if (choice !== "allow_once" && choice !== "allow_always") {
      return { block: true, reason: "Rejected in agentic.nvim" };
    }
  });
}
