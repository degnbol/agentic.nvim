import assert from "node:assert/strict";
import { test } from "node:test";
import { litellmLimits } from "./litellm-limits.ts";

test("the headers of a LiteLLM 1.90 response", () => {
  const headers = {
    "x-litellm-key-spend": "0.00198354",
    "x-litellm-response-cost": "1.95e-06",
    "x-ratelimit-user-remaining-requests": "7498",
    "x-ratelimit-user-limit-requests": "7500",
    "x-ratelimit-team-remaining-requests": "7498",
    "x-ratelimit-team-limit-requests": "7500",
    "x-ratelimit-user-remaining-tokens": "999980",
    "x-ratelimit-user-limit-tokens": "1000000",
    "x-ratelimit-team-remaining-tokens": "29999980",
    "x-ratelimit-team-limit-tokens": "30000000",
  };
  assert.deepEqual(litellmLimits(headers), {
    spend: 0.00198354,
    user: { requests: { limit: 7500, remaining: 7498 }, tokens: { limit: 1_000_000, remaining: 999_980 } },
    team: { requests: { limit: 7500, remaining: 7498 }, tokens: { limit: 30_000_000, remaining: 29_999_980 } },
  });
});

test("partial headers", () => {
  assert.deepEqual(litellmLimits({ "x-litellm-key-spend": "0", "x-ratelimit-team-remaining-tokens": "5" }), { spend: 0, team: { tokens: { remaining: 5 } } });
});

test("no headers", () => assert.equal(litellmLimits({ "content-type": "application/json" }), undefined));

test("non-numeric values are left out", () => {
  assert.deepEqual(litellmLimits({ "x-litellm-key-spend": "n/a", "x-ratelimit-user-limit-requests": "10" }), { user: { requests: { limit: 10 } } });
  assert.equal(litellmLimits({ "x-litellm-key-spend": "" }), undefined);
});
