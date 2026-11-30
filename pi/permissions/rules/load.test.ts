import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadRules, rulesFrom } from "./load.ts";

const dir = mkdtempSync(join(tmpdir(), "rules-load-"));
after(() => rmSync(dir, { recursive: true }));

test("rulesFrom strips leading dashes from option identifiers", () => {
  const rules = rulesFrom({
    foo: {
      ask: [
        {
          options: ["--exec", "-x"],
          leading_options: ["-c"],
          options_after: { positionals: ["put"], options: ["-f"] },
          unless: [{ option_values: { options: ["--method"], values: ["GET"] } }],
        },
      ],
      writes: [{ options: ["--output"] }],
    },
  });
  assert.deepEqual(rules.get("foo")!.entry, {
    ask: [
      {
        options: ["exec", "x"],
        leading_options: ["c"],
        options_after: { positionals: ["put"], options: ["f"] },
        unless: [{ option_values: { options: ["method"], values: ["GET"] } }],
      },
    ],
    writes: [{ options: ["output"] }],
  });
});

test("rulesFrom merges a user entry over the bundled one", () => {
  const bundled = {
    git: {
      read_only: [{ positionals: ["log"] }],
      ask: [{ positionals: ["push"] }],
      arity: { "": { takers: ["-C"] }, config: { booleans: ["--global"] } },
      writes: [{ options: ["output"] }],
      runs: [{ path: ".a" }],
    },
    ls: { read_only: [{}] },
  };
  const user = {
    git: { ask: [], arity: { "": { takers: ["-c"] } }, writes: [{ options: ["o"] }], runs: [{ path: ".b" }] },
    ls: null,
    make: { read_only: [{ positionals: ["test"] }] },
  };
  const rules = rulesFrom(bundled, user);
  assert.deepEqual(rules.get("git"), {
    entry: {
      read_only: [{ positionals: ["log"] }],
      ask: [],
      arity: { "": { takers: ["-c"] }, config: { booleans: ["--global"] } },
      writes: [{ options: ["o"] }],
      runs: [{ path: ".a" }, { path: ".b" }],
    },
    userKinds: new Set(["ask"]),
  });
  assert.equal(rules.has("ls"), false);
  assert.deepEqual(rules.get("make")!.userKinds, new Set(["read_only"]));
});

test("rulesFrom throws on a defect, naming the source and the place", () => {
  const cases: [object, RegExp][] = [
    [{ foo: { read_only: [{ option: ["x"] }] } }, /user rules\/foo\/read_only\/0/],
    [{ foo: { deny: [{ options: ["f"], unless: [{}] }] } }, /\/foo\/deny\/0/],
    [{ foo: { arity: { "": { takers: ["--a=b"] } } } }, /\/foo\/arity\/\/takers\/0/],
    [{ foo: { read_only: [{ bundle: ["ab"] }] } }, /\/foo\/read_only\/0\/bundle\/0/],
    [{ "*": { arity: { "": { takers: ["-x"] } } } }, /\/\*: .*arity/],
    [{ "*": { writes: [{ options: ["o"] }] } }, /\/\*: .*writes/],
    [{ foo: { runs: [{ path: "/etc/x" }] } }, /\/foo\/runs\/0: .*relative/],
    [{ foo: { runs: [{ path: "a*/x" }] } }, /\/foo\/runs\/0: .*last segment/],
    [{ foo: { runs: [{ path: "x", keys: ["a"] }] } }, /\/foo\/runs\/0: .*format/],
    [{ foo: { read_only: [{ options: [] }] } }, /\/foo\/read_only\/0\/options: /],
  ];
  for (const [user, error] of cases) assert.throws(() => rulesFrom({}, user), error, JSON.stringify(user));
});

test("loadRules reads the user file's rules, and loads again when a file changes", () => {
  const bundled = join(dir, "rules.json");
  const user = join(dir, "permissions.json");
  writeFileSync(bundled, JSON.stringify({ ls: { read_only: [{}] } }));
  const first = loadRules(bundled, user);
  assert.deepEqual([...first.keys()], ["ls"]);
  assert.equal(loadRules(bundled, user), first);
  writeFileSync(user, JSON.stringify({ rules: { cat: { read_only: [{}] } }, options: { tier: "read_only" } }));
  const second = loadRules(bundled, user);
  assert.deepEqual([...second.keys()], ["ls", "cat"]);
  writeFileSync(user, "{");
  utimesSync(user, new Date(), new Date(Date.now() + 5000));
  assert.throws(() => loadRules(bundled, user), new RegExp(user));
  writeFileSync(user, JSON.stringify([]));
  utimesSync(user, new Date(), new Date(Date.now() + 10000));
  assert.throws(() => loadRules(bundled, user), /an object/);
});

test("rulesFrom throws on an option identifier with no name", () => {
  for (const id of ["-", "--", "", "a=b", "a b"]) assert.throws(() => rulesFrom({}, { foo: { ask: [{ options: [id] }] } }), /\/foo\/ask\/0\/options\/0/, id);
});

test("rulesFrom throws on an empty unless gate", () => {
  assert.throws(() => rulesFrom({}, { foo: { ask: [{ options: ["x"], unless: [{}] }] } }), /\/foo\/ask\/0\/unless\/0: an empty unless gate/);
  assert.throws(() => rulesFrom({}, { foo: { read_only: [{ unless: [{ options: ["x"], unless: [{}] }] }] } }), /unless\/0\/unless\/0/);
});
