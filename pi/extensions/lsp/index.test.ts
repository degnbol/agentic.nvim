import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { stubPi } from "../../test/stub-pi.ts";
import lsp from "./index.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lsp-index-")));
/** A Lua library outside `tmp`, which only the project `nested/` adds to its workspace. */
const library = realpathSync(mkdtempSync(join(tmpdir(), "lsp-library-")));
after(() => {
  rmSync(tmp, { recursive: true });
  rmSync(library, { recursive: true });
});
process.env.XDG_CONFIG_HOME = join(tmp, "config");
const serversJson = join(tmp, "config/lsp/servers.json");

/** Writes files under `dir`, by relative path. */
function writeFiles(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

writeFiles(library, { "libmod.lua": "function LibThing.go() end\n" });
writeFiles(tmp, {
  ".luarc.json": "{}",
  "nested/.luarc.json": JSON.stringify({ "workspace.library": [library] }),
  "nested/use.lua": "LibThing.go()\n",
  "assign/assign.lua": "local Assigned = {}\nAssigned.go = function() end\nAssigned.go()\nreturn Assigned\n",
  "a.rs": "",
  "session.lua": `local SessionManager = {}
SessionManager.__index = SessionManager

function SessionManager:_own_title()
  return "t"
end

function SessionManager.new()
  local self = setmetatable({}, SessionManager)
  self:_own_title()
  return self
end

return SessionManager
`,
  "test/session.test.lua": `local SessionManager = require("session")
local session = SessionManager.new()
session:_own_title()

local function title(agent)
  return agent:_own_title()
end

return title
`,
  "plugin/x.vim": 'call v:lua.require("session")._own_title()\n',
  "README.md": "`_own_title` sets the title.\n",
  "script.py": "_own_title = 1\n",
  // Two methods named m, named in a document that no server is asked about.
  "two/README.md": "Call `A:m`.\n",
  "two/.luarc.json": "{}",
  "two/plain.lua": `local A = {}
local B = {}

function A:m()
end

function B:m()
end

local function call(x)
  x:m()
end

A:m()
return { A, B, call }
`,
  // A union-typed call resolves to both methods named m.
  "union/.luarc.json": "{}",
  "union/union.lua": `---@class A
local A = {}
---@class B
local B = {}

function A:m()
end

function B:m()
end

---@param x A|B
local function call(x)
  x:m()
end

return { A, B, call }
`,
  "many/many.lua": Array.from({ length: 25 }, (_, i) => `local T${i} = {}\nfunction T${i}.go() end`).join("\n"),
  "py/calls.py": "def lonely():\n    pass\n\n\nalias = lonely\n",
  "big/big.lua": Array.from({ length: 2100 }, (_, i) => `local function f${i}() end`).join("\n"),
});

const stub = stubPi(tmp);
lsp(stub.pi);

/** Runs the tool of `instance` with `params` and returns the message of its error. Fails the test when the tool succeeds. */
async function failure(params: object, instance = stub): Promise<string> {
  const tool = instance.tools.get("lsp")!;
  const error = await tool.execute("id", params, undefined, undefined, instance.ctx as never).then(
    () => assert.fail("the tool did not fail"),
    (error: Error) => error,
  );
  return error.message;
}

/** Runs the tool of `instance` with `params` and returns its text. */
async function output(params: object, instance = stub): Promise<string> {
  const result = await instance.tools.get("lsp")!.execute("id", params, undefined, undefined, instance.ctx as never);
  return (result.content[0] as { text: string }).text;
}

/** Returns the temp file that the summary line of `text` names, with its text. */
function allMatches(text: string): string {
  const file = text.split("\n")[0].match(/All matches: (\S+)$/)?.[1];
  assert.ok(file, text);
  return readFileSync(file, "utf8");
}

const definition = { operation: "goToDefinition", path: "a.rs", line: 1, character: 1 };

test("a missing servers.json warns once and fails the tool with the reason", async () => {
  await stub.emit("session_start", { reason: "startup" });
  assert.equal(stub.notes.length, 1);
  assert.match(stub.notes[0], /servers\.json/);
  assert.match(await failure(definition), /ENOENT.*servers\.json/);
});

test("an invalid servers.json fails the tool with the reason", async () => {
  mkdirSync(join(tmp, "config/lsp"), { recursive: true });
  writeFileSync(serversJson, JSON.stringify({ x: { extensionToLanguage: { ".x": "x" } } }));
  await stub.emit("session_start", { reason: "startup" });
  assert.match(await failure(definition), /x.*command/);
});

test("a file with no server fails the tool, naming the extension", async () => {
  writeFileSync(serversJson, JSON.stringify({ x: { command: "x", extensionToLanguage: { ".x": "x" } } }));
  await stub.emit("session_start", { reason: "startup" });
  assert.match(await failure(definition), /\.rs/);
});

test("invalid parameters fail before any server starts", async () => {
  const cases: [object, RegExp][] = [
    [{ operation: "hover", path: ".", line: 1, character: 1 }, /line needs path to be a file/],
    [{ operation: "hover", path: "a.rs", character: 1 }, /character needs line/],
    [{ operation: "hover", path: "a.rs", line: 1 }, /line needs character or symbol/],
    [{ operation: "hover" }, /hover needs symbol, or line and character/],
    [{ operation: "documentSymbol" }, /documentSymbol needs path to be a file/],
    [{ operation: "workspaceSymbol", path: "a.rs" }, /workspaceSymbol needs symbol/],
  ];
  for (const [params, error] of cases) assert.match(await failure(params), error, JSON.stringify(params));
});

/** Returns the path of an installed command, or an empty string. */
function which(command: string): string {
  try {
    return execFileSync("which", [command], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}
const luaLs = which("lua-language-server");
const pyright = which("basedpyright-langserver");

test("with lua_ls", { skip: !luaLs && "lua-language-server is not installed" }, async (t) => {
  // Servers that cannot start: a request to one fails the tool.
  const missing = join(tmp, "missing");
  writeFileSync(
    serversJson,
    JSON.stringify({
      lua_ls: { command: luaLs, extensionToLanguage: { ".lua": "lua" }, rootMarkers: [[".luarc.json"], ".git"] },
      vimls: { command: missing, extensionToLanguage: { ".vim": "vim" } },
      marksman: { command: missing, extensionToLanguage: { ".md": "markdown" } },
      basedpyright: { command: pyright || missing, args: ["--stdio"], extensionToLanguage: { ".py": "python" } },
    }),
  );
  const instances = [stub, stubPi(join(tmp, "two")), stubPi(join(tmp, "union"))];
  const [, two, union] = instances;
  lsp(two.pi);
  lsp(union.pi);
  for (const instance of instances) await instance.emit("session_start", { reason: "startup" });
  t.after(() => Promise.all(instances.map((instance) => instance.emit("session_shutdown", {}))));

  await t.test("findReferences by symbol lists the server's references and the untyped call", async () => {
    const text = await output({ operation: "findReferences", symbol: "SessionManager:_own_title", path: "session.lua" });
    const [summary, ...rest] = text.split("\n");
    assert.match(summary, /^3 confirmed, 3 unresolved, 0 other-symbol and 1 other-language matches\. All matches: /);
    assert.deepEqual(rest, [
      "Confirmed:",
      "session.lua:4:25",
      "session.lua:10:8",
      "test/session.test.lua:3:9",
      "Unresolved:",
      "README.md:1:2",
      "plugin/x.vim:1:31",
      "test/session.test.lua:6:16",
    ]);
  });

  await t.test("matches in paired files are unresolved with no request; others are in the temp file", async () => {
    const text = await output({ operation: "findReferences", symbol: "_own_title", path: "session.lua" });
    assert.match(allMatches(text), /Other languages:\nscript\.py:1:1$/);
  });

  await t.test("findReferences at a line and character also lists the text matches of the name", async () => {
    const text = await output({ operation: "findReferences", path: "session.lua", line: 4, character: 25 });
    assert.match(text, /^Unresolved:\n(.*\n)*test\/session\.test\.lua:6:16$/m);
  });

  await t.test("a symbol with a position that is not on its name fails, naming the word there", async () => {
    assert.match(await failure({ operation: "hover", symbol: "_own_title", path: "session.lua", line: 4, character: 3 }), /session\.lua:4:3 is on "function", not on "_own_title"/);
    assert.match(await failure({ operation: "findReferences", path: "session.lua", line: 5, character: 1 }), /session\.lua:5:1 is not on a name/);
  });

  await t.test("a name with two definitions fails and lists both; a qualifier picks one", async () => {
    assert.equal(await failure({ operation: "hover", symbol: "m" }, two), '"m" names 2 symbols. Give a qualifier, or line and character:\nMethod A:m plain.lua:4\nMethod B:m plain.lua:7');
    assert.match(await output({ operation: "hover", symbol: "B:m" }, two), /B:m/);
  });

  await t.test("findReferences with other-symbol matches names the temp file, which holds all groups", async () => {
    const text = await output({ operation: "findReferences", symbol: "A:m" }, two);
    assert.match(text.split("\n")[0], /^2 confirmed, 2 unresolved, 1 other-symbol and 0 other-language matches\. All matches: /);
    assert.doesNotMatch(text, /Other/);
    assert.equal(allMatches(text), ["Confirmed:", "plain.lua:4:12", "plain.lua:14:3", "Unresolved:", "README.md:1:9", "plain.lua:11:5", "Other definitions:", "plain.lua:7:12", "  plain.lua:7:12"].join("\n"));
  });

  await t.test("a qualifier that matches part of one reply's definitions is ambiguous", async () => {
    assert.match(await failure({ operation: "findReferences", symbol: "A:m" }, union), /"A:m" is ambiguous.*\nMethod A:m union\.lua:6\nMethod B:m union\.lua:9$/);
  });

  await t.test("an error lists 20 definitions and names a temp file with all", async () => {
    const lines = (await failure({ operation: "hover", symbol: "go", path: "many/many.lua" })).split("\n");
    assert.equal(lines.length, 22);
    const file = lines[21].match(/^\[and 5 more\. All: (\S+)\]$/)?.[1];
    assert.ok(file, lines[21]);
    assert.equal(readFileSync(file, "utf8").split("\n").length, 25);
  });

  await t.test("a file in a nested project gets a server rooted at that project, with its configuration", async () => {
    assert.equal(await output({ operation: "goToDefinition", symbol: "LibThing.go", path: "nested/use.lua" }), `${join(library, "libmod.lua")}:1:19`);
  });

  await t.test("a qualified name resolves where its server also gives the assigned value on the definition's line", async () => {
    assert.equal(await output({ operation: "goToDefinition", symbol: "Assigned.go", path: "assign/assign.lua" }), "assign/assign.lua:2:10\nassign/assign.lua:2:15");
  });

  await t.test("goToDefinition by symbol gives the definitions that resolution found", async () => {
    assert.equal(await output({ operation: "goToDefinition", symbol: "A:m" }, two), "plain.lua:4:12");
  });

  await t.test("workspaceSymbol over a directory with no text match says that no server was asked", async () => {
    assert.match(await failure({ operation: "workspaceSymbol", symbol: "nowhere" }, two), /no server was asked/);
  });

  await t.test("incomingCalls with no callers lists only the other uses", { skip: !pyright && "basedpyright is not installed" }, async () => {
    const text = await output({ operation: "incomingCalls", symbol: "lonely", path: "py/calls.py" });
    assert.equal(text, ["2 confirmed, 0 unresolved, 0 other-symbol and 0 other-language matches.", "Confirmed:", "py/calls.py:1:5", "py/calls.py:5:9"].join("\n"));
  });

  await t.test("output above pi's line limit is cut and names a temp file with the full text", async () => {
    const text = await output({ operation: "documentSymbol", path: "big/big.lua" });
    const file = text.match(/Full output: (\S+)\]$/)?.[1];
    assert.ok(file, text.slice(-200));
    assert.ok(text.split("\n").length <= 2000);
    assert.equal(readFileSync(file, "utf8").split("\n").length, 2100);
  });
});
