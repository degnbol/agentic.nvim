import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DocumentSymbol, Location, SymbolInformation } from "vscode-languageserver-protocol/node";
import { definitionLocations, groupByDefinition, isDocument, lastQualifierPart, matchesQualifier, NAMING_FILES, namesLanguage, splitSymbol, symbolAt } from "./resolve.ts";

const range = (line: number, character: number, length = 3) => ({ start: { line, character }, end: { line, character: character + length } });
const location = (path: string, line: number): Location => ({ uri: `file://${path}`, range: range(line, 0) });
const match = (line: number) => ({ file: "/w/use.lua", line, character: 4 });

test("splitSymbol splits at the last ::, else the last . or :", () => {
  const cases: [string, string | undefined, string][] = [
    ["a.b:c", "a.b", "c"],
    ["Foo::bar", "Foo", "bar"],
    ["bar", undefined, "bar"],
    [":bar", undefined, "bar"],
  ];
  for (const [symbol, qualifier, name] of cases) assert.deepEqual(splitSymbol(symbol), { qualifier, name }, symbol);
  for (const symbol of ["", "Foo:", "Foo::", "a."]) assert.throws(() => splitSymbol(symbol), /no name/, symbol);
});

test("definitionLocations gives a link's target with the range of its name", () => {
  const plain = location("/w/a.lua", 1);
  assert.deepEqual(definitionLocations(null), []);
  assert.deepEqual(definitionLocations(plain), [plain]);
  assert.deepEqual(definitionLocations([{ targetUri: "file:///w/b.lua", targetRange: range(0, 0, 20), targetSelectionRange: range(2, 9) }]), [
    { uri: "file:///w/b.lua", range: range(2, 9) },
  ]);
});

test("groupByDefinition makes one symbol of definitions that share a reply", () => {
  const foo = location("/w/foo.lua", 1);
  const bar = location("/w/bar.lua", 1);
  const baz = location("/w/baz.lua", 1);
  const { symbols, unresolved } = groupByDefinition([
    { match: match(0), definitions: [foo] },
    { match: match(1), definitions: [baz] },
    { match: match(2), definitions: [foo, bar] },
    { match: match(3), definitions: [] },
    { match: match(4), definitions: [bar] },
  ]);
  assert.deepEqual(symbols, [
    { definitions: [foo, bar], matches: [match(0), match(2), match(4)] },
    { definitions: [baz], matches: [match(1)] },
  ]);
  assert.deepEqual(unresolved, [match(3)]);
});

test("symbolAt finds the symbol named at a position, with its parent", () => {
  const document: DocumentSymbol[] = [
    { name: "Foo", kind: 5, range: range(0, 0, 40), selectionRange: range(0, 6), children: [{ name: "bar", kind: 6, range: range(0, 10, 20), selectionRange: range(0, 14) }] },
    { name: "main", kind: 12, range: range(5, 0, 20), selectionRange: range(5, 4) },
  ];
  assert.deepEqual(symbolAt(document, { line: 0, character: 15 }), { kind: 6, name: "bar", parentName: "Foo" });
  assert.deepEqual(symbolAt(document, { line: 5, character: 4 }), { kind: 12, name: "main", parentName: undefined });
  assert.equal(symbolAt(document, { line: 0, character: 35 }), undefined);

  const information: SymbolInformation[] = [
    { name: "Foo", kind: 5, location: { uri: "file:///w/a.py", range: range(0, 0, 40) } },
    { name: "bar", kind: 6, containerName: "Foo", location: { uri: "file:///w/a.py", range: range(0, 10, 20) } },
  ];
  assert.deepEqual(symbolAt(information, { line: 0, character: 14 }), { kind: 6, name: "bar", parentName: "Foo" });
  assert.deepEqual(symbolAt(information, { line: 0, character: 2 }), { kind: 5, name: "Foo", parentName: undefined });
});

test("matchesQualifier accepts the qualifier and a separator before the name", () => {
  const cases: [string, string, number, boolean][] = [
    ["Foo", "function Foo:bar()", 13, true],
    ["Foo", "Foo.bar = function()", 4, true],
    ["a.Foo", "function a.Foo:bar()", 15, true],
    ["Foo", "void Foo::bar() {", 10, true],
    ["Foo", "function Baz:bar()", 13, false],
    ["Foo", "function XFoo:bar()", 14, false],
    ["Foo", "    def bar(self):", 8, false],
  ];
  for (const [qualifier, line, character, expected] of cases) assert.equal(matchesQualifier(qualifier, line, character), expected, `${qualifier} ${line}`);
});

test("lastQualifierPart gives the part after the last separator", () => {
  for (const [qualifier, part] of [["Foo", "Foo"], ["mod.Foo", "Foo"], ["ns::Foo", "Foo"], ["a.b:Foo", "Foo"]]) assert.equal(lastQualifierPart(qualifier), part, qualifier);
});

test("namesLanguage pairs documents with every language and paired files with theirs", () => {
  const cases: [string, string, boolean][] = [
    ["/w/README.md", "lua", true],
    ["/w/doc/x.txt", "python", true],
    ["/w/plugin/x.vim", "lua", true],
    ["/w/plugin/x.vim", "python", false],
    ["/w/Makefile", "python", true],
    ["/w/src/x.R", "c", true],
    ["/w/Cargo.toml", "rust", true],
    ["/w/src/x.py", "lua", false],
  ];
  for (const [file, languageId, expected] of cases) assert.equal(namesLanguage(file, languageId), expected, `${file} ${languageId}`);
});

test("isDocument matches documents by file name, in any case", () => {
  for (const [file, expected] of [["/w/README.md", true], ["/w/doc/x.TXT", true], ["/w/x.lua", false], ["/w/Makefile", false]] as const) {
    assert.equal(isDocument(file), expected, file);
  }
});

const serversJson = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "lsp/servers.json");

test("NAMING_FILES has an entry for every language id of servers.json", { skip: !existsSync(serversJson) && "no servers.json" }, () => {
  const servers: Record<string, { extensionToLanguage: Record<string, string> }> = JSON.parse(readFileSync(serversJson, "utf8"));
  const languageIds = new Set(Object.values(servers).flatMap((server) => Object.values(server.extensionToLanguage)));
  assert.deepEqual(
    [...languageIds].filter((id) => !(id in NAMING_FILES.byLanguage)),
    [],
  );
});
