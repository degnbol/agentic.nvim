import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { toRequest } from "./requests.ts";

const uri = pathToFileURL("/work/a.py").href;
const position = { line: 2, character: 4 };
const at = { textDocument: { uri }, position };

test("toRequest gives the method and parameters of each operation", () => {
  const cases: [Parameters<typeof toRequest>[0], string, object][] = [
    ["goToDefinition", "textDocument/definition", at],
    ["findReferences", "textDocument/references", { ...at, context: { includeDeclaration: true } }],
    ["hover", "textDocument/hover", at],
    ["goToImplementation", "textDocument/implementation", at],
    ["documentSymbol", "textDocument/documentSymbol", { textDocument: { uri } }],
    ["workspaceSymbol", "workspace/symbol", { query: "Foo" }],
  ];
  for (const [operation, method, params] of cases) {
    const request = toRequest(operation, uri, position, "Foo");
    assert.deepEqual([request.type.method, request.params], [method, params], operation);
  }
});

test("toRequest throws when a needed position or query is missing", () => {
  for (const operation of ["goToDefinition", "findReferences", "hover", "goToImplementation"] as const) {
    assert.throws(() => toRequest(operation, uri, undefined, "Foo"), /line and character/, operation);
  }
  assert.throws(() => toRequest("workspaceSymbol", uri, position, undefined), /query/);
  assert.doesNotThrow(() => toRequest("documentSymbol", uri, undefined, undefined));
});
