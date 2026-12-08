import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { readLimits } from "../../lib/usage-limits.ts";
import { stubPi } from "../../test/stub-pi.ts";
import usageInfo from "./index.ts";

const tmp = mkdtempSync(join(tmpdir(), "usage-info-"));
after(() => rmSync(tmp, { recursive: true }));
process.env.XDG_STATE_HOME = tmp;
beforeEach(() => rmSync(join(tmp, "pi"), { recursive: true, force: true }));

const anthropicHeaders = { "anthropic-ratelimit-unified-status": "allowed", "anthropic-ratelimit-unified-5h-utilization": "0.3" };
const litellmHeaders = { "x-litellm-key-spend": "2" };

/** Returns a stub pi with the extension loaded and a model of `provider`. */
function load(provider: string) {
  const stub = stubPi("/");
  const model = { provider, id: "m", contextWindow: 1000, maxTokens: 100, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  Object.assign(stub.ctx, {
    model,
    scopedModels: [],
    modelRegistry: { getAvailable: () => [model] },
    getContextUsage: () => ({ tokens: 10, contextWindow: 1000, percent: 1 }),
  });
  usageInfo(stub.pi);
  const respond = (headers: Record<string, string>) => stub.emit("after_provider_response", { status: 200, headers });
  const call = async (params: object) => {
    const result = await stub.tools.get("usage_info")!.execute("id", params as never, undefined, undefined, stub.ctx as never);
    return (result.content[0] as { text: string }).text;
  };
  return { respond, call };
}

test("a response writes the Anthropic windows with the session id", async () => {
  await load("anthropic").respond(anthropicHeaders);
  const seen = readLimits("anthropic");
  assert.equal(seen?.values.windows["5h"]?.utilization, 0.3);
  assert.equal(seen?.sessionId, "stub-session");
});

test("LiteLLM headers are written only for provider litellm", async () => {
  await load("anthropic").respond(litellmHeaders);
  assert.equal(readLimits("litellm"), undefined);
  await load("litellm").respond(litellmHeaders);
  assert.equal(readLimits("litellm")?.values.spend, 2);
});

test("headers with no parse write nothing", async () => {
  await load("litellm").respond({ "content-type": "text/html" });
  assert.equal(readLimits("anthropic"), undefined);
  assert.equal(readLimits("litellm"), undefined);
});

test("the tool returns only the requested sections", async () => {
  const { call } = load("anthropic");
  const context = await call({ sections: ["context"] });
  assert.match(context, /## Context \(this session\)/);
  assert.doesNotMatch(context, /## Models|## Anthropic|## LiteLLM/);
  const all = await call({});
  for (const heading of ["## Models", "## Context", "## Anthropic plan, 5h window", "## LiteLLM"]) assert.ok(all.includes(heading), heading);
});
