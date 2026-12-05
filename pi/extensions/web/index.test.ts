import assert from "node:assert/strict";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stubPi } from "../../test/stub-pi.ts";
import web from "./index.ts";

test("web_fetch rejects invalid settings", async () => {
  const cases: [object, RegExp][] = [
    [{ contactEmail: "nobody" }, /web\.contactEmail/],
    [{ convertTimeout: "60" }, /web\.convertTimeout/],
    [{ convertTimeout: 0 }, /web\.convertTimeout/],
  ];
  for (const [settings, error] of cases) {
    const stub = stubPi("/tmp", { web: settings });
    await web(stub.pi);
    const tool = stub.tools.get("web_fetch");
    await assert.rejects(() => tool!.execute("id", { url: "https://example.com" }, undefined, undefined, stub.ctx as ExtensionToolContext), error);
  }
});

test("without the Agent SDK in the agent directory, web_search is off and a session start notifies once", async (t) => {
  const agentDir = mkdtempSync(join(tmpdir(), "web-agent-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(agentDir, { recursive: true });
  });
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const stub = stubPi("/tmp");
  await web(stub.pi);
  assert.equal(stub.tools.has("web_search"), false);
  assert.ok(stub.tools.has("web_fetch"));
  await stub.emit("session_start", { reason: "startup" });
  await stub.emit("session_start", { reason: "new" });
  assert.equal(stub.notes.length, 1);
});
