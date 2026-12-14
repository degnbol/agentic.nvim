import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadPython } from "../permissions/shell/parse.ts";
import { pythonWrites } from "./python-writes.ts";

const parser = await loadPython(join(import.meta.dirname, "../dist"));

/** Each target of `code` as `<mode> <path>`, `?` for a path that is not a literal, then `reads` when the code reads a file. */
function writes(code: string, dynamic = false): string[] {
  const found = pythonWrites(parser, code, dynamic);
  return [...found.targets.map((t) => `${t.mode} ${t.path ?? "?"}`), ...(found.reads ? ["reads"] : [])];
}

test("a literal target, through Path() and a module-level name", () => {
  assert.deepEqual(writes("open('a', 'w')"), ["truncate a"]);
  assert.deepEqual(writes("open('a', mode='a')"), ["append a"]);
  assert.deepEqual(writes("open('a', 'r+')"), ["modify a"]);
  assert.deepEqual(writes("from pathlib import Path\nPath('a').write_text('x')"), ["truncate a"]);
  assert.deepEqual(writes("p = Path('a')\np.open('wb')"), ["truncate a"]);
  assert.deepEqual(writes("f = 'a'\nwith open(f, 'w') as out: out.write('x')"), ["truncate a"]);
  assert.deepEqual(writes("open('~/a', 'w')"), ["truncate ./~/a"]);
});

test("a module open writes as the builtin does", () => {
  assert.deepEqual(writes("import gzip\ngzip.open('a.gz', 'wt')"), ["truncate a.gz"]);
  assert.deepEqual(writes("import io\nio.open('a', 'a')"), ["append a"]);
});

test("a rebound name, an f-string and a shell expansion are not literals", () => {
  assert.deepEqual(writes("f = 'a'\nf = 'b'\nopen(f, 'w')"), ["truncate ?"]);
  assert.deepEqual(writes("f = 'a'\nf += 'b'\nopen(f, 'w')"), ["truncate ?"]);
  assert.deepEqual(writes("def g(f):\n    open(f, 'w')"), ["truncate ?"]);
  assert.deepEqual(writes("n = 1\nopen(f'a{n}', 'w')"), ["truncate ?"]);
  assert.deepEqual(writes("import sys\nopen(sys.argv[1], 'w')"), ["truncate ?"]);
  assert.deepEqual(writes("open('$f', 'w')", true), ["truncate ?"]);
  assert.deepEqual(writes("open('$f', 'w')"), ["truncate $f"]);
});

test("reads: a read call, an open with no mode or a read mode", () => {
  assert.deepEqual(writes("open('a').read()"), ["reads"]);
  assert.deepEqual(writes("open('a', 'rb')"), ["reads"]);
  assert.deepEqual(writes("Path('a').read_text()"), ["reads"]);
  assert.deepEqual(writes("print(1)"), []);
  assert.deepEqual(writes("open(x, 'w')\nopen('b').read()"), ["truncate ?", "reads"]);
});

test("another open is neither a read nor a write", () => {
  assert.deepEqual(writes("from PIL import Image\nImage.open('a.png', 'png')"), []);
  assert.deepEqual(writes("import webbrowser\nwebbrowser.open(url)"), []);
});

test("a source with a syntax error gives none", () => {
  assert.deepEqual(writes("open('a', 'w'"), []);
});

test("targets keep source order", () => {
  assert.deepEqual(writes("open('a', 'w')\nopen('b', 'a')\nPath('c').write_bytes(b'')"), ["truncate a", "append b", "truncate c"]);
});
