import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { stubPi } from "../../test/stub-pi.ts";
import lsp from "./index.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lsp-index-")));
after(() => rmSync(tmp, { recursive: true }));
process.env.XDG_CONFIG_HOME = join(tmp, "config");
const serversJson = join(tmp, "config/lsp/servers.json");
writeFileSync(join(tmp, "a.rs"), "");

const stub = stubPi(tmp);
lsp(stub.pi);

/** Runs the tool with `params` and returns the message of its error. Fails the test when the tool succeeds. */
async function failure(params: object): Promise<string> {
  const tool = stub.tools.get("lsp")!;
  const error = await tool.execute("id", params, undefined, undefined, stub.ctx as never).then(
    () => assert.fail("the tool did not fail"),
    (error: Error) => error,
  );
  return error.message;
}

const definition = { operation: "goToDefinition", filePath: "a.rs", line: 1, character: 1 };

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
