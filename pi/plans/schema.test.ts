import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { jsonSchema } from "./gen-schema.ts";
import { schemaIssues } from "./validate.ts";

const base = { title: "t", summary: "s" };
const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

describe("schema limits", () => {
  const cases: [string, object, [string, RegExp][]][] = [
    ["80 words", { ...base, motivation: ` ${words(80)}\n` }, []],
    ["81 words", { ...base, motivation: words(81) }, [["/motivation", /^Has 81 words; must have at most 80 words$/]]],
    ["200 words with line breaks", { ...base, background: words(200).replace(/ /g, "\n") }, []],
    ["201 words", { ...base, background: words(201) }, [["/background", /at most 200 words/]]],
    ["a two-line summary", { ...base, summary: "a\nb" }, [["/summary", /^Has 2 words on 2 lines; must be one line/]]],
    ["a 24-word summary", { ...base, summary: ` ${words(24)} ` }, []],
    ["a 25-word summary", { ...base, summary: words(25) }, [["/summary", /one line of at most 24 words/]]],
    ["a 12-word title", { ...base, title: words(12) }, []],
    ["a two-line title", { ...base, title: "a\nb" }, [["/title", /one line/]]],
    ["a 13-word title", { ...base, title: words(13) }, [["/title", /at most 12 words/]]],
    ["a 40-word change", { ...base, decisions: [{ id: "d1", what: "w", changes: [{ id: "c1", what: words(40) }] }] }, []],
    ["a 41-word change", { ...base, decisions: [{ id: "d1", what: "w", changes: [{ id: "c1", what: words(41) }] }] }, [["/decisions/d1/changes/c1/what", /at most 40 words/]]],
    ["a 50-word issue", { ...base, decisions: [{ id: "d1", issue: words(50) }] }, []],
    ["a 51-word reason", { ...base, relations: [{ id: "r1", type: "after", plan: "a", reason: words(51) }] }, [["/relations/r1/reason", /at most 50 words/]]],
    ["an unknown field", { ...base, status: "spec" }, [["/status", /Unknown field/]]],
    ["missing summary", { title: "t" }, [["", /summary/]]],
    ["priority 4", { ...base, priority: 4 }, [["/priority", /./]]],
    ["a relation target with a path", { ...base, relations: [{ id: "r1", type: "after", plan: "a/b" }] }, [["/relations/r1/plan", /pattern/]]],
    [
      "a pointer through ids",
      { ...base, decisions: [{ id: "d1", what: "w" }, { id: "d2", what: "w", changes: [{ id: "c5", kind: "rename" }] }] },
      [["/decisions/d2/changes/c5/kind", /./]],
    ],
    ["a 32-character item id", { ...base, non_goals: [{ id: "n".repeat(32), text: "t" }] }, []],
    ["a 33-character item id", { ...base, non_goals: [{ id: "n".repeat(33), text: "t" }] }, [[`/non_goals/${"n".repeat(33)}/id`, /pattern/]]],
    ["needs with duplicates", { ...base, decisions: [{ id: "d1", what: "w", changes: [{ id: "c1", what: "x", needs: ["q1", "q1"] }] }] }, [["/decisions/d1/changes/c1/needs", /duplicate/]]],
  ];
  for (const [name, plan, expected] of cases)
    test(name, () => {
      const issues = schemaIssues(plan, "k");
      assert.deepEqual(issues.map((i) => i.pointer), expected.map(([p]) => p));
      issues.forEach((issue, i) => {
        assert.match(issue.message, expected[i][1]);
      });
    });
});

test("committed schema.json is the generated one", () => {
  assert.equal(readFileSync(new URL("schema.json", import.meta.url), "utf8"), jsonSchema());
});
