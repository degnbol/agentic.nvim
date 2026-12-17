import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { changedSnapshot, type GuardTarget, guardRefusal } from "./check.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "guard-")));
after(() => rmSync(base, { recursive: true }));
const dir = join(base, "dir");
const outside = join(base, "outside");
mkdirSync(dir);
mkdirSync(outside);
writeFileSync(join(dir, "x"), "x\n");
writeFileSync(join(outside, "secret"), "s\n");
symlinkSync(join(outside, "secret"), join(dir, "to-secret"));
writeFileSync(join(dir, "file"), "f\n");

/** The refusal's detail, or `ok`. */
function check(targets: GuardTarget[], protectedPaths: string[] = []): string {
  const result = guardRefusal(targets, { protectedPaths });
  return "refusal" in result ? result.refusal.detail! : "ok";
}

test("a write needs an absolute path that resolves", () => {
  assert.equal(check([{ path: join(dir, "new"), delete: false }]), "ok");
  assert.equal(check([{ path: "dir/x", delete: false }]), "a relative path");
  assert.equal(check([{ path: join(dir, "file/below"), delete: false }]), "the path does not resolve");
  assert.equal(check([{ path: `${dir}/../dir/x`, delete: false }]), "the path does not resolve");
});

test("a protected path refuses in literal or resolved form; a delete of a link to one does not", () => {
  assert.equal(check([{ path: join(dir, "new"), delete: false }], [dir]), "a protected path");
  assert.equal(check([{ path: join(dir, "to-secret"), delete: false }], [outside]), "a protected path");
  assert.equal(check([{ path: join(dir, "to-secret"), delete: true }], [join(outside, "secret")]), "a protected path");
  assert.equal(check([{ path: join(dir, "to-secret"), delete: true }], [join(outside, "other")]), "ok");
});

test("a target refuses when its file changes or its path resolves elsewhere after the check", () => {
  const x = join(dir, "x");
  const before = guardRefusal([{ path: x, delete: false }], { protectedPaths: [] });
  assert.ok("snapshots" in before);
  assert.equal(changedSnapshot(before.snapshots), undefined);
  writeFileSync(x, "changed, longer\n");
  assert.equal(changedSnapshot(before.snapshots)?.detail, "the file changed during the check");
  const link = join(dir, "moving");
  symlinkSync(join(dir, "x"), link);
  const linked = guardRefusal([{ path: link, delete: false }], { protectedPaths: [] });
  assert.ok("snapshots" in linked);
  rmSync(link);
  symlinkSync(join(outside, "secret"), link);
  assert.equal(changedSnapshot(linked.snapshots)?.detail, "the file changed during the check");
});
