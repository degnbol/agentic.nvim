import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DEFAULT_OPTIONS, loadConfig } from "./config.ts";

const dir = mkdtempSync(join(tmpdir(), "config-"));
after(() => rmSync(dir, { recursive: true }));
const bundled = { ls: { read_only: [{}] } };

/** Writes the config file with a new mtime, so the cache sees a change. */
let tick = 0;
function write(path: string, text: string) {
  writeFileSync(path, text);
  tick += 5000;
  utimesSync(path, new Date(), new Date(Date.now() + tick));
}

test("a missing file gives the bundled rules and the default options", () => {
  const config = loadConfig(bundled, join(dir, "missing.json"));
  assert.deepEqual([...config.rules.keys()], ["ls"]);
  assert.deepEqual(config.options, DEFAULT_OPTIONS);
});

test("the file's rules merge over the bundled rules, and its options over the defaults", () => {
  const path = join(dir, "permissions.json");
  write(path, JSON.stringify({ rules: { cat: { read_only: [{}] } }, options: { tier: null, classifier: false } }));
  const config = loadConfig(bundled, path);
  assert.deepEqual([...config.rules.keys()], ["ls", "cat"]);
  assert.equal(config.options.tier, undefined);
  assert.equal(config.options.classifier, false);
  assert.deepEqual(config.options.approvedKinds, DEFAULT_OPTIONS.approvedKinds);
  assert.equal(loadConfig(bundled, path), config);
});

test("approvedKinds accepts plan and fetch, which the default holds", () => {
  for (const kind of ["plan", "fetch"]) {
    assert.ok(DEFAULT_OPTIONS.approvedKinds.includes(kind), kind);
    const path = join(dir, `${kind}.json`);
    write(path, JSON.stringify({ options: { approvedKinds: ["read", kind] } }));
    assert.deepEqual(loadConfig(bundled, path).options.approvedKinds, ["read", kind]);
  }
});

test("an invalid file throws with its path", () => {
  const path = join(dir, "bad.json");
  for (const text of ["{", "[]", JSON.stringify({ options: { tier: "all" } }), JSON.stringify({ other: 1 }), JSON.stringify({ rules: { x: { ask: 1 } } })]) {
    write(path, text);
    assert.throws(() => loadConfig(bundled, path), new RegExp(path), text);
  }
});
