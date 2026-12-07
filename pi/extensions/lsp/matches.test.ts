import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { textMatches, wordAt } from "./matches.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lsp-matches-")));
after(() => rmSync(tmp, { recursive: true }));
const file = join(tmp, "a.lua");
writeFileSync(file, ["-- é😀 foo(foo)", "foobar foo_x xfoo", "a.b+c a.b+c"].join("\n"));

test("textMatches gives 0-based UTF-16 positions of whole words", async () => {
  assert.deepEqual(await textMatches("foo", [tmp]), [
    { file, line: 0, character: 7 },
    { file, line: 0, character: 11 },
  ]);
});

test("textMatches searches a name with regex characters as text", async () => {
  assert.deepEqual(await textMatches("a.b+c", [file]), [
    { file, line: 2, character: 0 },
    { file, line: 2, character: 6 },
  ]);
});

test("textMatches gives none for a name that does not occur", async () => {
  assert.deepEqual(await textMatches("missing", [tmp]), []);
});

test("textMatches throws when rg fails", async () => {
  await assert.rejects(textMatches("foo", [join(tmp, "missing")]), /rg:/);
});

test("wordAt gives the word that holds a character or ends before it", () => {
  const cases: [string, number, string][] = [
    ["local x = foo_bar(1)", 10, "foo_bar"],
    ["local x = foo_bar(1)", 13, "foo_bar"],
    ["local x = foo_bar(1)", 17, "foo_bar"],
    ["local x = foo_bar(1)", 8, ""],
    ["", 0, ""],
  ];
  for (const [line, character, word] of cases) assert.equal(wordAt(line, character), word, `${line} ${character}`);
});
