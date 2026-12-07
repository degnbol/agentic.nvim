import {
  type CallHierarchyItem,
  CallHierarchyIncomingCallsRequest,
  CallHierarchyOutgoingCallsRequest,
  CallHierarchyPrepareRequest,
  DefinitionRequest,
  DocumentSymbolRequest,
  HoverRequest,
  ImplementationRequest,
  type Position,
  type ProtocolRequestType,
  ReferencesRequest,
  type RequestParam,
  type TextDocumentPositionParams,
  WorkspaceSymbolRequest,
} from "vscode-languageserver-protocol/node";
import { type Call, formatCalls, formatHover, formatLocations, formatSymbols } from "./format.ts";

/** The operations of the `lsp` tool, named as in Claude Code's LSP tool. */
export type Operation =
  | "goToDefinition"
  | "findReferences"
  | "hover"
  | "documentSymbol"
  | "workspaceSymbol"
  | "goToImplementation"
  | "incomingCalls"
  | "outgoingCalls";

/** Sends an LSP request and returns its reply. */
export type Send = <P, R>(type: ProtocolRequestType<P, R, unknown, unknown, unknown>, params: RequestParam<P>) => Promise<R>;

/**
 * Sends the LSP requests of an operation and formats the replies, with paths
 * relative to the canonical `cwd` where under it.
 */
export type Request = (send: Send, cwd: string) => Promise<string>;

/**
 * Returns the LSP requests of an operation. `findReferences` includes the
 * declaration. `incomingCalls` and `outgoingCalls` prepare the call
 * hierarchy at the position, then ask for the calls of each item it gives.
 *
 * @param operation The operation.
 * @param uri The URI of the document the operation is on.
 * @param position The 0-based position in the document. Needed by all
 *                 operations but `documentSymbol` and `workspaceSymbol`.
 * @param query The symbol query. Needed by `workspaceSymbol`.
 *
 * @returns The function that sends the requests and formats the replies.
 *
 * @throws {Error} When `position` or `query` is missing for an operation that needs it.
 */
export function toRequest(operation: Operation, uri: string, position: Position | undefined, query: string | undefined): Request {
  const textDocument = { uri };
  const at = () => {
    if (position === undefined) throw new Error(`${operation} needs line and character`);
    return { textDocument, position };
  };
  switch (operation) {
    case "goToDefinition": {
      const params = at();
      return async (send, cwd) => formatLocations(await send(DefinitionRequest.type, params), cwd);
    }
    case "findReferences": {
      const params = { ...at(), context: { includeDeclaration: true } };
      return async (send, cwd) => formatLocations(await send(ReferencesRequest.type, params), cwd);
    }
    case "hover": {
      const params = at();
      return async (send) => formatHover(await send(HoverRequest.type, params));
    }
    case "goToImplementation": {
      const params = at();
      return async (send, cwd) => formatLocations(await send(ImplementationRequest.type, params), cwd);
    }
    case "documentSymbol":
      return async (send, cwd) => formatSymbols(await send(DocumentSymbolRequest.type, { textDocument }), cwd);
    case "workspaceSymbol": {
      if (query === undefined) throw new Error("workspaceSymbol needs query");
      return async (send, cwd) => formatSymbols(await send(WorkspaceSymbolRequest.type, { query }), cwd);
    }
    case "incomingCalls": {
      const params = at();
      return async (send, cwd) =>
        formatCalls(
          await hierarchyCalls(send, params, async (item) =>
            ((await send(CallHierarchyIncomingCallsRequest.type, { item })) ?? []).map(({ from, fromRanges }) => ({
              item: from,
              sites: fromRanges.map((range) => ({ uri: from.uri, range })),
            })),
          ),
          cwd,
        );
    }
    case "outgoingCalls": {
      const params = at();
      return async (send, cwd) =>
        formatCalls(
          await hierarchyCalls(send, params, async (item) =>
            ((await send(CallHierarchyOutgoingCallsRequest.type, { item })) ?? []).map(({ to, fromRanges }) => ({
              item: to,
              sites: fromRanges.map((range) => ({ uri: item.uri, range })),
            })),
          ),
          cwd,
        );
    }
  }
}

/**
 * Prepares the call hierarchy at a position and returns the calls of each item it gives.
 *
 * @param send Sends the prepare request.
 * @param params The document and the 0-based position in it.
 * @param callsOf Returns the calls of one item.
 *
 * @returns The calls of all items, in the order of the items.
 */
async function hierarchyCalls(send: Send, params: TextDocumentPositionParams, callsOf: (item: CallHierarchyItem) => Promise<Call[]>): Promise<Call[]> {
  const items = (await send(CallHierarchyPrepareRequest.type, params)) ?? [];
  return (await Promise.all(items.map(callsOf))).flat();
}
