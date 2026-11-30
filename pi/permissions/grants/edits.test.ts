import assert from "node:assert/strict";
import { test } from "node:test";
import { editableText, editParts, editRecords, ownedRanges } from "./edits.ts";

const text = "a\nb\nc\nd\ne\n";

test("editableText drops a byte order mark and CR line ends", () => {
  assert.equal(editableText("﻿a\r\nb\rc\n"), "a\nb\nc\n");
});

test("editParts gives the lines each replacement spans and whether it only inserts", () => {
  assert.deepEqual(editParts(text, [{ oldText: "b\nc\n", newText: "x" }]), [{ range: [2, 3], insertsOnly: false }]);
  assert.deepEqual(editParts(text, [{ oldText: "d", newText: "d\nnew" }]), [{ range: [4, 4], insertsOnly: true }]);
  assert.deepEqual(editParts("x\nx\n", [{ oldText: "x", newText: "y" }]), [{ range: undefined, insertsOnly: false }]);
  assert.deepEqual(editParts(text, [{ oldText: "zz", newText: "y" }]), [{ range: undefined, insertsOnly: false }]);
});

test("editRecords places each new text where it lands after earlier replacements", () => {
  const records = editRecords("/f", text, [
    { oldText: "d", newText: "D1\nD2" },
    { oldText: "b\n", newText: "" },
    { oldText: "a", newText: "A1\nA2\nA3" },
  ]);
  // After: A1 A2 A3 c D1 D2 e
  assert.deepEqual(records, [
    { path: "/f", startLine: 1, lines: ["A1", "A2", "A3"] },
    { path: "/f", startLine: 5, lines: ["D1", "D2"] },
  ]);
});

test("editRecords gives none when a replacement is not found exactly once", () => {
  assert.deepEqual(editRecords("/f", text, [{ oldText: "a", newText: "A" }, { oldText: "zz", newText: "y" }]), []);
});

test("editRecords takes the whole lines around a part of a line", () => {
  assert.deepEqual(editRecords("/f", "let x = 1\n", [{ oldText: "1", newText: "2" }]), [{ path: "/f", startLine: 1, lines: ["let x = 2"] }]);
});

test("ownedRanges keeps the records whose lines are unchanged", () => {
  const lines = ["a", "X", "Y", "d"];
  const records = [
    { path: "/f", startLine: 2, lines: ["X", "Y"] },
    { path: "/f", startLine: 1, lines: ["X"] },
  ];
  assert.deepEqual(ownedRanges(records, lines), [[2, 3]]);
});
