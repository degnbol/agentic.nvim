import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { LspClient } from "./client.ts";
import { Pass } from "./pass.ts";
import type { ServerConfig } from "./servers.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lsp-pass-")));
after(() => rmSync(tmp, { recursive: true }));
const [fileA, fileB, fileC] = ["a.lua", "b.lua", "c.lua"].map((name) => join(tmp, name));
for (const file of [fileA, fileB, fileC]) writeFileSync(file, "return 1\n");

let command = "";
try {
  command = execFileSync("which", ["lua-language-server"], { encoding: "utf8" }).trim();
} catch {}
const luaLs: ServerConfig = { name: "lua_ls", command, args: [], extensionToLanguage: { ".lua": "lua" } };

test("Pass.close leaves open only the files open before the pass, and those it keeps", { skip: !command && "lua-language-server is not installed" }, async () => {
  const lsp = await LspClient.start(luaLs, tmp, 30_000);
  try {
    await lsp.open(fileA, "lua");
    const pass = new Pass([luaLs], async () => lsp, undefined);
    for (const file of [fileA, fileB, fileC]) assert.ok(await pass.serve(file));
    assert.equal(await pass.serve(join(tmp, "d.py")), undefined);
    await pass.close([fileC]);
    assert.deepEqual(await Promise.all([fileA, fileB, fileC].map((file) => lsp.open(file, "lua"))), [false, true, false]);
  } finally {
    await lsp.stop(5_000);
  }
});
