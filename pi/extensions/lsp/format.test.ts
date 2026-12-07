import assert from "node:assert/strict";
import { test } from "node:test";
import type { DocumentSymbol } from "vscode-languageserver-protocol/node";
import { formatCalls, formatHover, formatLocations, formatSymbols } from "./format.ts";

const cwd = "/work";
const range = (line: number, character: number) => ({ start: { line, character }, end: { line, character: character + 3 } });

test("formatLocations prints 1-based path:line:column, relative under cwd", () => {
  const cases: [Parameters<typeof formatLocations>[0], string][] = [
    [null, "No results."],
    [[], "No results."],
    [{ uri: "file:///work/src/a.py", range: range(0, 4) }, "src/a.py:1:5"],
    [
      [
        { uri: "file:///work/a.py", range: range(2, 0) },
        { uri: "file:///usr/lib/b.py", range: range(9, 1) },
      ],
      "a.py:3:1\n/usr/lib/b.py:10:2",
    ],
    [[{ targetUri: "file:///work/a.py", targetRange: range(0, 0), targetSelectionRange: range(1, 4) }], "a.py:2:5"],
    [{ uri: "untitled:Untitled-1", range: range(0, 0) }, "untitled:Untitled-1:1:1"],
    [{ uri: "file:///work%20dir/a.py", range: range(0, 0) }, "/work dir/a.py:1:1"],
  ];
  for (const [result, expected] of cases) assert.equal(formatLocations(result, cwd), expected, JSON.stringify(result));
});

test("formatCalls prints each call site once", () => {
  const item = { name: "all", kind: 6 as const, uri: "file:///usr/lib/p.d.ts", range: range(36, 0), selectionRange: range(36, 4) };
  const site = { uri: "file:///work/a.ts", range: range(122, 16) };
  const other = { uri: "file:///work/a.ts", range: range(130, 2) };
  assert.equal(formatCalls([{ item, sites: [site, site, other, site] }], cwd), "Method all /usr/lib/p.d.ts:37:5\n  a.ts:123:17\n  a.ts:131:3");
});

test("formatHover prints the text of the contents", () => {
  const cases: [Parameters<typeof formatHover>[0], string][] = [
    [null, "No results."],
    [{ contents: "" }, "No results."],
    [{ contents: { kind: "markdown", value: "**x**: int" } }, "**x**: int"],
    [{ contents: "plain" }, "plain"],
    [{ contents: ["a", { language: "python", value: "def f(): ..." }] }, "a\n\n```python\ndef f(): ...\n```"],
  ];
  for (const [hover, expected] of cases) assert.equal(formatHover(hover), expected, JSON.stringify(hover));
});

test("formatSymbols prints kind, name and position", () => {
  const documentSymbols: DocumentSymbol[] = [
    {
      name: "Foo",
      kind: 5,
      range: range(0, 0),
      selectionRange: range(0, 6),
      children: [{ name: "bar", kind: 6, range: range(1, 4), selectionRange: range(1, 8) }],
    },
    { name: "main", kind: 12, range: range(5, 0), selectionRange: range(5, 4) },
  ];
  const cases: [Parameters<typeof formatSymbols>[0], string][] = [
    [null, "No results."],
    [[], "No results."],
    [documentSymbols, "Class Foo 1\n  Method bar 2\nFunction main 6"],
    [[{ name: "x", kind: 13, location: { uri: "file:///work/a.py", range: range(3, 0) } }], "Variable x a.py:4"],
    [[{ name: "M", kind: 2, location: { uri: "file:///elsewhere/m.py" } }], "Module M /elsewhere/m.py"],
  ];
  for (const [symbols, expected] of cases) assert.equal(formatSymbols(symbols, cwd), expected, JSON.stringify(symbols));
});
