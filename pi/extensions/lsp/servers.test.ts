import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { parseServers, serverFor, serverRoot } from "./servers.ts";

const sample = {
  basedpyright: {
    command: "basedpyright-langserver",
    args: ["--stdio"],
    extensionToLanguage: { ".py": "python", ".pyi": "python" },
    settings: { basedpyright: { analysis: {} } },
    rootMarkers: ["pyproject.toml", ".git"],
    rootDirFunction: true,
  },
  lua_ls: { command: "lua-language-server", extensionToLanguage: { ".lua": "lua" }, rootMarkers: [[".luarc.json", ".emmyrc.json"], ".git"] },
  bashls: { command: "bash-language-server", args: ["start"], extensionToLanguage: { ".sh": "sh", ".envrc": "sh" } },
  taplo: { command: "taplo", extensionToLanguage: { ".toml": "toml" } },
};

test("parseServers reads each server with its name", () => {
  const servers = parseServers(sample);
  assert.deepEqual(
    servers.map((server) => [server.name, server.command, server.args]),
    [
      ["basedpyright", "basedpyright-langserver", ["--stdio"]],
      ["lua_ls", "lua-language-server", []],
      ["bashls", "bash-language-server", ["start"]],
      ["taplo", "taplo", []],
    ],
  );
  assert.deepEqual(servers[0].settings, { basedpyright: { analysis: {} } });
  assert.deepEqual([servers[0].rootMarkers, servers[0].rootDirFunction], [["pyproject.toml", ".git"], true]);
  assert.deepEqual(servers[1].rootMarkers, [[".luarc.json", ".emmyrc.json"], ".git"]);
});

test("parseServers throws on an invalid file, naming the server", () => {
  const cases: [unknown, RegExp][] = [
    [[], /object/],
    [null, /object/],
    [{ a: { extensionToLanguage: { ".a": "a" } } }, /a.*command/],
    [{ b: { command: "b", extensionToLanguage: {} } }, /b.*extensionToLanguage/],
    [{ c: { command: "c" } }, /c.*extensionToLanguage/],
    [{ d: { command: "d", args: "x", extensionToLanguage: { ".d": "d" } } }, /d.*args/],
    [{ e: { command: "e", extensionToLanguage: { ".e": "e" }, rootMarkers: ".git" } }, /e.*rootMarkers/],
    [{ f: { command: "f", extensionToLanguage: { ".f": "f" }, rootMarkers: [[".git", 1]] } }, /f.*rootMarkers/],
    [{ g: { command: "g", extensionToLanguage: { ".g": "g" }, rootDirFunction: "yes" } }, /g.*rootDirFunction/],
  ];
  for (const [json, error] of cases) assert.throws(() => parseServers(json), error, JSON.stringify(json));
});

test("serverFor matches the lower-cased extension", () => {
  const servers = parseServers(sample);
  const cases: [string, string | undefined, string | undefined][] = [
    ["/w/a.py", "basedpyright", "python"],
    ["/w/A.PYI", "basedpyright", "python"],
    ["/w/run.sh", "bashls", "sh"],
    ["/w/Makefile", undefined, undefined],
    ["/w/.envrc", undefined, undefined],
    ["/w/a.rs", undefined, undefined],
  ];
  for (const [file, name, languageId] of cases) {
    const match = serverFor(servers, file);
    assert.deepEqual([match?.server.name, match?.languageId], [name, languageId], file);
  }
});

test("serverRoot takes the marker root, else the cwd for a rootDirFunction server, else no root", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lsp-servers-")));
  after(() => rmSync(tmp, { recursive: true }));
  mkdirSync(join(tmp, "project/src"), { recursive: true });
  writeFileSync(join(tmp, "project/pyproject.toml"), "");
  const file = join(tmp, "project/src/a.py");
  const cwd = "/cwd";
  const base = { name: "s", command: "s", args: [], extensionToLanguage: { ".py": "python" } };
  const cases: [object, string | undefined][] = [
    [{ rootMarkers: ["pyproject.toml"] }, join(tmp, "project")],
    [{ rootMarkers: ["pyproject.toml"], rootDirFunction: true }, join(tmp, "project")],
    [{ rootMarkers: ["no-such-marker"], rootDirFunction: true }, cwd],
    [{ rootDirFunction: true }, cwd],
    [{ rootMarkers: ["no-such-marker"] }, undefined],
    [{}, undefined],
  ];
  for (const [fields, root] of cases) assert.equal(serverRoot({ ...base, ...fields }, file, cwd), root, JSON.stringify(fields));
});
