import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Word } from "../shell/words.ts";
import { allowKind, classify, type Tier } from "./classify.ts";
import { rulesFrom } from "./load.ts";

/** A word: `$…` is dynamic, `"…"` is a single word that is not an option, else static. */
function word(text: string): Word {
  if (text.startsWith("$")) return { text, knowledge: "dynamic" };
  if (text.startsWith('"')) return { text, knowledge: "single" };
  return { text, knowledge: "static" };
}

/**
 * The outcome for a leaf: `reject` (a deny in every parse), `deny` (a deny in
 * some parse, which prompts), `ask`, the allow kind the tier admits, or
 * undefined.
 */
function decide(rules: object, name: string, words: string[], tier: Tier = "safe_write"): string | undefined {
  const c = classify({ name, words: words.map(word) }, rulesFrom(rules));
  if (c.deny === "every") return "reject";
  if (c.deny === "some") return "deny";
  if (c.ask) return "ask";
  return allowKind(c, tier);
}

describe("allow holds in every parse", () => {
  const withC = (arity?: object) => ({ foo: { read_only: [{ options: ["c"] }], ...(arity ? { arity } : {}) } });

  test("arity hints cut the parses", () => {
    const cases: [object, string[], string | undefined][] = [
      [withC({ "*": { takers: ["-C"] } }), ["-Cfoo", "-c"], "read_only"],
      [withC(), ["-x", "-c"], undefined],
      [withC({ "*": { booleans: ["-d"], takers: ["-S"] } }), ["-dS", "-c", "x"], undefined],
      [withC({ "*": { booleans: ["-d"], takers: ["-S"] } }), ["-S", "-k", "-c", "f"], "read_only"],
      [withC(), ["-S", "-k", "-c", "f"], undefined],
      [withC({ "": { takers: ["-x"] }, "*": { booleans: ["-x"] } }), ["-x", "-c"], undefined],
      [withC(), ["--file=x", "-c"], "read_only"],
      [withC(), ["--file", "-c"], undefined],
      [withC({ "*": { takers: ["-C"] } }), ["-C foo", "-c"], "read_only"],
      [withC(), ["-d -c", "-c"], undefined],
      [withC({ "*": { takers_if: { "-i": ["", ".*"] } } }), ["-i", "-c"], "read_only"],
      [withC({ "*": { takers_if: { "-i": ["", ".*"] } } }), ["-i", ".bak", "-c"], "read_only"],
      [withC({ "*": { takers_if: { "-i": ["", ".*"] } } }), ["-ic", "-c"], "read_only"],
      [withC({ "*": { takers_if: { "-i": ["-c"] } } }), ["-i", "-c"], undefined],
      [withC(), ["-i", "-c"], undefined],
    ];
    for (const [rules, words, expected] of cases) assert.equal(decide(rules, "foo", words), expected, words.join(" "));
  });

  test("a taker that is the last word leaves no condition", () => {
    const rules = { git: { read_only: [{ positionals: ["log"] }], arity: { "": { takers: ["-C"] } } } };
    assert.equal(decide(rules, "git", ["-C"]), "read_only");
  });

  test("an unknown option may take `--`", () => {
    const rules = { foo: { read_only: [{ positionals: ["log"] }] } };
    assert.equal(decide(rules, "foo", ["-x", "--", "-p", "log"]), undefined);
    assert.equal(decide(rules, "foo", ["-x", "--", "log"]), "read_only");
  });

  test("no positional matches at or after a word that is not static", () => {
    const rules = { aws: { read_only: [{ positionals: ["*", "describe-*"] }], arity: { "*": { takers: ["--region"] } } } };
    assert.equal(decide(rules, "aws", ["--region", "$x", "ec2", "describe-x"]), undefined);
    assert.equal(decide(rules, "aws", ["$x", "describe-a"]), undefined);
    assert.equal(decide(rules, "aws", ["ec2", '"d-$x"']), undefined);
  });

  test("a positional scope applies only after that positional", () => {
    const rules = { git: { read_only: [{ positionals: ["config"], options: ["get"] }], arity: { config: { takers: ["--file"] } } } };
    assert.equal(decide(rules, "git", ["config", "--file", "x", "--get"]), "read_only");
    assert.equal(decide(rules, "git", ["--file", "x", "config", "--get"]), undefined);
  });

  test("an allow identifier matches exactly", () => {
    const rules = { "*": { read_only: [{ leading_options: ["help"] }] } };
    assert.equal(decide(rules, "cp", ["--help"]), "read_only");
    assert.equal(decide(rules, "cp", ["-S", "--help", "a", "b"]), undefined);
    for (const flag of ["--he", "-help", "-he", "-h"]) assert.equal(decide(rules, "foo", [flag]), undefined, flag);
  });

  test("an option after a single word is still read", () => {
    const rules = { curl: { read_only: [{ options: ["s"] }] } };
    assert.equal(decide(rules, "curl", ['"https://h/$p"', "-s"]), "read_only");
    assert.equal(decide(rules, "curl", ["$u", "-s"]), undefined);
  });

  test("positionals match in order from the first, with later ones free", () => {
    const cases: [object, string, string[], string | undefined][] = [
      [{ git: { read_only: [{ positionals: ["push"] }] } }, "git", ["push", "--foo", "bar"], "read_only"],
      [{ git: { read_only: [{ positionals: ["push"] }] } }, "git", ["pop"], undefined],
      [{ pdftotext: { read_only: [{ positionals: ["*.pdf", "-"] }] } }, "pdftotext", ["foo.pdf", "-"], "read_only"],
      [{ git: { read_only: [{ positionals: ["diff"] }] } }, "git", ["-C", "diff", "push"], undefined],
      [
        { git: { read_only: [{ positionals: ["config"], options: ["get"] }], arity: { "": { takers: ["-C"] } } } },
        "git",
        ["-C", "path", "config", "--get", "foo"],
        "read_only",
      ],
      [{ xargs: { read_only: [{ positionals: ["ls"] }], arity: { "": { booleans: ["-0"] } } } }, "xargs", ["-0", "ls"], "read_only"],
    ];
    for (const [rules, name, words, expected] of cases) assert.equal(decide(rules, name, words), expected, `${name} ${words.join(" ")}`);
  });

  test("a gate list matches nothing when empty, and an empty gate matches anything", () => {
    assert.equal(decide({ grep: { read_only: [] } }, "grep", ["x"]), undefined);
    assert.equal(decide({ grep: { read_only: [{}] } }, "grep", ["x", "f"]), "read_only");
  });
});

describe("ask and deny hold in some parse", () => {
  const git = {
    git: {
      read_only: [{ positionals: ["log"] }, { positionals: ["diff"] }],
      ask: [{ positionals: ["push"] }, { positionals: ["commit"] }, { leading_options: ["c", "config-env"] }],
      arity: { "": { takers: ["-C"] } },
    },
  };

  test("a parse where an option takes no value exposes a subcommand", () => {
    const cases: [string[], string | undefined][] = [
      [["-C", "/repo", "log"], "read_only"],
      [["-C", "push", "log"], "ask"],
      [["-p", "push"], "ask"],
      [["--no-pager", "push"], "ask"],
      [["--new-global", "val", "push"], "ask"],
      [["--foo", "ci", "log"], undefined],
      [["-c", "x", "log"], "ask"],
      [["log", "-c"], "read_only"],
      [["--attr-source", "--", "-p", "push"], "ask"],
    ];
    for (const [words, expected] of cases) assert.equal(decide(git, "git", words), expected, words.join(" "));
  });

  test("a multi-word positional gate matches through options that may take values", () => {
    assert.equal(decide({ gh: { ask: [{ positionals: ["issue", "create"] }] } }, "gh", ["-R", "x", "issue", "create"]), "ask");
    assert.equal(decide({ git: { ask: [{ positionals: ["remote", "add"] }] } }, "git", ["-c", "--", "-p", "remote", "add"]), "ask");
    assert.equal(decide({ git: { ask: [{ leading_options: ["p"] }] } }, "git", ["-c", "--", "-p", "push"]), "ask");
  });

  test("a dynamic word matches what it could expand to", () => {
    const find = { find: { read_only: [{}], deny: [{ options: ["exec"] }] } };
    assert.equal(decide(find, "find", [".", "$f"]), "deny");
    assert.equal(decide(find, "find", [".", '"a$f"']), "read_only");
    assert.equal(decide(git, "git", ["$sub"]), "ask");
    assert.equal(decide(git, "git", ["log", "$ref"]), "read_only");
    assert.equal(decide(git, "git", ["-C", "$x", "log"]), "ask");
    assert.equal(decide({ ls: { read_only: [{ positionals: ["src"] }] } }, "ls", ["$dir"]), undefined);
  });

  test("an option after `--` that may be a value counts", () => {
    const tar = { tar: { read_only: [{ options: ["t"] }], ask: [{ options: ["use-compress-program"] }] } };
    assert.equal(decide(tar, "tar", ["-tf", "--", "--use-compress-program=./p.sh"]), "ask");
    assert.equal(decide(tar, "tar", ["-tf", "--", "--", "--use-compress-program=./p.sh"]), "read_only");
    assert.equal(decide(tar, "tar", ["$o", "--", "--use-compress-program=./p.sh"]), "ask");
  });

  test("a letter of a cluster asks", () => {
    const pacman = { pacman: { read_only: [{ options: ["Q", "Si", "Ss"] }], ask: [{ options: ["R", "U", "D"] }] } };
    assert.equal(decide(pacman, "pacman", ["-QR", "foo"]), "ask");
    assert.equal(decide(pacman, "pacman", ["-Q", "kitty"]), "read_only");
  });
});

describe("a deny rejects only when it holds in every parse", () => {
  test("with the option a flag in every parse", () => {
    const cases: [object, string, string[], string | undefined][] = [
      [{ sed: { read_only: [{}], deny: [{ options: ["i"] }] } }, "sed", ["-i", "s/a/b/", "f"], "reject"],
      [{ curl: { read_only: [{}], deny: [{ options: ["K", "config"] }] } }, "curl", ["-K", "config.txt"], "reject"],
      [{ sort: { deny: [{ options: ["o", "output"] }] } }, "sort", ["-oFILE"], "reject"],
      [{ sort: { deny: [{ options: ["o", "output"] }] } }, "sort", ["-uo", "out"], "deny"],
      [{ sort: { deny: [{ options: ["o"] }], arity: { "*": { booleans: ["-u"], takers: ["-o"] } } } }, "sort", ["-uo", "out"], "reject"],
      [{ sort: { deny: [{ options: ["o", "output"] }] } }, "sort", ["--out=x"], "deny"],
      [{ find: { deny: [{ options: ["exec"] }] } }, "find", [".", "-exec", "rm", "{}"], "deny"],
      [{ find: { deny: [{ options: ["exec"] }], arity: { "*": { booleans: ["-exec"] } } } }, "find", [".", "-exec", "rm", "{}"], "reject"],
      [{ find: { deny: [{ options: ["exec"] }] } }, "find", [".", "-name", "x"], undefined],
      [{ date: { read_only: [{}], deny: [{ options: ["s", "set"] }] } }, "date", ["-d", "-5 minutes", "+%s"], "read_only"],
      [{ date: { read_only: [{}], deny: [{ options: ["s", "set"] }] } }, "date", ["-s", "12:00"], "reject"],
    ];
    for (const [rules, name, words, expected] of cases) assert.equal(decide(rules, name, words), expected, `${name} ${words.join(" ")}`);
  });

  test("a value of an option of unknown arity only asks", () => {
    const awk = { awk: { read_only: [{}], deny: [{ positionals: ["*system*"] }] } };
    assert.equal(decide(awk, "awk", ['{system("x")}', "f"]), "reject");
    assert.equal(decide(awk, "awk", ["-F,", "{print $1}", "systems.csv"]), "deny");
    assert.equal(decide(awk, "awk", ["-v", "kind=system", "{print kind}", "log.txt"]), "deny");
  });

  test("a dynamic word or `--` after an option only asks", () => {
    const rm = { rm: { deny: [{ options: ["f", "force"] }], arity: { "*": { booleans: ["-r", "-f"] } } } };
    assert.equal(decide(rm, "rm", ["-rf", "x"]), "reject");
    assert.equal(decide(rm, "rm", ["$flags", "x"]), "deny");
    assert.equal(decide({ rm: { deny: [{ options: ["f"] }] } }, "rm", ["-r", "--", "-f"]), "deny");
    for (const words of [["--", "-f"], ["x", "--", "-f"], ["-a", "--", "--", "-f"]]) {
      assert.equal(decide({ rm: { deny: [{ options: ["f"] }] } }, "rm", words), undefined, words.join(" "));
    }
  });

  test("a deny wins over ask and allow", () => {
    const rules = { foo: { read_only: [{}], deny: [{ options: ["force"] }], ask: [{ positionals: ["run"] }] } };
    const c = classify({ name: "foo", words: ["run", "--force"].map(word) }, rulesFrom(rules));
    assert.deepEqual([c.deny, c.ask, c.readOnly], ["every", "every", true]);
  });
});

describe("gate fields", () => {
  test("unless and option_values read the other way", () => {
    const rules = {
      foo: {
        read_only: [{}],
        ask: [{ options: ["m"], unless: [{ option_values: { options: ["m"], values: ["GET"] }, unless: [{ options: ["f"] }] }] }],
        arity: { "*": { takers: ["-m", "-f"] } },
      },
    };
    const cases: [string[], string | undefined][] = [
      [["-m", "GET", "x"], "read_only"],
      [["-mGET", "x"], "read_only"],
      [["-m", "GET", "-f", "y"], "ask"],
      [["-m", "POST"], "ask"],
      [["-m=GET"], "ask"],
      [["-m", "GET", "-m", "POST"], "ask"],
      [["-m", "GET", "$x"], "ask"],
      [["-q", "-m", "GET"], "ask"],
    ];
    for (const [words, expected] of cases) assert.equal(decide(rules, "foo", words, "read_only"), expected, words.join(" "));
  });

  test("any_positionals matches a positional at any place", () => {
    const ask = { identify: { read_only: [{}], ask: [{ any_positionals: ["msl:*"] }] } };
    const cases: [string[], string | undefined][] = [
      [["-verbose", "a.png", "msl:s"], "ask"],
      [["a.png"], "read_only"],
      [["$x"], "ask"],
      [["--", "msl:x"], "ask"],
      [["-x", "msl:s"], "ask"],
    ];
    for (const [words, expected] of cases) assert.equal(decide(ask, "identify", words), expected, words.join(" "));
    const allow = { tool: { read_only: [{ any_positionals: ["*.png"] }] } };
    assert.equal(decide(allow, "tool", ["a.png"]), "read_only");
    assert.equal(decide(allow, "tool", ["-x", "a.png"]), undefined);
    assert.equal(decide({ tool: { ...allow.tool, arity: { "*": { booleans: ["-x"] } } } }, "tool", ["-x", "a.png"]), "read_only");
    assert.equal(decide(allow, "tool", ["$x", "a.png"]), undefined);
    const unless = { tool: { read_only: [{ unless: [{ any_positionals: ["bad*"] }] }] } };
    assert.equal(decide(unless, "tool", ["ok"]), "read_only");
    assert.equal(decide(unless, "tool", ["ok", "bad1"]), undefined);
    assert.equal(decide({ tool: { deny: [{ any_positionals: ["bad*"] }] } }, "tool", ["$x"]), "deny");
  });

  test("bundle reads the letters of a first word with no dash", () => {
    const tar = {
      tar: {
        read_only: [{ options: ["t"] }, { bundle: ["t"] }],
        ask: [{ options: ["c", "x", "I", "use-compress-program"] }, { bundle: ["c", "x", "I"] }],
      },
    };
    const cases: [string[], string | undefined][] = [
      [["tf", "x.tar"], "read_only"],
      [["tzf", "x.tar"], "read_only"],
      [["-tf", "x.tar"], "read_only"],
      [["-tf", "x.tar", "cx"], "read_only"],
      [["tfI", "x.tar", "prog"], "ask"],
      [["fI", "x.tar", "prog", "-t"], "ask"],
      [["xf", "a.tar"], "ask"],
      [["$b", "x.tar"], "ask"],
      [['"t$b"', "x.tar"], "ask"],
    ];
    for (const [words, expected] of cases) assert.equal(decide(tar, "tar", words), expected, words.join(" "));
  });

  test("options_after matches an option after a given positional", () => {
    const mlr = { mlr: { read_only: [{}], ask: [{ options_after: { positionals: ["put", "filter"], options: ["f"] } }] } };
    const cases: [string[], string | undefined][] = [
      [["-t", "put", "-f", "s.mlr", "x.tsv"], "ask"],
      [["-t", "cat", "then", "filter", "-f", "s.mlr", "x.tsv"], "ask"],
      [["-t", "sort", "-f", "a", "x.tsv"], "read_only"],
      [["-t", "sort", "-f", "a", "then", "put", "$x=1", "x.tsv"], "ask"],
      [["-t", "sort", "-f", "a", "then", "put", "'$x=1'", "x.tsv"], "read_only"],
      [["$v", "-f", "s"], "ask"],
    ];
    for (const [words, expected] of cases) assert.equal(decide(mlr, "mlr", words), expected, words.join(" "));
    const allow = { foo: { read_only: [{ options_after: { positionals: ["log"], options: ["q"] } }] } };
    assert.equal(decide(allow, "foo", ["log", "-q"]), "read_only");
    assert.equal(decide(allow, "foo", ["-q", "log"]), undefined);
    assert.equal(decide(allow, "foo", ["-x", "log", "-q"]), undefined);
  });
});

describe("entries", () => {
  test("the * entry applies to every command, and its allow gates not to a path", () => {
    const rules = { "*": { read_only: [{ options: ["help"] }], deny: [{ options: ["nuke"] }] }, ls: null };
    assert.equal(decide(rules, "ls", ["--help"]), "read_only");
    assert.equal(decide(rules, "./s.sh", ["--help"]), undefined);
    assert.equal(decide(rules, "./s.sh", ["--nuke"]), "reject");
    assert.equal(decide({}, "tee", ["out"]), undefined);
  });

  test("a read_only match of any entry makes the leaf read_only", () => {
    const rules = { sort: { safe_write: [{}] }, "*": { read_only: [{ leading_options: ["help"] }] } };
    assert.equal(decide(rules, "sort", ["--help"], "read_only"), "read_only");
    assert.equal(decide(rules, "sort", ["x"], "read_only"), undefined);
    assert.equal(decide(rules, "sort", ["x"]), "safe_write");
  });

  test("allowKind gives the kind the tier admits, read_only first", () => {
    const base = { userGated: false, readOnly: false, safeWrite: false, userAllow: false, effects: [], runs: [] };
    const cases: [Partial<typeof base> & { deny?: "every" | "some"; ask?: "every" | "some" }, Tier, string | undefined][] = [
      [{ readOnly: true, safeWrite: true, ask: "some" }, "safe_write", undefined],
      [{ readOnly: true, deny: "some" }, "safe_write", undefined],
      [{ readOnly: true }, "read_only", "read_only"],
      [{ readOnly: true }, "safe_write", "read_only"],
      [{ safeWrite: true }, "read_only", undefined],
      [{ readOnly: true, safeWrite: true }, "safe_write", "read_only"],
      [{ safeWrite: true }, "safe_write", "safe_write"],
      [{ readOnly: true }, undefined, undefined],
    ];
    for (const [c, tier, expected] of cases) assert.equal(allowKind({ ...base, ...c }, tier), expected, JSON.stringify([c, tier]));
  });

  test("userAllow says that a user gate allowed the leaf", () => {
    const bundled = { cat: { read_only: [{}] }, make: { ask: [{}] } };
    const user = { make: { read_only: [{ positionals: ["test"] }], ask: [] } };
    const rules = rulesFrom(bundled, user);
    const of = (name: string, words: string[]) => classify({ name, words: words.map(word) }, rules);
    assert.deepEqual([of("cat", ["x"]).userAllow, of("make", ["test"]).userAllow, of("make", ["test"]).ask], [false, true, undefined]);
  });
});

describe("effects", () => {
  const write = (targets: object, more: object = {}) => ({ kind: "write", mode: "truncate", targets, ...more });
  const rules = {
    foo: {
      effects: [
        write({ options: ["o", "output"] }, { not_files: ["/dev/null", "-"], opaque: ["*#*"] }),
        write({ options: ["w"] }, { not_files: ["*"], opaque: ["@*"] }),
      ],
    },
    qux: { effects: [write({ options: ["o"] }), write({ options: ["D"] })], arity: { "*": { takers: ["-D", "-K"] } } },
    ed: {
      effects: [
        { ...write({ positionals: "2.." }), mode: "modify", when: { options: ["i"], unless: [{ options: ["e"] }] } },
        { ...write({ positionals: "1.." }), mode: "modify", when: { options: ["i"], option_values: { options: ["e"], values: ["*"] } } },
      ],
      arity: { "*": { takers: ["-e"], booleans: ["-i", "-n"] } },
    },
    cp: { effects: [write({ positionals: "-1" })], arity: { "*": { booleans: ["-r"] } } },
    ar: { effects: [write({ positionals: "..-2" }, { when: { positionals: ["x"] } })] },
    sel: { effects: [write({ positionals: "--" })], arity: { "*": { booleans: ["-a"] } } },
  };
  const effects = (name: string, words: string[]) => classify({ name, words: words.map(word) }, rulesFrom(rules)).effects;
  const values = (name: string, words: string[]) => effects(name, words).map((e) => e.target?.value);

  test("gives each value a listed option may get, with its word", () => {
    const cases: [string[], { value: string; word: number }[]][] = [
      [["-o", "F"], [{ value: "F", word: 1 }]],
      [["-oF"], [{ value: "F", word: 0 }]],
      [["-o=F"], [{ value: "=F", word: 0 }, { value: "F", word: 0 }]],
      [["-sSo", "F"], [{ value: "F", word: 1 }]],
      [["--output=F"], [{ value: "F", word: 0 }]],
      [["--output", "F"], [{ value: "F", word: 1 }]],
      [["--out", "F"], [{ value: "F", word: 1 }]],
      [["-output=F", "x"], [{ value: "F", word: 0 }, { value: "utput=F", word: 0 }]],
      [["-o", "A", "x", "-o", "B"], [{ value: "A", word: 1 }, { value: "B", word: 4 }]],
      [["-k", "-o", "F"], [{ value: "F", word: 2 }]],
      [["x", "-o"], []],
      [["--", "-o", "F"], []],
      [["-o", "/dev/null", "-w", "%{http_code}"], []],
    ];
    for (const [words, expected] of cases) {
      assert.deepEqual(
        effects("foo", words),
        expected.map((target) => ({ mode: "truncate", target })),
        words.join(" "),
      );
    }
    assert.deepEqual(values("qux", ["-Do", "F"]), ["o"]);
    assert.deepEqual(values("qux", ["-Ko", "F"]), []);
  });

  test("gives an effect with no target when a written path cannot be named", () => {
    const unknown = [{ mode: "truncate" }];
    assert.deepEqual(effects("foo", ["-o", "f_#1"]), unknown);
    assert.deepEqual(effects("foo", ["-w", "@fmt"]), unknown);
    assert.deepEqual(effects("foo", ["-o", "F", "$x"]), unknown.concat(unknown));
    assert.deepEqual(effects("foo", ["-o", '"a$x"']), unknown);
    assert.deepEqual(effects("cat", ["-o", "$x"]), []);
  });

  test("selects positionals after the literal positionals of when, and only where when holds", () => {
    const cases: [string, string[], (string | undefined)[]][] = [
      ["ed", ["-i", "s/a/b/", "f", "g"], ["f", "g"]],
      ["ed", ["-n", "-i", "-e", "s/a/b/", "f"], ["f"]],
      ["ed", ["s/a/b/", "f"], []],
      ["ed", ["-i", "-x", "s/a/b/", "f"], [undefined]],
      ["cp", ["-r", "a", "b", "dir"], ["dir"]],
      ["cp", [], []],
      ["ar", ["x", "a", "b", "c"], ["a", "b"]],
      ["ar", ["y", "a", "b", "c"], []],
      ["sel", ["-a", "a", "--", "b", "c"], ["b", "c"]],
      ["sel", ["a", "b"], []],
    ];
    for (const [name, words, expected] of cases) assert.deepEqual(values(name, words), expected, `${name} ${words.join(" ")}`);
    assert.deepEqual(effects("ed", ["-i", "s/a/b/", "f"]), [{ mode: "modify", target: { value: "f", word: 2 } }]);
  });
});

describe("matching is exact at any word count", () => {
  const pairs = (n: number, value: (i: number) => string) => Array.from({ length: n }, (_, i) => ["-x", value(i)]).flat();

  test("a multi-word deny matches only a parse that shows it, past many options", () => {
    const rules = { tool: { deny: [{ positionals: ["danger", "now"] }], read_only: [{ positionals: ["safe", "*"] }] } };
    assert.equal(decide(rules, "tool", [...pairs(30, (i) => `v${i}`), "safe", "file"]), undefined);
    assert.equal(decide(rules, "tool", [...pairs(30, (i) => `v${i}`), "danger", "now"]), "deny");
    const wide = { tool: { deny: [{ positionals: ["*", "*", "*", "*", "*", "*", "b"] }] } };
    assert.equal(decide(wide, "tool", [...pairs(200, () => "a"), "x"]), undefined);
  });

  test("a long command neither overflows nor loses a gate", () => {
    const rules = { tool: { read_only: [{ positionals: ["safe"] }], arity: { "*": { booleans: ["-a"] } } } };
    const flags = Array(20_000).fill("-a");
    assert.equal(decide(rules, "tool", [...flags, "safe", "file"]), "read_only");
    assert.equal(decide({ tool: { read_only: [{ positionals: ["safe"] }] } }, "tool", [...flags, "safe"]), undefined);
  });
});

test("globs and option scans stay linear on long words", () => {
  const start = Date.now();
  const rules = { mlr: { ask: [{ any_positionals: ["*tee*>*"] }, { options_after: { positionals: ["put"], options: ["f"] } }] } };
  assert.equal(decide(rules, "mlr", ["put", "tee".repeat(100_000)]), undefined);
  assert.equal(decide(rules, "mlr", Array(8_000).fill(["-f", "a"]).flat()), undefined);
  assert.equal(decide({ tar: { ask: [{ options: ["c"] }] } }, "tar", [`-${"字".repeat(40_000)}`]), undefined);
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
});

test("a user allow of the * entry is not a user allow of the command", () => {
  const rules = rulesFrom({ sort: { read_only: [{}] } }, { "*": { read_only: [{ leading_options: ["help"] }] } });
  assert.equal(classify({ name: "sort", words: [word("--help")] }, rules).userAllow, false);
});
