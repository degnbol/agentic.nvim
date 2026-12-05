import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatSearchResult, loadQuery } from "./search.ts";

test("formatSearchResult lists the links and keeps the summary without the reminder", () => {
  const result = [
    'Web search results for query: "q"',
    "",
    'Links: [{"title":"A [PDF]","url":"https://a.org/x"},{"title":"B","url":"https://b.org/"}]',
    "",
    "Summary line one.",
    "",
    "Summary line two.",
    "",
    "",
    "REMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.",
  ].join("\n");
  assert.equal(formatSearchResult(result), "- A [PDF]\n  https://a.org/x\n- B\n  https://b.org/\n\nSummary line one.\n\nSummary line two.");
});

test("formatSearchResult keeps a result of another shape as it is", () => {
  assert.equal(formatSearchResult("No results."), "No results.");
});

test("loadQuery gives undefined without the SDK, and throws for an SDK that does not load", async (t) => {
  const agentDir = mkdtempSync(join(tmpdir(), "web-agent-"));
  t.after(() => rmSync(agentDir, { recursive: true }));
  assert.equal(await loadQuery(agentDir), undefined);
  const sdk = join(agentDir, "npm/node_modules/@anthropic-ai/claude-agent-sdk");
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(sdk, "sdk.mjs"), "export const query = ;\n");
  await assert.rejects(loadQuery(agentDir), SyntaxError);
});
