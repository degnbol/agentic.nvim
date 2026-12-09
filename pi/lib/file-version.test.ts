import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileVersion } from "./file-version.ts";

const dir = mkdtempSync(join(tmpdir(), "file-version-"));
after(() => rmSync(dir, { recursive: true }));

test("fileVersion changes with a rename over the file, also at the same mtime and size", () => {
  const file = join(dir, "index");
  const next = join(dir, "index.lock");
  writeFileSync(file, "a");
  writeFileSync(next, "b");
  utimesSync(file, 1, 1);
  utimesSync(next, 1, 1);
  const before = fileVersion(file);
  renameSync(next, file);
  assert.notEqual(fileVersion(file), before);
});

test("fileVersion follows a symlink unless follow is false", () => {
  const target = join(dir, "target");
  const link = join(dir, "link");
  writeFileSync(target, "x");
  symlinkSync(target, link);
  assert.equal(fileVersion(link), fileVersion(target));
  assert.notEqual(fileVersion(link, { follow: false }), fileVersion(target));
});

test("fileVersion of a missing file is `missing`", () => {
  assert.equal(fileVersion(join(dir, "none")), "missing");
});
