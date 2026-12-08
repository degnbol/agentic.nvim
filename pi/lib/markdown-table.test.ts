import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownTable } from "./markdown-table.ts";

test("markdownTable", () => {
  assert.equal(markdownTable(["a", "b"], [["1", "x|y"], ["2", "p\nq"]]), "| a | b |\n| --- | --- |\n| 1 | x\\|y |\n| 2 | p q |");
});

test("markdownTable without rows", () => assert.equal(markdownTable(["a"], []), "| a |\n| --- |"));
