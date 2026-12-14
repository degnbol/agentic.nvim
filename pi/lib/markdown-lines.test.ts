import assert from "node:assert/strict";
import { test } from "node:test";
import { landmark, linesOutsideCode, markdownTitle } from "./markdown-lines.ts";

test("linesOutsideCode skips fenced blocks, closed only by a fence of the same character and length", () => {
  const lines = ["a", "~~~", "```", "b", "~~~", "c", "````js", "```", "d", "````", "e", "```", "f"];
  assert.deepEqual(linesOutsideCode(lines), [
    { text: "a", number: 1 },
    { text: "c", number: 6 },
    { text: "e", number: 11 },
  ]);
});

test("landmark gives heading text without emphasis, or the PDF page", () => {
  assert.equal(landmark("## **Code availability**"), "Code availability");
  assert.equal(landmark("# Title  "), "Title");
  assert.equal(landmark("<!-- page 12 -->"), "page 12");
  assert.equal(landmark("#hashtag"), undefined);
  assert.equal(landmark("text"), undefined);
});

test("markdownTitle is the H1 of the first non-blank line after the frontmatter", () => {
  assert.equal(markdownTitle("# Title\nbody\n"), "Title");
  assert.equal(markdownTitle("---\nname: x\n---\n\n  \n# Title\r\nbody\n"), "Title");
  assert.equal(markdownTitle("\n# Title  \n"), "Title  ");
  assert.equal(markdownTitle("text\n# Title\n"), undefined);
  assert.equal(markdownTitle("## Section\n"), undefined);
  assert.equal(markdownTitle("#Title\n"), undefined);
  assert.equal(markdownTitle(" # Title\n"), undefined);
  assert.equal(markdownTitle(""), undefined);
  assert.equal(markdownTitle("---\nname: x\n# Title\n"), undefined);
});
