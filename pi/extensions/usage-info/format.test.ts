import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatContext, formatLimits, formatModels, type Model } from "./format.ts";

/** A model of `provider`/`id` with fixed limits and prices. */
const model = (provider: string, id: string) =>
  ({ provider, id, contextWindow: 200_000, maxTokens: 64_000, reasoning: true, cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 } }) as unknown as Model;
const opus = model("anthropic", "opus");
const local = model("litellm", "local");

describe("formatModels", () => {
  test("one row per model, with the current mark", () => {
    const text = formatModels([opus, local], opus, []);
    assert.match(text, /^## Models\n\| Model \| Context \| Max output \| Thinking \| \$\/Mtok in \/ out \| Mark \|$/m);
    assert.match(text, /^\| anthropic\/opus \| 200,000 \| 64,000 \| yes \| 3 \/ 15 \| current \|$/m);
    assert.match(text, /^\| litellm\/local \| .* \| {2}\|$/m);
    assert.doesNotMatch(text, /scope/);
  });
  test("a model whose prices are all 0 shows its price as unset", () => {
    const unpriced = { ...local, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } as Model;
    assert.match(formatModels([unpriced], undefined, []), /^\| litellm\/local \| 200,000 \| 64,000 \| yes \| unset \| {2}\|$/m);
  });
  test("marks models outside a non-empty scope", () => {
    const text = formatModels([opus, local], undefined, [opus]);
    assert.match(text, /^\| litellm\/local \| .* \| not in this session's model scope \|$/m);
  });
});

describe("formatContext", () => {
  test("tokens and percent", () => assert.match(formatContext({ tokens: 50_000, contextWindow: 200_000, percent: 25 }), /50,000 of 200,000 tokens \(25%\)/));
  test("tokens null", () => assert.match(formatContext({ tokens: null, contextWindow: 200_000, percent: null }), /unknown of 200,000 tokens/));
  test("usage undefined", () => assert.match(formatContext(undefined), /unknown/));
  test("heading names the scope", () => assert.match(formatContext(undefined), /^## Context \(this session\)$/m));
});

describe("formatLimits", () => {
  const nowMs = 1_000_000_000_000;
  const anthropic = (sessionId: string, resetsAtMs: number) => ({
    seenAtMs: nowMs - 60_000,
    sessionId,
    values: { status: "allowed", overageInUse: false, windows: { "5h": { utilization: 0.42, resetsAtMs } } },
  });
  /** Returns the table row whose first two cells are `limit` and `scope`. */
  const row = (text: string, limit: string, scope: string) => text.split("\n").find((line) => line.startsWith(`| ${limit} | ${scope} |`));

  test("no entry", () => {
    const text = formatLimits(undefined, undefined, "a", nowMs);
    assert.match(text, /^## Limits$/m);
    assert.match(row(text, "Plan", "Anthropic account") ?? "", /no data yet/);
    assert.match(row(text, "LiteLLM", "LiteLLM") ?? "", /no data yet/);
  });
  test("this session", () => {
    const text = formatLimits(anthropic("a", nowMs + 3_600_000), undefined, "a", nowMs);
    assert.match(row(text, "5h window", "Anthropic account") ?? "", /\| 42% \| .*\(in 1h00m\) \| .*\(1m00s ago\), this session \|$/);
  });
  test("another session", () => {
    const text = formatLimits(anthropic("b", nowMs + 3_600_000), undefined, "a", nowMs);
    assert.match(row(text, "Plan status", "Anthropic account") ?? "", /another session \(b\)/);
  });
  test("a window that reset since it was seen", () => {
    const text = formatLimits(anthropic("a", nowMs - 1000), undefined, "a", nowMs);
    assert.match(row(text, "5h window", "Anthropic account") ?? "", /\| 42% when seen, unknown now \| .*ago\) \|/);
  });
  test("a window the headers did not give, and unknown fields", () => {
    const text = formatLimits(anthropic("a", nowMs + 1000), undefined, "a", nowMs);
    assert.match(row(text, "7d window", "Anthropic account") ?? "", /\| unknown \| unknown \|/);
    assert.match(row(text, "Extra Usage", "Anthropic account") ?? "", /\| unknown; not used by that response \|/);
  });
  test("LiteLLM rows per scope", () => {
    const litellm = { seenAtMs: nowMs, sessionId: "a", values: { spend: 1.5, user: { requests: { limit: 7500, remaining: 7498 } } } };
    const text = formatLimits(undefined, litellm, "a", nowMs);
    assert.match(row(text, "Spend", "LiteLLM key") ?? "", /\$1\.5, can miss the latest requests/);
    assert.match(row(text, "Requests", "LiteLLM user") ?? "", /\| 7,498 of 7,500 remaining \| unknown \|/);
    assert.match(row(text, "Tokens", "LiteLLM user") ?? "", /\| unknown \| unknown \|/);
    assert.match(row(text, "Requests", "LiteLLM team") ?? "", /\| unknown \|/);
  });
});
