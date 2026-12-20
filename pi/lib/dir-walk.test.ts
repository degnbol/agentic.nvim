import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { statTree } from "./dir-walk.ts";

const CAP = { entries: 100, ms: 1000 };

test("statTree is undefined when an entry cannot be read", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dir-walk-"));
  // Read without search: the names list, their lstat fails.
  const closed = join(dir, "closed");
  mkdirSync(closed);
  writeFileSync(join(closed, "f"), "");
  chmodSync(closed, 0o600);
  t.after(() => {
    chmodSync(closed, 0o700);
    rmSync(dir, { recursive: true });
  });
  assert.equal(statTree(dir, CAP), undefined);
  chmodSync(closed, 0o700);
  assert.deepEqual([...statTree(dir, CAP)!.keys()].sort(), [closed, join(closed, "f")]);
});
