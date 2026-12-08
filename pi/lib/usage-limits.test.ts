import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { readLimits, writeLimits } from "./usage-limits.ts";

const tmp = mkdtempSync(join(tmpdir(), "usage-limits-"));
after(() => rmSync(tmp, { recursive: true }));
process.env.XDG_STATE_HOME = tmp;
beforeEach(() => rmSync(join(tmp, "pi"), { recursive: true, force: true }));

const windows = { status: "allowed", overageInUse: false, windows: { "5h": { utilization: 0.5 } } };

test("a write is read by a fresh module load", async () => {
  const before = Date.now();
  await writeLimits("anthropic", windows, "session-a");
  const fresh: typeof import("./usage-limits.ts") = await import(`./usage-limits.ts?fresh=${Math.random()}`);
  const seen = fresh.readLimits("anthropic");
  assert.deepEqual(seen?.values, windows);
  assert.equal(seen?.sessionId, "session-a");
  assert.ok(seen!.seenAtMs >= before && seen!.seenAtMs <= Date.now());
});

test("a write to one source leaves the other", async () => {
  await writeLimits("litellm", { spend: 1 }, "session-a");
  await writeLimits("anthropic", windows, "session-b");
  assert.deepEqual(readLimits("litellm")?.values, { spend: 1 });
  assert.equal(readLimits("litellm")?.sessionId, "session-a");
});

test("a missing file reads as undefined", () => assert.equal(readLimits("anthropic"), undefined));

test("a corrupt file reads as undefined", () => {
  mkdirSync(join(tmp, "pi/usage-limits"), { recursive: true });
  writeFileSync(join(tmp, "pi/usage-limits/anthropic.json"), "{not json");
  assert.equal(readLimits("anthropic"), undefined);
  writeFileSync(join(tmp, "pi/usage-limits/anthropic.json"), JSON.stringify({ values: windows }));
  assert.equal(readLimits("anthropic"), undefined);
});
