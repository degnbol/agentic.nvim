import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { findTokens } from "./markdown-paths.ts";

describe("findTokens", () => {
  const tokens = (text: string) => findTokens(text).map(({ line, raw, path, fragment, cmd }) => ({ line, raw, path, fragment, cmd }));
  const raws = (text: string) => findTokens(text).map((t) => t.raw);
  test("path forms", () =>
    assert.deepEqual(raws("@./a.md @~/b.md @/c.md @d.md @_e.md"), ["@./a.md", "@~/b.md", "@/c.md", "@d.md", "@_e.md"]));
  test("not a path", () => assert.deepEqual(raws("@ @/ @#x @@y @(z) a@b.md"), []));
  test("fragments", () =>
    assert.deepEqual(tokens("@a.md#L3-9 @b.md#L4 @c.md#some-heading"), [
      { line: 1, raw: "@a.md#L3-9", path: "a.md", fragment: "L3-9", cmd: undefined },
      { line: 1, raw: "@b.md#L4", path: "b.md", fragment: "L4", cmd: undefined },
      { line: 1, raw: "@c.md#some-heading", path: "c.md", fragment: "some-heading", cmd: undefined },
    ]));
  test("trailing punctuation", () => assert.deepEqual(raws("see @a.md, @b.md. (@c.md) @d.md;"), ["@a.md", "@b.md", "@d.md"]));
  test("after an opening parenthesis is not a token", () => assert.deepEqual(raws("(@c.md)"), []));
  test("escaped space", () => assert.deepEqual(findTokens("@my\\ file.md")[0].path, "my file.md"));
  test("code span", () => assert.deepEqual(raws("`@a.md` and @b.md"), ["@b.md"]));
  test("fenced code", () => assert.deepEqual(raws("```\n@a.md\n```\n@b.md"), ["@b.md"]));
  test("indented code", () => assert.deepEqual(raws("para\n\n    @a.md\n\n@b.md"), ["@b.md"]));
  test("link text and target", () => assert.deepEqual(raws("[see @a.md](x.md) @b.md"), ["@a.md", "@b.md"]));
  test("html comment residue", () => assert.deepEqual(raws("<!-- @a.md --> @b.md"), ["@b.md"]));
  test("frontmatter has no tokens, but counts lines", () =>
    assert.deepEqual(tokens("---\nx: @a.md\n---\n@b.md"), [{ line: 4, raw: "@b.md", path: "b.md", fragment: undefined, cmd: undefined }]));
  test("lines in a paragraph", () => assert.deepEqual(findTokens("text\n@a.md\nmore @b.md").map((t) => t.line), [2, 3]));
  test("command", () =>
    assert.deepEqual(tokens("run !`echo hi` now"), [{ line: 1, raw: "!`echo hi`", path: undefined, fragment: undefined, cmd: "echo hi" }]));
  test("code span without !", () => assert.deepEqual(raws("run `echo hi` now"), []));
  test("escaped !", () => assert.deepEqual(raws("run \\!`echo hi` now"), []));
  test("document order", () => assert.deepEqual(raws("!`x` @a.md\n@b.md !`y`"), ["!`x`", "@a.md", "@b.md", "!`y`"]));
});
