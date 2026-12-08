import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  DefinitionRequest,
  HoverRequest,
  type Location,
  type LocationLink,
  type MarkupContent,
  ProtocolRequestType,
} from "vscode-languageserver-protocol/node";
import { configurationSection, LspClient } from "./client.ts";
import type { ServerConfig } from "./servers.ts";

test("configurationSection walks the dotted section through settings", () => {
  const settings = { basedpyright: { analysis: { typeCheckingMode: "standard" } }, flag: false };
  const cases: [unknown, string | undefined, unknown][] = [
    [settings, undefined, settings],
    [settings, "", settings],
    [settings, "basedpyright", settings.basedpyright],
    [settings, "basedpyright.analysis", settings.basedpyright.analysis],
    [settings, "flag", false],
    [settings, "python", null],
    [settings, "basedpyright.analysis.typeCheckingMode.x", null],
    [undefined, "basedpyright", null],
    [undefined, undefined, null],
  ];
  for (const [value, section, expected] of cases) assert.deepEqual(configurationSection(value, section), expected, String(section));
});

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lsp-client-")));
after(() => rmSync(tmp, { recursive: true }));
const fileA = join(tmp, "a.py");
const fileB = join(tmp, "b.py");
writeFileSync(fileA, "def greet(name: str) -> str:\n    return name\n");
writeFileSync(fileB, 'from a import greet\n\ngreet("x")\n');
const uriB = pathToFileURL(fileB).href;
const callSite = { textDocument: { uri: uriB }, position: { line: 2, character: 0 } };

const basedpyright: ServerConfig = {
  name: "basedpyright",
  command: execFileSync("which", ["basedpyright-langserver"], { encoding: "utf8" }).trim(),
  args: ["--stdio"],
  extensionToLanguage: { ".py": "python" },
};

/** Returns the URI and 0-based start line of the one location of a definition reply. */
function target(result: Location | Location[] | LocationLink[] | null): [string, number] {
  assert.ok(Array.isArray(result) && result.length === 1, JSON.stringify(result));
  const location = result[0];
  return "targetUri" in location ? [location.targetUri, location.targetSelectionRange.start.line] : [location.uri, location.range.start.line];
}

test("LspClient answers requests of basedpyright and re-sends open documents changed on disk", async () => {
  const client = await LspClient.start(basedpyright, tmp, 30_000);
  try {
    assert.ok(client.capabilities.definitionProvider);
    await client.open(fileA, "python");
    await client.open(fileB, "python");
    assert.deepEqual(target(await client.request(DefinitionRequest.type, callSite)), [pathToFileURL(fileA).href, 0]);

    const hover = await client.request(HoverRequest.type, callSite);
    assert.ok(hover);
    assert.match((hover.contents as MarkupContent).value, /def greet\(name: str\) -> str/);

    writeFileSync(fileA, "import os\n\n\ndef greet(name: str) -> str:\n    return name\n");
    await client.sync();
    assert.deepEqual(target(await client.request(DefinitionRequest.type, callSite)), [pathToFileURL(fileA).href, 3]);
  } finally {
    await client.stop(5_000);
  }
});

test("LspClient.open opens a file once, and again after close", async () => {
  const client = await LspClient.start(basedpyright, tmp, 30_000);
  try {
    assert.equal(await client.open(fileA, "python"), true);
    assert.equal(await client.open(fileA, "python"), false);
    await client.close(fileA);
    await client.close(fileA);
    assert.equal(await client.open(fileA, "python"), true);
  } finally {
    await client.stop(5_000);
  }
});

test("LspClient with no root answers about the files it has open", async () => {
  const client = await LspClient.start(basedpyright, undefined, 30_000);
  try {
    await client.open(fileA, "python");
    await client.open(fileB, "python");
    assert.equal(target(await client.request(DefinitionRequest.type, callSite))[0], pathToFileURL(fileA).href);
  } finally {
    await client.stop(5_000);
  }
});

test("LspClient.start rejects for a command that does not exist", async () => {
  await assert.rejects(LspClient.start({ ...basedpyright, command: join(tmp, "missing") }, tmp, 5_000), /ENOENT/);
});

test("LspClient.start rejects with the exit code and stderr of a server that exits", async () => {
  await assert.rejects(LspClient.start({ ...basedpyright, command: "sh", args: ["-c", "echo boom >&2; exit 3"] }, tmp, 5_000), /code 3: boom/);
});

test("LspClient.request rejects at once when its signal aborts", async () => {
  const client = await LspClient.start(basedpyright, tmp, 30_000);
  try {
    await client.open(fileB, "python");
    const controller = new AbortController();
    const reply = client.request(HoverRequest.type, callSite, controller.signal);
    controller.abort();
    await assert.rejects(reply, { name: "AbortError" });
  } finally {
    await client.stop(5_000);
  }
});

test("LspClient.request rejects a method the server does not have, naming the server and the method", async () => {
  const client = await LspClient.start(basedpyright, tmp, 30_000);
  try {
    const unknown = new ProtocolRequestType<object, null, never, void, void>("agentic/unknown");
    await assert.rejects(client.request(unknown, {}), { message: "basedpyright does not support agentic/unknown." });
  } finally {
    await client.stop(5_000);
  }
});

test("LspClient.start rejects when the server does not reply to initialize in time", async () => {
  await assert.rejects(LspClient.start({ ...basedpyright, command: "sleep", args: ["60"] }, tmp, 200), /initialize/);
});
