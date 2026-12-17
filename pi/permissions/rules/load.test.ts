import assert from "node:assert/strict";
import { test } from "node:test";
import { commandsFrom } from "./load.ts";

test("commandsFrom strips leading dashes from option identifiers", () => {
  const commands = commandsFrom({
    foo: {
      calls: [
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
  assert.deepEqual(commands.get("foo"), {
    calls: [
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

test("commandsFrom merges a user entry over the bundled one", () => {
  const bundled = {
    git: {
      calls: [{ positionals: ["log"] }, { positionals: ["push"] }],
      arity: { "": { takers: ["-C"] }, config: { booleans: ["--global"] } },
      effects: [{ when: { positionals: ["push"] }, kind: "net", mode: "send" }],
      runs: [{ path: ".a" }],
    },
    ls: {},
  };
  const user = {
    git: { calls: [], arity: { "": { takers: ["-c"] } }, effects: [{ kind: "write", mode: "append", targets: { options: ["o"] } }], runs: [{ path: ".b" }] },
    ls: null,
    make: { calls: [{ positionals: ["test"] }] },
  };
  const commands = commandsFrom(bundled, user);
  assert.deepEqual(commands.get("git"), {
    calls: [],
    arity: { "": { takers: ["-c"] }, config: { booleans: ["--global"] } },
    effects: [{ kind: "write", mode: "append", targets: { options: ["o"] } }],
    runs: [{ path: ".a" }, { path: ".b" }],
  });
  assert.equal(commands.has("ls"), false);
  assert.deepEqual(commands.get("make"), { calls: [{ positionals: ["test"] }] });
});

test("commandsFrom throws on a defect, naming the source and the place", () => {
  const cases: [object, RegExp][] = [
    [{ foo: { calls: [{ option: ["x"] }] } }, /user command data\/foo\/calls\/0/],
    [{ foo: { arity: { "": { takers: ["--a=b"] } } } }, /\/foo\/arity\/\/takers\/0/],
    [{ foo: { arity: { "*": { takers_if: { i: [""] } } } } }, /\/foo\/arity\/\*\/takers_if/],
    [{ foo: { calls: [{ bundle: ["ab"] }] } }, /\/foo\/calls\/0\/bundle\/0/],
    [{ "*": { arity: { "": { takers: ["-x"] } } } }, /\/\*: the \* entry takes only calls/],
    [{ "*": { effects: [{ kind: "run" }] } }, /\/\*: the \* entry takes only calls/],
    [{ foo: { effects: [{ kind: "write", mode: "truncate", targets: {} }] } }, /\/foo\/effects\/0\/targets: /],
    [{ foo: { effects: [{ kind: "write", mode: "truncate", targets: { positionals: "0" } }] } }, /\/foo\/effects\/0\/targets\/positionals/],
    [{ foo: { effects: [{ when: { unless: [{}] }, kind: "write", mode: "truncate", targets: { positionals: "1" } }] } }, /\/foo\/effects\/0\/when\/unless\/0: an empty unless/],
    [{ foo: { effects: [{ kind: "write" }] } }, /\/foo\/effects\/0: a write needs a write mode/],
    [{ foo: { effects: [{ kind: "write", mode: "get" }] } }, /\/foo\/effects\/0: a write needs a write mode/],
    [{ foo: { effects: [{ kind: "net", mode: "modify" }] } }, /\/foo\/effects\/0: a net effect needs mode get or send/],
    [{ foo: { effects: [{ kind: "run", mode: "get" }] } }, /\/foo\/effects\/0: a run effect takes no mode/],
    [{ foo: { effects: [{ kind: "sys", targets: { positionals: "1" } }] } }, /\/foo\/effects\/0: a sys effect takes no targets/],
    [{ foo: { effects: [{ kind: "read", inPlace: true }] } }, /\/foo\/effects\/0: only a write takes inPlace/],
    [{ foo: { runs: [{ path: "/etc/x" }] } }, /\/foo\/runs\/0: .*relative/],
    [{ foo: { runs: [{ path: "a*/x" }] } }, /\/foo\/runs\/0: .*last segment/],
    [{ foo: { runs: [{ path: "x", keys: ["a"] }] } }, /\/foo\/runs\/0: .*format/],
    [{ foo: { calls: [{ options: [] }] } }, /\/foo\/calls\/0\/options: /],
  ];
  for (const [user, error] of cases) assert.throws(() => commandsFrom({}, user), error, JSON.stringify(user));
});

test("commandsFrom throws on an option identifier with no name", () => {
  for (const id of ["-", "--", "", "a=b", "a b"]) assert.throws(() => commandsFrom({}, { foo: { calls: [{ options: [id] }] } }), /\/foo\/calls\/0\/options\/0/, id);
});

test("commandsFrom throws on an empty unless pattern", () => {
  assert.throws(() => commandsFrom({}, { foo: { calls: [{ options: ["x"], unless: [{}] }] } }), /\/foo\/calls\/0\/unless\/0: an empty unless pattern/);
  assert.throws(() => commandsFrom({}, { foo: { calls: [{ unless: [{ options: ["x"], unless: [{}] }] }] } }), /unless\/0\/unless\/0/);
});

test("commandsFrom throws on the gate keys of the old format, naming calls and effects", () => {
  for (const key of ["read_only", "safe_write", "ask", "deny"]) {
    assert.throws(() => commandsFrom({}, { foo: { [key]: [{}] } }), new RegExp(`user command data/foo/${key}: .*\`calls\`.*\`effects\``), key);
  }
});
