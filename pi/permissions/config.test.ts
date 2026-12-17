import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DEFAULT_OPTIONS, loadConfig } from "./config.ts";
import { DEFAULT_POLICY } from "./policy.ts";

const root = mkdtempSync(join(tmpdir(), "config-"));
after(() => rmSync(root, { recursive: true }));
const bundled = { ls: {} };

/** Writes a file with a new mtime, so the cache sees a change. */
let tick = 0;
function write(path: string, text: string) {
  writeFileSync(path, text);
  tick += 5000;
  utimesSync(path, new Date(), new Date(Date.now() + tick));
}

/** A new config directory, with the path of its permissions.json. */
let n = 0;
function configDir(): { dir: string; path: string } {
  const dir = join(root, String(n++));
  mkdirSync(dir);
  return { dir, path: join(dir, "permissions.json") };
}

test("missing files give the bundled command data, the default policy and the default options", () => {
  const config = loadConfig(bundled, configDir().path);
  assert.deepEqual([...config.commands.keys()], ["ls"]);
  assert.deepEqual(config.policy, DEFAULT_POLICY);
  assert.deepEqual(config.options, DEFAULT_OPTIONS);
});

test("the file's policy rules come before the default rules, and its options over the defaults", () => {
  const { path } = configDir();
  const rule = { effect: "write", verdict: "ask" };
  write(path, JSON.stringify({ policy: [rule], options: { classifier: false } }));
  const config = loadConfig(bundled, path);
  assert.deepEqual(config.policy, [rule, ...DEFAULT_POLICY]);
  assert.equal(config.options.classifier, false);
  assert.deepEqual(config.options.defaultGrant, DEFAULT_OPTIONS.defaultGrant);
  assert.equal(loadConfig(bundled, path), config);
});

test("user command data load from agentic/commands.json beside the config and merge over the bundled data", () => {
  const { dir, path } = configDir();
  write(join(dir, "commands.json"), JSON.stringify({ cat: {}, ls: null }));
  assert.deepEqual([...loadConfig(bundled, path).commands.keys()], ["cat"]);
  write(join(dir, "commands.json"), JSON.stringify({ cat: { read_only: [{}] } }));
  assert.throws(() => loadConfig(bundled, path), /commands\.json\/cat\/read_only: .*`calls`/);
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
    assert.throws(() => loadConfig(bundled, path), error, JSON.stringify(file));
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
    assert.throws(() => loadConfig(bundled, path), new RegExp(path), text);
  }
});
