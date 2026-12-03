// The view protocol between a pi extension and its client (agentic.nvim).
//
// The client sends the command `/view open <id>` or `/view close <id>`. pi
// answers with `ctx.ui.setWidget(widgetKey(id), lines)`, which RPC mode sends
// as an `extension_ui_request` with method `setWidget`. Each line of
// `widgetLines` is one Delta as JSON. Open sends a reset and then the deltas
// of the session so far: adds, and rows for a view with a fold. After that each push holds only the deltas of one event, or a reset
// and the members again when the branch changes (`session_tree`). Close sends
// setWidget without `widgetLines`. Views do not outlive the extension
// instance, so the client must open its views again after `session_start`.

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/**
 * A row: one value, at `key`, of the data that a view folds from events
 * besides its members, e.g. the edit count of a file.
 */
export type Row = { type: "row"; key: string; value: JsonValue };

/**
 * One change to a view. `reset` empties it; `add` and `remove` change its
 * members, which are tool calls; a Row sets the value at its key.
 */
export type Delta =
  | { type: "reset" }
  | { type: "add"; toolCallId: string }
  | { type: "remove"; toolCallId: string }
  | Row;

/**
 * Encodes deltas as the lines of a setWidget call.
 * @param deltas The deltas, in the order to apply them.
 * @returns One JSON string per delta.
 */
export function encode(deltas: Delta[]): string[] {
  return deltas.map((delta) => JSON.stringify(delta));
}

/**
 * The setWidget key of a view.
 * @param id The view id, e.g. `tool:bash`.
 * @returns `agentic-view:<id>`.
 */
export function widgetKey(id: string): string {
  return `agentic-view:${id}`;
}
