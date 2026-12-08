import assert from "node:assert/strict";
import { test } from "node:test";
import { unifiedRateLimit } from "./anthropic-ratelimit.ts";

const prefix = "anthropic-ratelimit-unified";
/** Unified rate-limit headers from `fields`, keyed by the part after the prefix. */
const unified = (fields: Record<string, string>) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [`${prefix}-${k}`, v]));

test("full headers", () => {
  const headers = unified({
    status: "allowed",
    reset: "100",
    "overage-status": "allowed",
    "overage-in-use": "true",
    "5h-utilization": "0.25",
    "5h-reset": "200",
    "7d-utilization": "0.5",
    "7d-reset": "300",
  });
  assert.deepEqual(unifiedRateLimit(headers), {
    status: "allowed",
    resetsAtMs: 100_000,
    overageStatus: "allowed",
    overageInUse: true,
    windows: { "5h": { utilization: 0.25, resetsAtMs: 200_000 }, "7d": { utilization: 0.5, resetsAtMs: 300_000 } },
  });
});

test("no status header", () => assert.equal(unifiedRateLimit({ "content-type": "text/event-stream", [`${prefix}-5h-utilization`]: "0.1" }), undefined));

test("status without utilization leaves the windows out", () => {
  assert.deepEqual(unifiedRateLimit(unified({ status: "allowed", "5h-reset": "200" })), { status: "allowed", overageInUse: false, windows: {} });
});

test("non-numeric values are left out", () => {
  const state = unifiedRateLimit(unified({ status: "rejected", reset: "soon", "7d-utilization": "high", "5h-utilization": "1", "5h-reset": "x" }));
  assert.deepEqual(state, { status: "rejected", overageInUse: false, windows: { "5h": { utilization: 1 } } });
});
