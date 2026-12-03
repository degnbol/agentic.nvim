// pi extension loaded by agentic.nvim (`pi --extension`): views, which are
// sets of tool calls that pi keeps current and pushes to agentic.nvim as
// deltas. The protocol is in ./views/protocol.ts, the views in
// ./views/registry.ts.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Delta, encode, widgetKey } from "./views/protocol.ts";
import { type ToolEvent, toolEvents } from "./views/replay.ts";
import { OpenViews } from "./views/state.ts";

const USAGE = "Usage: /view open|close <id>";

/**
 * Sends the deltas of each view.
 * @param ctx The extension context.
 * @param changes The deltas per view id.
 */
function push(ctx: ExtensionContext, changes: Map<string, Delta[]>): void {
  for (const [id, deltas] of changes) ctx.ui.setWidget(widgetKey(id), encode(deltas));
}

/**
 * Registers `/view` and the handlers that keep the open views current.
 * @param pi The extension API.
 */
export default function (pi: ExtensionAPI): void {
  const views = new OpenViews();
  // End events of this turn. With parallel tool execution, pi saves the
  // toolResult messages only when every call of the batch has ended, so a
  // view opened in between replays these from here.
  let unsavedEnds: ToolEvent[] = [];

  /**
   * The tool events so far: those of the branch, then the end events of this
   * turn that the branch does not hold yet.
   * @param ctx The extension context.
   * @returns The tool events.
   */
  function history(ctx: ExtensionContext): ToolEvent[] {
    const saved = toolEvents(ctx.sessionManager.getBranch());
    const ended = new Set(saved.filter((event) => event.phase === "end").map((event) => event.toolCallId));
    return [...saved, ...unsavedEnds.filter((event) => !ended.has(event.toolCallId))];
  }

  pi.registerCommand("view", {
    description: "Open or close a view of the session.",
    handler: async (args, ctx) => {
      const [action, id, ...rest] = args.trim().split(/\s+/);
      if (id === undefined || rest.length > 0) {
        ctx.ui.notify(USAGE, "error");
      } else if (action === "open") {
        const deltas = views.open(id, history(ctx));
        if (deltas) ctx.ui.setWidget(widgetKey(id), encode(deltas));
        else ctx.ui.notify(`Unknown view: ${id}`, "error");
      } else if (action === "close") {
        if (views.close(id)) ctx.ui.setWidget(widgetKey(id), undefined);
      } else {
        ctx.ui.notify(USAGE, "error");
      }
    },
  });

  /**
   * Applies a tool event of the model's own calls to the open views.
   * @param event The tool event; ignored when `parentToolCallId` is set.
   * @param ctx The extension context.
   */
  function onTool(event: ToolEvent & { parentToolCallId?: string }, ctx: ExtensionContext): void {
    if (event.parentToolCallId !== undefined) return;
    const { phase, toolCallId, toolName, args, isError } = event;
    const toolEvent: ToolEvent = { phase, toolCallId, toolName, args, isError };
    if (phase === "end") unsavedEnds.push(toolEvent);
    push(ctx, views.apply(toolEvent));
  }

  pi.on("tool_execution_start", (event, ctx) => onTool({ ...event, phase: "start" }, ctx));
  pi.on("tool_execution_end", (event, ctx) => onTool({ ...event, phase: "end" }, ctx));
  pi.on("turn_end", () => {
    unsavedEnds = [];
  });
  pi.on("session_tree", (_event, ctx) => {
    unsavedEnds = [];
    push(ctx, views.reopenAll(history(ctx)));
  });
}
