import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { CallHierarchyItem } from "vscode-languageserver-protocol/node";
import { type Send, toRequest } from "./requests.ts";

const uri = pathToFileURL("/work/a.py").href;
const position = { line: 2, character: 4 };
const at = { textDocument: { uri }, position };

/**
 * Makes a `Send` that records its requests.
 *
 * @param replies The reply per method. A method not in it gets null.
 *
 * @returns `send`, and `sent`, which holds `[method, params]` per request
 *          that `send` got, in order.
 */
function recorder(replies: Record<string, unknown> = {}) {
  const sent: [string, unknown][] = [];
  const send = (async (type: { method: string }, params: unknown) => {
    sent.push([type.method, params]);
    return replies[type.method] ?? null;
  }) as Send;
  return { sent, send };
}

test("toRequest sends the method and parameters of each operation", async () => {
  const cases: [Parameters<typeof toRequest>[0], string, object][] = [
    ["goToDefinition", "textDocument/definition", at],
    ["findReferences", "textDocument/references", { ...at, context: { includeDeclaration: true } }],
    ["hover", "textDocument/hover", at],
    ["goToImplementation", "textDocument/implementation", at],
    ["documentSymbol", "textDocument/documentSymbol", { textDocument: { uri } }],
    ["workspaceSymbol", "workspace/symbol", { query: "Foo" }],
    ["incomingCalls", "textDocument/prepareCallHierarchy", at],
    ["outgoingCalls", "textDocument/prepareCallHierarchy", at],
  ];
  for (const [operation, method, params] of cases) {
    const { sent, send } = recorder();
    assert.equal(await toRequest(operation, uri, position, "Foo")(send, "/work"), "No results.", operation);
    assert.deepEqual(sent, [[method, params]], operation);
  }
});

const range = (line: number, character: number) => ({ start: { line, character }, end: { line, character: character + 3 } });
const item = (name: string, path: string, line: number): CallHierarchyItem => ({
  name,
  kind: 12,
  uri: pathToFileURL(path).href,
  range: range(line, 0),
  selectionRange: range(line, 4),
});
const target = item("target", "/work/a.py", 2);

test("incomingCalls asks for the callers of each prepared item and prints their call sites", async () => {
  const { sent, send } = recorder({
    "textDocument/prepareCallHierarchy": [target],
    "callHierarchy/incomingCalls": [{ from: item("caller", "/work/b.py", 9), fromRanges: [range(11, 2), range(14, 7)] }],
  });
  const text = await toRequest("incomingCalls", uri, position, undefined)(send, "/work");
  assert.deepEqual(sent[1], ["callHierarchy/incomingCalls", { item: target }]);
  assert.equal(text, "Function caller b.py:10:5\n  b.py:12:3\n  b.py:15:8");
});

test("outgoingCalls prints the callees with their call sites in the prepared item's file", async () => {
  const { sent, send } = recorder({
    "textDocument/prepareCallHierarchy": [target],
    "callHierarchy/outgoingCalls": [{ to: item("callee", "/usr/lib/c.py", 0), fromRanges: [range(3, 8)] }],
  });
  const text = await toRequest("outgoingCalls", uri, position, undefined)(send, "/work");
  assert.deepEqual(sent[1], ["callHierarchy/outgoingCalls", { item: target }]);
  assert.equal(text, "Function callee /usr/lib/c.py:1:5\n  a.py:4:9");
});

test("toRequest throws when a needed position or query is missing", () => {
  for (const operation of ["goToDefinition", "findReferences", "hover", "goToImplementation", "incomingCalls", "outgoingCalls"] as const) {
    assert.throws(() => toRequest(operation, uri, undefined, "Foo"), /line and character/, operation);
  }
  assert.throws(() => toRequest("workspaceSymbol", uri, position, undefined), /query/);
  assert.doesNotThrow(() => toRequest("documentSymbol", uri, undefined, undefined));
});
