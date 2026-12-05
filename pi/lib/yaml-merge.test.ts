import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseDocument } from "yaml";
import { applyValue } from "./yaml-merge.ts";

/** Returns the text of `yaml` after applying `value`. */
function applied(yaml: string, value: unknown): string {
  const doc = parseDocument(yaml);
  applyValue(doc, value);
  return String(doc);
}

describe("applyValue", () => {
  test("keeps comments and key order, changes scalars, adds and removes keys", () => {
    const before = `# head
b: 1 # b note
a: x
# about c
c: gone
`;
    assert.equal(applied(before, { a: "y", b: 1, d: true }), `# head
b: 1 # b note
a: y
d: true
`);
  });

  test("matches object items by id and keeps their comments", () => {
    const before = `items:
  # first
  - id: c1
    what: one
  # second
  - id: c2
    what: two # keep
  - id: c3
    what: three
`;
    assert.equal(applied(before, { items: [{ id: "c2", what: "two" }, { id: "c1", what: "uno" }, { id: "c4", what: "four" }] }), `items:
  # second
  - id: c2
    what: two # keep
  # first
  - id: c1
    what: uno
  - id: c4
    what: four
`);
  });

  test("matches scalar items of a needs list by value", () => {
    const before = `needs:
  - c1 # first
  - q2
  - c3
`;
    assert.equal(applied(before, { needs: ["c3", "c1", "c5"] }), `needs:
  - c3
  - c1 # first
  - c5
`);
  });

  test("an empty document gets the value", () => {
    assert.equal(applied("", { a: [1] }), "a:\n  - 1\n");
  });
});
