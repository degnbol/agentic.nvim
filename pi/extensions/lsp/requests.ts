import {
  type CallHierarchyItem,
  CallHierarchyIncomingCallsRequest,
  CallHierarchyOutgoingCallsRequest,
  CallHierarchyPrepareRequest,
  DefinitionRequest,
  DocumentSymbolRequest,
  HoverRequest,
  ImplementationRequest,
  type Location,
  type Position,
  type ProtocolRequestType,
  ReferencesRequest,
  type RequestParam,
  type TextDocumentPositionParams,
  WorkspaceSymbolRequest,
} from "vscode-languageserver-protocol/node";
import { type Call, formatCalls, formatHover, formatLocations, formatSymbols } from "./format.ts";

/** The operations of the `lsp` tool. */
export type Operation =
  | "goToDefinition"
  | "findReferences"
  | "hover"
  | "documentSymbol"
  | "workspaceSymbol"
  | "goToImplementation"
  | "incomingCalls"
  | "outgoingCalls";

/** The operations that list the uses of a symbol. */
export type UseOperation = "findReferences" | "incomingCalls";

/** Sends an LSP request and returns its reply. */
export type Send = <P, R>(type: ProtocolRequestType<P, R, unknown, unknown, unknown>, params: RequestParam<P>) => Promise<R>;

/**
 * Sends the LSP requests of an operation and formats the replies, with paths
 * relative to the canonical `cwd` where under it.
 */
export type Request = (send: Send, cwd: string) => Promise<string>;

/**
 * Returns the LSP requests of an operation. `outgoingCalls` prepares the
 * call hierarchy at the position, then asks for the calls of each item it gives.
 *
 * @param operation The operation.
 * @param uri The URI of the document the operation is on.
 * @param position The 0-based position in the document. Needed by all
 *                 operations but `documentSymbol` and `workspaceSymbol`.
 * @param symbol The symbol query. Needed by `workspaceSymbol`.
 *
 * @returns The function that sends the requests and formats the replies.
 *
 * @throws {Error} When `position` or `symbol` is missing for an operation that needs it.
 */
export function toRequest(operation: Exclude<Operation, UseOperation>, uri: string, position: Position | undefined, symbol: string | undefined): Request {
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
      if (symbol === undefined) throw new Error("workspaceSymbol needs symbol");
      return async (send, cwd) => formatSymbols(await send(WorkspaceSymbolRequest.type, { query: symbol }), cwd);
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
 * Returns the references of the symbol at a position, with its declaration.
 *
 * @param send Sends the request.
 * @param params The document and the 0-based position in it.
 *
 * @returns The locations of the references and the declaration.
 */
export async function references(send: Send, params: TextDocumentPositionParams): Promise<Location[]> {
  return (await send(ReferencesRequest.type, { ...params, context: { includeDeclaration: true } })) ?? [];
}

/**
 * Returns the callers of the function at a position, with their call sites:
 * prepares the call hierarchy there, then asks for the incoming calls of each
 * item it gives.
 *
 * @param send Sends the requests.
 * @param params The document and the 0-based position in it.
 *
 * @returns One call per caller, with its call sites.
 */
export async function incomingCalls(send: Send, params: TextDocumentPositionParams): Promise<Call[]> {
  return hierarchyCalls(send, params, async (item) =>
    ((await send(CallHierarchyIncomingCallsRequest.type, { item })) ?? []).map(({ from, fromRanges }) => ({
      item: from,
      sites: fromRanges.map((range) => ({ uri: from.uri, range })),
    })),
  );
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
