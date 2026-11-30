import assert from "node:assert/strict";
import { test } from "node:test";
import { keyPaths } from "./config-keys.ts";

const toml = (text: string) => keyPaths(text, "toml");
const ini = (text: string) => keyPaths(text, "ini");
const json = (text: string) => keyPaths(text, "json");

test("toml: prefixes keys with their [table] header", () => {
  assert.deepEqual(toml('[build]\nrustc-wrapper = "x"\njobs = 2\n'), [
    ["build", "rustc-wrapper"],
    ["build", "jobs"],
  ]);
});

test("toml: reads top-level keys before any table", () => {
  assert.deepEqual(toml('name = "a"\n'), [["name"]]);
});

test("toml: splits dotted keys and dotted headers into segments", () => {
  assert.deepEqual(toml("[tool.ruff]\nfix = true\nlint.select = []\n"), [
    ["tool", "ruff", "fix"],
    ["tool", "ruff", "lint", "select"],
  ]);
});

test("toml: reads a quoted key as one segment", () => {
  assert.deepEqual(toml('"a.b" = 1\n'), [["a.b"]]);
  assert.deepEqual(toml("[x]\n'c.d' = 1\n"), [["x", "c.d"]]);
});

test("toml: decodes escapes in a basic-string key, TOML-only escapes included", () => {
  assert.deepEqual(toml('"\\u0062uild" = 1\n'), [["build"]]);
  assert.deepEqual(toml('"\\U00000062uild" = 1\n"\\e" = 2\n'), [["build"], ["\x1b"]]);
});

test("toml: reads [[array table]] keys without an index", () => {
  assert.deepEqual(toml('[[bin]]\nname = "a"\n[[bin]]\nname = "b"\npath = "p"\n'), [
    ["bin", "name"],
    ["bin", "path"],
  ]);
});

test("toml: flattens inline tables", () => {
  assert.deepEqual(toml("x = { y = 1, z = { w = 2 } }\n"), [
    ["x", "y"],
    ["x", "z", "w"],
  ]);
});

test("toml: flattens inline tables inside arrays", () => {
  assert.deepEqual(toml('hooks = [ { cmd = "a" }, { cmd = "b", args = [] } ]\n'), [
    ["hooks", "cmd"],
    ["hooks", "args"],
  ]);
});

test("toml: ends a path at an array of plain values or a date", () => {
  assert.deepEqual(toml('select = [ "E", "F" ]\n'), [["select"]]);
  assert.deepEqual(toml("d = 1979-05-27\n"), [["d"]]);
});

test("toml: still yields the path of an empty table", () => {
  assert.deepEqual(toml("inline = {}\nlist = []\n[empty]\n"), [["inline"], ["list"], ["empty"]]);
});

test("toml: a table with subtables is no leaf", () => {
  assert.deepEqual(toml("[a]\n[a.b]\nc = 1\n"), [["a", "b", "c"]]);
});

test("toml: reads a key that names an Object property as a key", () => {
  assert.deepEqual(toml("__proto__ = 1\nconstructor.x = 2\n"), [["__proto__"], ["constructor", "x"]]);
});

test("toml: ignores comments", () => {
  assert.deepEqual(toml("# c\n[a] # c\nb = 1 # c\n"), [["a", "b"]]);
});

test("toml: an empty document has no paths", () => {
  assert.deepEqual(toml("# c\n"), []);
});

test("toml: returns undefined on a syntax error or a redefined key", () => {
  assert.equal(toml("a = = 1\n"), undefined);
  assert.equal(toml("[a\nb = 1\n"), undefined);
  assert.equal(toml("a = 1\na = 2\n"), undefined);
  assert.equal(toml("[a]\n[a]\n"), undefined);
});

test("ini: prefixes keys with their section as written", () => {
  assert.deepEqual(ini("[flake8:local-plugins]\nextension = X = m:C\n[mypy]\nplugins: p\n"), [
    ["flake8:local-plugins", "extension"],
    ["mypy", "plugins"],
  ]);
});

test("ini: lowercases keys", () => {
  assert.deepEqual(ini("[Tool]\nAddOpts = -x\n"), [["Tool", "addopts"]]);
});

test("ini: gives every other section the [DEFAULT] keys", () => {
  assert.deepEqual(ini("[DEFAULT]\nplugins = p\n[mypy]\nstrict = True\n"), [
    ["DEFAULT", "plugins"],
    ["mypy", "strict"],
    ["mypy", "plugins"],
  ]);
});

test("ini: reads indented lines as the previous key's value", () => {
  assert.deepEqual(ini("[options]\ninstall_requires =\n    a = 1\n    [b]\n"), [["options", "install_requires"]]);
});

test("ini: ignores comments, blank lines and carriage returns", () => {
  assert.deepEqual(ini("# c\n; c\n\n[s]\n  # c\nk = v\n"), [["s", "k"]]);
  assert.deepEqual(ini("[s]\r\nk = v\r\n"), [["s", "k"]]);
});

test("ini: still yields the path of an empty section", () => {
  assert.deepEqual(ini("[empty]\n"), [["empty"]]);
});

test("ini: returns undefined for a key before any section", () => {
  assert.equal(ini("k = v\n[s]\n"), undefined);
});

test("ini: returns undefined for a line that is no section, key or comment", () => {
  assert.equal(ini("[s]\njust words\n"), undefined);
  assert.equal(ini("[s]\n= v\n"), undefined);
});

test("ini: returns undefined for an indented line before any key", () => {
  assert.equal(ini("[s]\n  k = v\n"), undefined);
});

test("json: reads nested object keys in document order", () => {
  assert.deepEqual(json('{ "b": 1, "a": { "y": 2, "x": 3 } }'), [["b"], ["a", "y"], ["a", "x"]]);
});

test("json: reads a key with a dot as one segment", () => {
  assert.deepEqual(json('{ "runtime.version": 1 }'), [["runtime.version"]]);
});

test("json: ends a path at an array of plain values", () => {
  assert.deepEqual(json('{ "library": [ "a", "b" ] }'), [["library"]]);
});

test("json: flattens objects inside arrays", () => {
  assert.deepEqual(json('{ "plugins": [ { "name": "a" }, { "cmd": "b" } ] }'), [
    ["plugins", "name"],
    ["plugins", "cmd"],
  ]);
});

test("json: still yields the path of an empty object, array or null", () => {
  assert.deepEqual(json('{ "o": {}, "a": [], "z": null }'), [["o"], ["a"], ["z"]]);
});

test("json: an empty root object has no paths", () => {
  assert.deepEqual(json("{}"), []);
});

test("json: accepts comments, also with comment markers inside strings", () => {
  assert.deepEqual(json('{\n  // line\n  "a": /* block */ 1\n}'), [["a"]]);
  assert.deepEqual(json('{ "u//r": "/*", "q\\"//": 1 } // end'), [["u//r"], ['q"//']]);
});

test("json: returns undefined for a root that is not an object", () => {
  assert.equal(json('"str"'), undefined);
  assert.equal(json("[ {} ]"), undefined);
  assert.equal(json("[]"), undefined);
  assert.equal(json("null"), undefined);
});

test("json: returns undefined on a syntax error", () => {
  assert.equal(json('{ "a": }'), undefined);
  assert.equal(json('{ "a": 1, }'), undefined);
  assert.equal(json('{ "a": 1 } /* open'), undefined);
  assert.equal(json('{ "a": 1/**/2 }'), undefined);
});
