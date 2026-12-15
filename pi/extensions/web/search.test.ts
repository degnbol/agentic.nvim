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

/**
 * Makes `<root>/node_modules/bridge`, and the SDK hoisted next to it with `sdk.mjs`
 * as its module when `sdk` is given.
 *
 * @returns The directory of `bridge`.
 */
function hoisted(root: string, sdk?: string): string {
  const pkg = join(root, "node_modules/bridge");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), '{"name":"bridge"}');
  if (sdk === undefined) return pkg;
  const dir = join(root, "node_modules/@anthropic-ai/claude-agent-sdk");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"name":"@anthropic-ai/claude-agent-sdk","exports":{".":{"default":"./sdk.mjs"}}}');
  writeFileSync(join(dir, "sdk.mjs"), sdk);
  return pkg;
}

test("loadQuery loads the SDK the package resolves, and throws when it does not resolve or load", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "web-sdk-"));
  t.after(() => rmSync(root, { recursive: true }));
  const loaded = await loadQuery(hoisted(join(root, "a"), "export const query = () => 'hoisted';\n"));
  assert.equal(loaded({ prompt: "", options: {} }), "hoisted");
  await assert.rejects(loadQuery(hoisted(join(root, "b"))), { code: "MODULE_NOT_FOUND" });
  await assert.rejects(loadQuery(hoisted(join(root, "c"), "export const query = ;\n")), SyntaxError);
});
