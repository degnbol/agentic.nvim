import assert from "node:assert/strict";
import { test } from "node:test";
import { litellmLimits } from "./litellm-limits.ts";

test("all headers", () => {
  const headers = {
    "x-litellm-key-spend": "1.25",
    "x-litellm-key-max-budget": "50",
    "x-ratelimit-limit-requests": "100",
    "x-ratelimit-remaining-requests": "99",
    "x-ratelimit-reset-requests": "6m0s",
    "x-ratelimit-limit-tokens": "100000",
    "x-ratelimit-remaining-tokens": "90000",
    "x-ratelimit-reset-tokens": "30",
  };
  assert.deepEqual(litellmLimits(headers), {
    spend: 1.25,
    maxBudget: 50,
    requests: { limit: 100, remaining: 99, resetAfterMs: 360_000 },
    tokens: { limit: 100_000, remaining: 90_000, resetAfterMs: 30_000 },
  });
});

test("partial headers", () => {
  assert.deepEqual(litellmLimits({ "x-litellm-key-spend": "0", "x-ratelimit-remaining-tokens": "5" }), { spend: 0, tokens: { remaining: 5 } });
});

test("no headers", () => assert.equal(litellmLimits({ "content-type": "application/json" }), undefined));

test("non-numeric values are left out", () => {
  assert.deepEqual(litellmLimits({ "x-litellm-key-spend": "n/a", "x-ratelimit-reset-requests": "soon", "x-ratelimit-limit-requests": "10" }), { requests: { limit: 10 } });
  assert.equal(litellmLimits({ "x-litellm-key-max-budget": "" }), undefined);
});
