import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEdits, editableText } from "./edits.ts";

test("editableText drops a byte order mark and CR line ends", () => {
  assert.equal(editableText("\uFEFFa\r\nb\rc\n"), "a\nb\nc\n");
});

const text = "alpha beta gamma";
test("one edit", () => assert.equal(applyEdits(text, [{ oldText: "beta", newText: "B" }]), "alpha B gamma"));
test("edits match the original, in any order", () =>
  assert.equal(
    applyEdits(text, [
      { oldText: "gamma", newText: "beta" },
      { oldText: "alpha", newText: "A" },
    ]),
    "A beta beta",
  ));
test("no match", () => assert.equal(applyEdits(text, [{ oldText: "delta", newText: "" }]), undefined));
test("not unique", () => assert.equal(applyEdits("a a", [{ oldText: "a", newText: "b" }]), undefined));
test("empty old text", () => assert.equal(applyEdits(text, [{ oldText: "", newText: "x" }]), undefined));
test("overlap", () =>
  assert.equal(
    applyEdits(text, [
      { oldText: "alpha beta", newText: "" },
      { oldText: "beta gamma", newText: "" },
    ]),
    undefined,
  ));
