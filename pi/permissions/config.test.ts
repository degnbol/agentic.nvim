import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DEFAULT_OPTIONS, loadConfig } from "./config.ts";
import { DEFAULT_POLICY } from "./policy.ts";

const root = mkdtempSync(join(tmpdir(), "config-"));
after(() => rmSync(root, { recursive: true }));

/** Writes a file with a new mtime, so the cache sees a change. */
let tick = 0;
function write(path: string, text: string) {
  writeFileSync(path, text);
  tick += 5000;
  utimesSync(path, new Date(), new Date(Date.now() + tick));
}

/** A new config directory, with the path of its permissions.json. */
let n = 0;
function configDir(): { path: string } {
  const dir = join(root, String(n++));
  mkdirSync(dir);
  return { path: join(dir, "permissions.json") };
}

test("a missing file gives the default policy and the default options", () => {
  const config = loadConfig(configDir().path);
  assert.deepEqual(config.policy, DEFAULT_POLICY);
  assert.deepEqual(config.options, DEFAULT_OPTIONS);
});

test("the file's policy rules come before the default rules, and its options over the defaults", () => {
  const { path } = configDir();
  const rule = { effect: "write", verdict: "ask" };
  write(path, JSON.stringify({ policy: [rule], options: { classifier: false } }));
  const config = loadConfig(path);
  assert.deepEqual(config.policy, [rule, ...DEFAULT_POLICY]);
  assert.equal(config.options.classifier, false);
  assert.deepEqual(config.options.defaultGrant, DEFAULT_OPTIONS.defaultGrant);
  assert.equal(loadConfig(path), config);
});

test("rules, commands, tier, tmpCleanup and approvedKinds fail, naming the new place", () => {
  const cases: [object, RegExp][] = [
    [{ rules: {} }, /permissions\.json\/rules: command data are in agentic\/commands\.json/],
    [{ commands: {} }, /permissions\.json\/commands: command data are in agentic\/commands\.json/],
    [{ options: { tier: "read_only" } }, /options\/tier: `policy` rules/],
    [{ options: { tier: null } }, /options\/tier: `policy` rules/],
    [{ options: { tmpCleanup: true } }, /options\/tmpCleanup: a `policy` rule/],
    [{ options: { approvedKinds: ["read"] } }, /options\/approvedKinds: .*`policy` rules/],
  ];
  for (const [file, error] of cases) {
    const { path } = configDir();
    write(path, JSON.stringify(file));
    assert.throws(() => loadConfig(path), error, JSON.stringify(file));
  }
});

test("an invalid file throws with its path", () => {
  const { path } = configDir();
  for (const text of [
    "{",
    "[]",
    JSON.stringify({ other: 1 }),
    JSON.stringify({ policy: [{ effect: "write/get", verdict: "allow" }] }),
    JSON.stringify({ policy: [{ effect: "read", verdict: "maybe" }] }),
    JSON.stringify({ policy: [{ effect: "read", target: {}, verdict: "allow" }] }),
    JSON.stringify({ policy: [{ effect: "read", target: { scope: ["nowhere"] }, verdict: "allow" }] }),
  ]) {
    write(path, text);
    assert.throws(() => loadConfig(path), new RegExp(path), text);
  }
});
