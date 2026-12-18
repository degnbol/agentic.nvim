import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { FactSource, TargetFacts } from "./facts.ts";
import { compilePolicy, mayDeny, type PolicyEffect, type PolicyRule, policyVerdict } from "./policy.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "policy-")));
after(() => rmSync(dir, { recursive: true }));
mkdirSync(join(dir, "secrets"));
symlinkSync(join(dir, "secrets"), join(dir, "link"));

const facts = (over: Partial<TargetFacts> = {}): TargetFacts => ({ written_earlier: false, scopes: new Set(), ...over });

/**
 * The verdict of the first matching rule, or `none`, and whether the facts
 * were read.
 */
async function first(rules: PolicyRule[], effect: PolicyEffect, given: TargetFacts | undefined = facts()): Promise<[string, boolean]> {
  let read = false;
  const source: FactSource | undefined = given && {
    scopes: () => {
      read = true;
      return given.scopes;
    },
    fact: async (name) => {
      read = true;
      return given[name];
    },
  };
  const rule = await policyVerdict(effect, source, compilePolicy(rules, dir));
  return [rule?.verdict ?? "none", read];
}

const allow = "allow" as const;
const ask = "ask" as const;
const deny = "deny" as const;

test("the first matching rule wins", async () => {
  const rules: PolicyRule[] = [
    { effect: "read", verdict: allow },
    { effect: "read", verdict: deny },
  ];
  assert.deepEqual(await first(rules, { kind: "read" }), ["allow", false]);
  assert.deepEqual(await first(rules, { kind: "write", mode: "truncate" }), ["none", false]);
});

test("a kind covers every mode; kind/mode only that mode", async () => {
  const rules: PolicyRule[] = [
    { effect: "write/delete", verdict: deny },
    { effect: "write", verdict: ask },
  ];
  assert.equal((await first(rules, { kind: "write", mode: "delete" }))[0], "deny");
  assert.equal((await first(rules, { kind: "write", mode: "format" }))[0], "ask");
  assert.equal((await first([{ effect: "net/get", verdict: allow }], { kind: "net", mode: "send" }))[0], "none");
});

test("an unknown target matches only rules without a target", async () => {
  const rules: PolicyRule[] = [
    { effect: "write", target: { facts: { recoverable: true } }, verdict: allow },
    { effect: "write", verdict: ask },
  ];
  assert.deepEqual(await first(rules, { kind: "write", mode: "modify" }, undefined), ["ask", false]);
  assert.deepEqual(await first(rules, { kind: "write", mode: "modify", path: "/x" }, undefined), ["ask", true]);
  assert.deepEqual(await first(rules, { kind: "write", mode: "modify", path: "/x" }, facts({ recoverable: true })), ["allow", true]);
});

test("facts must each have the value; a fact that git cannot tell matches neither", async () => {
  const rules: PolicyRule[] = [{ effect: "write", target: { facts: { tracked: false, directory: false } }, verdict: allow }];
  const effect: PolicyEffect = { kind: "write", mode: "delete", path: "/x" };
  assert.equal((await first(rules, effect, facts({ tracked: false, directory: false })))[0], "allow");
  assert.equal((await first(rules, effect, facts({ tracked: true, directory: false })))[0], "none");
  assert.equal((await first(rules, effect, facts({ directory: false })))[0], "none");
});

test("every listed scope must hold; store holds by the effect's flag", async () => {
  const rules: PolicyRule[] = [{ effect: "write", target: { scope: ["granted", "tmp"] }, verdict: allow }];
  const effect: PolicyEffect = { kind: "write", mode: "truncate", path: "/x" };
  assert.equal((await first(rules, effect, facts({ scopes: new Set(["granted", "tmp"]) })))[0], "allow");
  assert.equal((await first(rules, effect, facts({ scopes: new Set(["granted"]) })))[0], "none");
  const store: PolicyRule[] = [{ effect: "write", target: { scope: ["store"] }, verdict: allow }];
  assert.deepEqual(await first(store, { kind: "write", mode: "modify", dir: "/s", store: true }), ["allow", false]);
  assert.deepEqual(await first(store, { kind: "write", mode: "modify", dir: "/s" }), ["none", false]);
  assert.deepEqual(await first(store, { kind: "write", mode: "modify", store: true }), ["allow", false]);
});

test("hosts match a host and its subdomains", async () => {
  const rules: PolicyRule[] = [{ effect: "net", target: { hosts: ["example.com"] }, verdict: deny }];
  for (const [host, expected] of [
    ["example.com", "deny"],
    ["api.example.com", "deny"],
    ["badexample.com", "none"],
    [undefined, "none"],
  ] as const) {
    assert.equal((await first(rules, { kind: "net", mode: "get", ...(host ? { host } : {}) }))[0], expected, host);
  }
  assert.equal((await first(rules, { kind: "read", path: "/example.com" }))[0], "none");
});

test("paths match the target as written or resolved, globs included; a dir target also by the paths below it", async () => {
  const rules: PolicyRule[] = [
    { effect: "read", target: { paths: ["secrets"] }, verdict: deny },
    { effect: "read", target: { paths: ["/**/*token*"] }, verdict: deny },
  ];
  assert.equal((await first(rules, { kind: "read", path: join(dir, "secrets/a") }))[0], "deny");
  assert.equal((await first(rules, { kind: "read", path: join(dir, "link/a") }))[0], "deny");
  assert.equal((await first(rules, { kind: "read", path: "/home/u/gh-token.txt" }))[0], "deny");
  assert.equal((await first(rules, { kind: "read", path: "/home/u/.ssh/token" }))[0], "deny");
  assert.equal((await first(rules, { kind: "read", path: "/home/u/.gh-token" }))[0], "deny");
  assert.equal((await first(rules, { kind: "read", path: join(dir, "other") }))[0], "none");
  assert.equal((await first(rules, { kind: "read", dir: join(dir, "secrets") }))[0], "deny");
  // A directory read reaches the paths below it: a deny of a path below the directory holds it.
  assert.equal((await first(rules, { kind: "read", dir: dir }))[0], "deny");
  assert.equal((await first(rules, { kind: "read", dir: join(dir, "other") }))[0], "none");
  // A glob rooted above the directory does not.
  assert.equal((await first([rules[1]!], { kind: "read", dir: "/home/u" }))[0], "none");
  // An allow of a path below the directory does not allow the directory.
  assert.equal((await first([{ effect: "read", target: { paths: ["secrets"] }, verdict: allow }], { kind: "read", dir: dir }))[0], "none");
  assert.equal((await first([{ effect: "read", target: { paths: ["$NO_SUCH_VAR_X/a"] }, verdict: deny }], { kind: "read", path: "/a" }))[0], "none");
});

test("an allow by path does not reach a dot segment that its pattern does not name", async () => {
  const rules: PolicyRule[] = [{ effect: "write", target: { paths: ["."] }, verdict: allow }];
  assert.equal((await first(rules, { kind: "write", mode: "modify", path: join(dir, "a") }))[0], "allow");
  assert.equal((await first(rules, { kind: "write", mode: "modify", path: join(dir, ".git/hooks/x") }))[0], "none");
});

test("only an effect that a deny rule names may be denied", () => {
  const policy = compilePolicy([{ effect: "read", target: { paths: ["/a"] }, verdict: deny }, { effect: "write", verdict: ask }], dir);
  assert.equal(mayDeny({ kind: "read", path: "/b" }, policy), true);
  assert.equal(mayDeny({ kind: "write", mode: "modify", path: "/a" }, policy), false);
});

test("facts are read cheapest first, up to the first that differs", async () => {
  const asked: string[] = [];
  const source: FactSource = {
    scopes: () => new Set(),
    fact: async (name) => {
      asked.push(name);
      return name === "directory";
    },
  };
  const rule: PolicyRule = { effect: "write", target: { facts: { tracked: false, directory: false, written_earlier: false } }, verdict: allow };
  assert.equal(await policyVerdict({ kind: "write", mode: "modify", path: "/x" }, source, compilePolicy([rule], dir)), undefined);
  assert.deepEqual(asked, ["written_earlier", "directory"]);
});

test("a rule with paths alone reads no facts", async () => {
  assert.deepEqual(await first([{ effect: "read", target: { paths: ["/a"] }, verdict: deny }], { kind: "read", path: "/a" }), ["deny", false]);
});
