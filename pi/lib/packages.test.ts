import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installedPackageDir } from "./packages.ts";

test("installedPackageDir finds a package of the settings by its package.json name", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-packages-"));
  t.after(() => rmSync(root, { recursive: true }));
  const agentDir = join(root, "agent");
  const pkg = join(root, "some-checkout");
  mkdirSync(agentDir);
  mkdirSync(pkg);
  writeFileSync(join(pkg, "package.json"), '{"name":"wanted"}');
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [join(root, "missing"), pkg] }));
  assert.equal(installedPackageDir("wanted", root, agentDir), pkg);
  assert.equal(installedPackageDir("other", root, agentDir), undefined);
});
