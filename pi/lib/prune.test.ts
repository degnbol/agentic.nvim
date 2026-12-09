import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { removeOldEntries } from "./prune.ts";

const DAY = 24 * 60 * 60 * 1000;

/** Sets the mtime of `path` to `days` days ago. */
function age(path: string, days: number): void {
  const time = new Date(Date.now() - days * DAY);
  utimesSync(path, time, time);
}

/** Writes `file` with an mtime `days` days ago. */
function writeAged(file: string, days: number): void {
  writeFileSync(file, "x");
  age(file, days);
}

test("removeOldEntries removes old files and directories and keeps new ones and symlink targets", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "prune-"));
  t.after(() => rmSync(root, { recursive: true }));
  const dir = join(root, "dir");
  const outside = join(root, "outside");
  mkdirSync(join(dir, "old-images"), { recursive: true });
  mkdirSync(join(dir, "new-images"));
  mkdirSync(join(outside, "target-images"), { recursive: true });
  writeAged(join(dir, "old.md"), 8);
  writeAged(join(dir, "old.pdf.123.abc.tmp"), 8);
  writeAged(join(dir, "new.md"), 1);
  writeAged(join(dir, "old-images", "1.png"), 8);
  writeAged(join(dir, "new-images", "1.png"), 8);
  writeAged(join(outside, "target.md"), 8);
  writeAged(join(outside, "target-images", "1.png"), 8);
  symlinkSync(join(outside, "target.md"), join(dir, "link.md"));
  symlinkSync(join(outside, "target-images"), join(dir, "link-images"));
  age(join(dir, "old-images"), 8);
  age(join(dir, "new-images"), 1);
  age(join(outside, "target-images"), 8);

  await removeOldEntries(dir, 7 * DAY);

  assert.equal(existsSync(join(dir, "old.md")), false);
  assert.equal(existsSync(join(dir, "old.pdf.123.abc.tmp")), false);
  assert.ok(existsSync(join(dir, "new.md")));
  assert.equal(existsSync(join(dir, "old-images")), false);
  assert.ok(existsSync(join(dir, "new-images", "1.png")));
  assert.ok(existsSync(join(outside, "target.md")));
  assert.ok(existsSync(join(outside, "target-images", "1.png")));
});

test("removeOldEntries removes nothing for a missing or symlinked directory", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "prune-"));
  t.after(() => rmSync(root, { recursive: true }));
  const real = join(root, "real");
  mkdirSync(real);
  writeAged(join(real, "old.md"), 8);
  symlinkSync(real, join(root, "link"));

  await removeOldEntries(join(root, "missing"), 7 * DAY);
  await removeOldEntries(join(root, "link"), 7 * DAY);

  assert.ok(existsSync(join(real, "old.md")));
});
