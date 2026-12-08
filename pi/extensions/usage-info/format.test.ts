import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatContext, formatLimits, formatModels, type Model } from "./format.ts";

/** A model of `provider`/`id` with fixed limits and prices. */
const model = (provider: string, id: string) =>
  ({ provider, id, contextWindow: 200_000, maxTokens: 64_000, reasoning: true, cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 } }) as unknown as Model;
const opus = model("anthropic", "opus");
const local = model("litellm", "local");

describe("formatModels", () => {
  test("marks the current model and lists limits and prices", () => {
    const text = formatModels([opus, local], opus, []);
    assert.match(text, /^anthropic\/opus \(current\): context 200,000 tokens, max output 64,000 tokens, thinking: yes, \$3 \/ \$15 per Mtok input \/ output$/m);
    assert.match(text, /^litellm\/local: /m);
    assert.doesNotMatch(text, /scope/);
  });
  test("marks models outside a non-empty scope", () => {
    const text = formatModels([opus, local], undefined, [opus]);
    assert.match(text, /^litellm\/local \(not in this session's model scope\):/m);
    assert.match(text, /^anthropic\/opus:/m);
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

  test("no entry", () => {
    const text = formatLimits(undefined, undefined, "a", nowMs);
    for (const heading of ["Anthropic plan, 5h window (account)", "Anthropic plan, 7d window (account)", "LiteLLM"]) assert.ok(text.includes(`## ${heading}`), heading);
    assert.equal(text.match(/No data yet\./g)?.length, 4);
  });
  test("this session", () => {
    const text = formatLimits(anthropic("a", nowMs + 3_600_000), undefined, "a", nowMs);
    assert.match(text, /this session/);
    assert.match(text, /Utilization: 42%/);
  });
  test("another session", () => {
    const text = formatLimits(anthropic("b", nowMs + 3_600_000), undefined, "a", nowMs);
    assert.match(text, /another session \(b\)/);
  });
  test("a window that reset since it was seen", () => {
    const text = formatLimits(anthropic("a", nowMs - 1000), undefined, "a", nowMs);
    assert.match(text, /42% when seen; it reset at .*, so it is unknown now/);
  });
  test("a window the headers did not give, and unknown fields", () => {
    const text = formatLimits(anthropic("a", nowMs + 1000), undefined, "a", nowMs);
    const week = text.slice(text.indexOf("## Anthropic plan, 7d window"));
    assert.match(week, /Utilization: unknown/);
    assert.match(text, /Extra Usage: status unknown/);
  });
  test("LiteLLM rate limits are labelled key or upstream provider", () => {
    const litellm = { seenAtMs: nowMs, sessionId: "a", values: { spend: 1.5, requests: { limit: 100, remaining: 99, resetAfterMs: 60_000 } } };
    const text = formatLimits(undefined, litellm, "a", nowMs);
    assert.match(text, /Key spend: \$1\.5/);
    assert.match(text, /Key max budget: unknown/);
    assert.match(text, /Requests \(key or upstream provider\): 99 of 100 remaining/);
    assert.match(text, /Tokens \(key or upstream provider\): unknown/);
  });
});
