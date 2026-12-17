import assert from "node:assert/strict";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { TARGET_CHANNEL, type TargetQuery } from "../../lib/target.ts";
import { stubPi } from "../../test/stub-pi.ts";
import web from "./index.ts";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Sets HOME to a new temporary directory until the test ends.
 *
 * @param t The test's context.
 *
 * @returns The temporary HOME.
 */
function tempHome(t: TestContext): string {
  const home = mkdtempSync(join(tmpdir(), "web-home-"));
  const previous = process.env.HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
    rmSync(home, { recursive: true });
  });
  process.env.HOME = home;
  return home;
}

/** Writes `file` with an mtime `days` days ago. */
function writeAged(file: string, days: number): void {
  writeFileSync(file, "x");
  const time = new Date(Date.now() - days * DAY);
  utimesSync(file, time, time);
}

test("web_fetch declares a net get for a paper identifier, Wikipedia article or plain public URL, a read for a local file; web_search a net get", async () => {
  const stub = stubPi("/tmp");
  await web(stub.pi);
  const source = fileURLToPath(new URL("./index.ts", import.meta.url));
  const declared = (toolName: string, input: Record<string, unknown>) => {
    const query: TargetQuery = { toolName, input, cwd: "/tmp", targets: [] };
    stub.pi.events.emit(TARGET_CHANNEL, query);
    return query.targets;
  };
  const get = [{ source, target: { kind: "net", mode: "get" } }];
  const getOf = (host: string) => [{ source, target: { kind: "net", mode: "get", host } }];
  const read = (path: string) => [{ source, target: { kind: "read", path } }];
  const cases: [Record<string, unknown>, unknown[]][] = [
    [{ url: "10.1038/s41586-021-03819-2" }, get],
    [{ url: "https://doi.org/10.1038/s41586-021-03819-2" }, get],
    [{ url: "PMID: 34265844" }, get],
    [{ url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC8371605/" }, get],
    [{ url: "https://en.wikipedia.org/wiki/Protein_folding" }, get],
    [{ url: "10.1000/../../x" }, []],
    [{ url: "https://www.sciencedirect.com/science/article/pii/S0022283620303648" }, getOf("www.sciencedirect.com")],
    [{ url: "https://example.com" }, getOf("example.com")],
    [{ url: "x.com/a?" }, getOf("x.com")],
    [{ url: "http://example.com:8080/a#b" }, getOf("example.com")],
    [{ url: "https://example.com/a?q=1" }, []],
    [{ url: "https://user:pw@example.com/" }, []],
    [{ url: "https://localhost./" }, []],
    [{ url: "https://foo.local./" }, []],
    [{ url: "http://printer./" }, []],
    [{ url: "http://[::1]/" }, []],
    [{ url: "http://2130706433/" }, []],
    [{ url: "http://10.0.0.1/" }, []],
    [{ url: "ftp://example.com/a" }, []],
    [{ url: "file:///etc/hosts" }, read("/etc/hosts")],
    [{ url: "~/notes.md" }, read(join(homedir(), "notes.md"))],
    [{ url: "protein folding" }, []],
    [{ url: 1 }, []],
  ];
  for (const [input, expected] of cases) assert.deepEqual(declared("web_fetch", input), expected, JSON.stringify(input));
  assert.deepEqual(declared("web_search", { query: "x" }), get);
});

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
  tempHome(t);
  const stub = stubPi("/tmp");
  await web(stub.pi);
  assert.equal(stub.tools.has("web_search"), false);
  assert.ok(stub.tools.has("web_fetch"));
  await stub.emit("session_start", { reason: "startup" });
  await stub.emit("session_start", { reason: "new" });
  assert.equal(stub.notes.length, 1);
});

test("a session start with reason startup removes output files older than 7 days", async (t) => {
  const dir = join(tempHome(t), ".cache", "pi-web");
  mkdirSync(dir, { recursive: true });
  const old = join(dir, "old.md");
  const recent = join(dir, "recent.md");
  writeAged(old, 8);
  writeAged(recent, 1);
  const stub = stubPi("/tmp");
  await web(stub.pi);

  await stub.emit("session_start", { reason: "new" });
  await sleep(50);
  assert.ok(existsSync(old));

  await stub.emit("session_start", { reason: "startup" });
  for (let i = 0; i < 100 && existsSync(old); i++) await sleep(10);
  assert.equal(existsSync(old), false);
  assert.ok(existsSync(recent));
});
