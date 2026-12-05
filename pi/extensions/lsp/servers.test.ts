import assert from "node:assert/strict";
import { test } from "node:test";
import { parseServers, serverFor } from "./servers.ts";

const sample = {
  basedpyright: {
    command: "basedpyright-langserver",
    args: ["--stdio"],
    extensionToLanguage: { ".py": "python", ".pyi": "python" },
    settings: { basedpyright: { analysis: {} } },
  },
  bashls: { command: "bash-language-server", args: ["start"], extensionToLanguage: { ".sh": "sh", ".envrc": "sh" } },
  taplo: { command: "taplo", extensionToLanguage: { ".toml": "toml" } },
};

test("parseServers reads each server with its name", () => {
  const servers = parseServers(sample);
  assert.deepEqual(
    servers.map((server) => [server.name, server.command, server.args]),
    [
      ["basedpyright", "basedpyright-langserver", ["--stdio"]],
      ["bashls", "bash-language-server", ["start"]],
      ["taplo", "taplo", []],
    ],
  );
  assert.deepEqual(servers[0].settings, { basedpyright: { analysis: {} } });
});

test("parseServers throws on an invalid file, naming the server", () => {
  const cases: [unknown, RegExp][] = [
    [[], /object/],
    [null, /object/],
    [{ a: { extensionToLanguage: { ".a": "a" } } }, /a.*command/],
    [{ b: { command: "b", extensionToLanguage: {} } }, /b.*extensionToLanguage/],
    [{ c: { command: "c" } }, /c.*extensionToLanguage/],
    [{ d: { command: "d", args: "x", extensionToLanguage: { ".d": "d" } } }, /d.*args/],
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
