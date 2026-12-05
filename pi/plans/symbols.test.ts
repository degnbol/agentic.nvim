import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { definitions } from "./symbols.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "symbols-")));
after(() => rmSync(tmp, { recursive: true }));

/** Writes `source` to `name` in the temp dir and returns its definitions. */
function definitionsOf(name: string, source: string) {
  const path = join(tmp, name);
  writeFileSync(path, source);
  return definitions(path);
}

const fixtures: [string, string, string[]][] = [
  [
    "m.lua",
    `local M = {}
function M.bar(a, b) end
function M:baz(c) end
M.qux = function(x) end
local function helper() end
return M
`,
    ["M", "M.bar", "M:baz", "M.qux", "helper"],
  ],
  [
    "values.lua",
    `M.x = 1
M.a = {}
X = 2
function M.f()
  local y = 1
  M.z = 3
end
`,
    ["M.x", "M.a", "X", "M.f"],
  ],
  [
    "values.py",
    `class C:
    x = 1
    y: int

if True:
    A = 1
elif False:
    B = 1
else:
    D = 2

try:
    E = 1
except ImportError:
    F = 2
else:
    G = 3

def f():
    local = 1
`,
    ["C", "C.x", "C.y", "A", "B", "D", "E", "F", "G", "f"],
  ],
  [
    "types.ts",
    `type T = { a: number };
enum E { A }
export const X = 5;
let Y = 1;
class Foo { count: number = 0; bar = () => 1; }
namespace N { export function f() {} }
function g() { const local = 1; }
`,
    ["T", "E", "X", "Y", "Foo", "Foo.count", "Foo.bar", "N", "N.f", "g"],
  ],
  ["values.js", "export const X = 5;\nvar Y = 1;\nfunction g() { const local = 1; }\n", ["X", "Y", "g"]],
  [
    "m.py",
    `X = 1
class C:
    def m(self, a):
        pass

    @staticmethod
    def s():
        pass

def f(x):
    pass
`,
    ["X", "C", "C.m", "C.s", "f"],
  ],
  [
    "m.ts",
    `export function f(a: number): number { return a; }
export class Foo {
    bar(x: string): void {}
}
export interface I { g(): void; }
const h = (y: number) => y;
`,
    ["f", "Foo", "Foo.bar", "I", "I.g", "h"],
  ],
  ["m.tsx", "export function App() { return <div />; }\n", ["App"]],
  [
    "m.js",
    `class C { m() {} }
function f() {}
obj.p = function () {};
`,
    ["C", "C.m", "f", "obj.p"],
  ],
  ["m.mjs", "export const g = () => 1;\n", ["g"]],
  ["nested.lua", "function M.setup()\n  local function inner() end\nend\n", ["M.setup", "inner"]],
  ["nested.py", "def f():\n    def g():\n        pass\n", ["f", "g"]],
  ["multiline.js", "foo\n  .bar = function () {};\n", ["foo.bar"]],
];
for (const [name, source, qualified] of fixtures)
  test(`qualified names in ${name}`, async () => assert.deepEqual((await definitionsOf(name, source))!.map((d) => d.qualified).sort(), [...qualified].sort()));

test("a definition has its bare name, kind, line and first line", async () => {
  const found = (await definitionsOf("d.py", "class C:\n    def m(self, a):\n        pass\n"))!.find((d) => d.qualified === "C.m");
  assert.deepEqual(found, { name: "m", qualified: "C.m", kind: "function", line: 2, signature: "def m(self, a):" });
});

const kinds: [string, string, [string, string][]][] = [
  ["k.lua", "local M = {}\nfunction M:baz(c) end\nM.f = function() end\nM.x = 1\n", [["M", "variable"], ["M:baz", "method"], ["M.f", "function"], ["M.x", "field"]]],
  ["k.ts", "const h = () => 1;\nconst c = 1;\ntype T = 1;\nenum E { A }\nnamespace N {}\nclass C { x = 1; }\n", [
    ["h", "function"], ["c", "constant"], ["T", "type"], ["E", "enum"], ["N", "module"], ["C", "class"], ["C.x", "field"],
  ]],
  ["k.py", "class C:\n    x = 1\n", [["C", "class"], ["C.x", "field"]]],
];
for (const [name, source, expected] of kinds)
  test(`kinds in ${name}`, async () => assert.deepEqual((await definitionsOf(name, source))!.map((d) => [d.qualified, d.kind]), expected));

test("a file with no definitions", async () => assert.deepEqual(await definitionsOf("e.py", "print(1)\n"), []));

test("an unsupported extension", async () => assert.equal(await definitionsOf("m.rb", "def f; end\n"), undefined));
