import {
  DefinitionRequest,
  DocumentSymbolRequest,
  HoverRequest,
  ImplementationRequest,
  type Position,
  type ProtocolRequestType,
  ReferencesRequest,
  WorkspaceSymbolRequest,
} from "vscode-languageserver-protocol/node";
import { formatHover, formatLocations, formatSymbols } from "./format.ts";

/** The operations of the `lsp` tool, named as in Claude Code's LSP tool. */
export type Operation = "goToDefinition" | "findReferences" | "hover" | "documentSymbol" | "workspaceSymbol" | "goToImplementation";

/**
 * An LSP request with the formatter of its reply. The parameter and reply
 * types differ per request, so a list of requests holds them as `any`.
 */
export type Request = {
  // biome-ignore lint/suspicious/noExplicitAny: the parameter and reply types differ per request.
  type: ProtocolRequestType<any, any, unknown, unknown, unknown>;
  params: object;
  /** Formats the reply, with paths relative to the canonical `cwd` where under it. */
  // biome-ignore lint/suspicious/noExplicitAny: the reply type differs per request.
  format: (result: any, cwd: string) => string;
};

/**
 * Returns the LSP request of an operation. `findReferences` includes the declaration.
 *
 * Args:
 *     uri: The URI of the document the operation is on.
 *     position: The 0-based position in the document. Needed by all
 *         operations but `documentSymbol` and `workspaceSymbol`.
 *     query: The symbol query. Needed by `workspaceSymbol`.
 *
 * Returns:
 *     The request type, its parameters and the formatter of its reply.
 *
 * Throws:
 *     When `position` or `query` is missing for an operation that needs it.
 */
export function toRequest(operation: Operation, uri: string, position: Position | undefined, query: string | undefined): Request {
  const textDocument = { uri };
  const at = () => {
    if (position === undefined) throw new Error(`${operation} needs line and character`);
    return { textDocument, position };
  };
  switch (operation) {
    case "goToDefinition":
      return { type: DefinitionRequest.type, params: at(), format: formatLocations };
    case "findReferences":
      return { type: ReferencesRequest.type, params: { ...at(), context: { includeDeclaration: true } }, format: formatLocations };
    case "hover":
      return { type: HoverRequest.type, params: at(), format: formatHover };
    case "goToImplementation":
      return { type: ImplementationRequest.type, params: at(), format: formatLocations };
    case "documentSymbol":
      return { type: DocumentSymbolRequest.type, params: { textDocument }, format: formatSymbols };
    case "workspaceSymbol":
      if (query === undefined) throw new Error("workspaceSymbol needs query");
      return { type: WorkspaceSymbolRequest.type, params: { query }, format: formatSymbols };
  }
}
