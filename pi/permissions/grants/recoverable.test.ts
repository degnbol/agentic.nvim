import assert from "node:assert/strict";
import { test } from "node:test";
import { type FileState, unrecoverableReason } from "./recoverable.ts";

const clean: FileState = { exists: true, isDirectory: false, tracked: true, gitUnknown: false, hunks: [], tmp: false, owned: new Set() };
const dirty: FileState = { ...clean, hunks: [{ startLine: 5, endLine: 6, count: 2 }] };
const safe = (...args: Parameters<typeof unrecoverableReason>) => unrecoverableReason(...args) === undefined;

test("a write or delete is safe on a clean tracked file, not on an untracked or dirty one", () => {
  for (const kind of ["write", "delete"] as const) {
    assert.ok(safe(kind, clean), kind);
    assert.ok(!safe(kind, { ...clean, tracked: false }), kind);
    assert.ok(!safe(kind, dirty), kind);
  }
});

test("a new file may be written but not deleted; a directory is never deleted", () => {
  const missing = { ...clean, exists: false, tracked: false };
  assert.ok(safe("write", missing));
  assert.ok(safe("edit", missing));
  assert.ok(!safe("delete", missing));
  assert.ok(!safe("delete", { ...clean, isDirectory: true }));
});

test("scratch takes writes and edits; a delete of scratch is not judged as recoverable", () => {
  const scratch = { ...clean, tracked: false, tmp: true };
  assert.ok(safe("write", scratch));
  assert.ok(safe("edit", scratch));
  assert.ok(!safe("delete", scratch));
});

test("when git cannot answer, nothing is safe, scratch included", () => {
  const unknown = { ...clean, tracked: false, tmp: true, gitUnknown: true };
  for (const kind of ["write", "edit", "delete"] as const) assert.ok(!safe(kind, unknown), kind);
});

test("an edit of a dirty file is safe only where it keeps the user's lines", () => {
  const away = { range: [1, 2] as const, insertsOnly: false };
  const over = { range: [5, 5] as const, insertsOnly: false };
  assert.ok(safe("edit", dirty, [away]));
  assert.ok(!safe("edit", dirty, [away, over]));
  assert.ok(safe("edit", dirty, [{ range: [5, 5], insertsOnly: true }]));
  assert.ok(!safe("edit", dirty, [{ range: undefined, insertsOnly: false }]));
  assert.ok(safe("edit", { ...dirty, owned: new Set([4, 5, 6, 7]) }, [over]));
  assert.ok(safe("edit", { ...dirty, owned: new Set([5, 6]) }, [over]));
  assert.ok(!safe("edit", { ...dirty, owned: new Set([6, 7]) }, [over]));
  assert.ok(!safe("edit", { ...dirty, owned: new Set([5, 7]) }, [over]));
  const deletion = { ...clean, hunks: [{ startLine: 5, endLine: 5, count: 0 }], owned: new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]) };
  assert.ok(!safe("edit", deletion, [over]));
});
