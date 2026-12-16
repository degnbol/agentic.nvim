import assert from "node:assert/strict";
import { test } from "node:test";
import { rulesFrom } from "./load.ts";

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
      effects: [{ when: { options: ["--force"] }, kind: "write", mode: "truncate", targets: { options: ["--output"] } }],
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
    effects: [{ when: { options: ["force"] }, kind: "write", mode: "truncate", targets: { options: ["output"] } }],
  });
});

test("rulesFrom merges a user entry over the bundled one", () => {
  const bundled = {
    git: {
      read_only: [{ positionals: ["log"] }],
      ask: [{ positionals: ["push"] }],
      arity: { "": { takers: ["-C"] }, config: { booleans: ["--global"] } },
      effects: [{ kind: "write", mode: "truncate", targets: { options: ["output"] } }],
      runs: [{ path: ".a" }],
    },
    ls: { read_only: [{}] },
  };
  const user = {
    git: { ask: [], arity: { "": { takers: ["-c"] } }, effects: [{ kind: "write", mode: "append", targets: { options: ["o"] } }], runs: [{ path: ".b" }] },
    ls: null,
    make: { read_only: [{ positionals: ["test"] }] },
  };
  const rules = rulesFrom(bundled, user);
  assert.deepEqual(rules.get("git"), {
    entry: {
      read_only: [{ positionals: ["log"] }],
      ask: [],
      arity: { "": { takers: ["-c"] }, config: { booleans: ["--global"] } },
      effects: [{ kind: "write", mode: "append", targets: { options: ["o"] } }],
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
    [{ foo: { arity: { "*": { takers_if: { i: [""] } } } } }, /\/foo\/arity\/\*\/takers_if/],
    [{ foo: { read_only: [{ bundle: ["ab"] }] } }, /\/foo\/read_only\/0\/bundle\/0/],
    [{ "*": { arity: { "": { takers: ["-x"] } } } }, /\/\*: .*arity/],
    [{ "*": { effects: [{ kind: "write", mode: "truncate", targets: { options: ["o"] } }] } }, /\/\*: .*effects/],
    [{ foo: { effects: [{ kind: "write", mode: "truncate", targets: {} }] } }, /\/foo\/effects\/0\/targets: /],
    [{ foo: { effects: [{ kind: "write", mode: "truncate", targets: { positionals: "0" } }] } }, /\/foo\/effects\/0\/targets\/positionals/],
    [{ foo: { effects: [{ when: { unless: [{}] }, kind: "write", mode: "truncate", targets: { positionals: "1" } }] } }, /\/foo\/effects\/0\/when\/unless\/0: an empty unless/],
    [{ foo: { runs: [{ path: "/etc/x" }] } }, /\/foo\/runs\/0: .*relative/],
    [{ foo: { runs: [{ path: "a*/x" }] } }, /\/foo\/runs\/0: .*last segment/],
    [{ foo: { runs: [{ path: "x", keys: ["a"] }] } }, /\/foo\/runs\/0: .*format/],
    [{ foo: { read_only: [{ options: [] }] } }, /\/foo\/read_only\/0\/options: /],
  ];
  for (const [user, error] of cases) assert.throws(() => rulesFrom({}, user), error, JSON.stringify(user));
});

test("rulesFrom throws on an option identifier with no name", () => {
  for (const id of ["-", "--", "", "a=b", "a b"]) assert.throws(() => rulesFrom({}, { foo: { ask: [{ options: [id] }] } }), /\/foo\/ask\/0\/options\/0/, id);
});

test("rulesFrom throws on an empty unless gate", () => {
  assert.throws(() => rulesFrom({}, { foo: { ask: [{ options: ["x"], unless: [{}] }] } }), /\/foo\/ask\/0\/unless\/0: an empty unless gate/);
  assert.throws(() => rulesFrom({}, { foo: { read_only: [{ unless: [{ options: ["x"], unless: [{}] }] }] } }), /unless\/0\/unless\/0/);
});
