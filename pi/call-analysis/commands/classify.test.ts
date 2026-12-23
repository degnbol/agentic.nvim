import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Word } from "../shell/words.ts";
import { classify, patternHolds } from "./classify.ts";
import { commandsFrom } from "./load.ts";

/** A word: `$…` is dynamic, `"…"` is a single word that is not an option, else static. */
function word(text: string): Word {
  if (text.startsWith("$")) return { text, knowledge: "dynamic" };
  if (text.startsWith('"')) return { text, knowledge: "single" };
  return { text, knowledge: "static" };
}

/**
 * The outcome for a leaf: `every` (a sys effect that is certain: its `when`
 * holds in every parse), `some` (a sys effect that is possible), `effect`
 * (another effect applies), `known` (a `calls` pattern holds in every
 * parse), or undefined.
 */
function decide(commands: object, name: string, words: string[]): string | undefined {
  const c = classify({ name, words: words.map(word) }, commandsFrom(commands));
  if (c.effects.some((e) => e.kind === "sys" && !e.possible)) return "every";
  if (c.effects.some((e) => e.kind === "sys")) return "some";
  if (c.effects.length > 0) return "effect";
  return c.known ? "known" : undefined;
}

describe("calls hold in every parse", () => {
  const withC = (arity?: object) => ({ foo: { calls: [{ options: ["c"] }], ...(arity ? { arity } : {}) } });

  test("arity hints cut the parses", () => {
    const cases: [object, string[], string | undefined][] = [
      [withC({ "*": { takers: ["-C"] } }), ["-Cfoo", "-c"], "known"],
      [withC(), ["-x", "-c"], undefined],
      [withC({ "*": { booleans: ["-d"], takers: ["-S"] } }), ["-dS", "-c", "x"], undefined],
      [withC({ "*": { booleans: ["-d"], takers: ["-S"] } }), ["-S", "-k", "-c", "f"], "known"],
      [withC(), ["-S", "-k", "-c", "f"], undefined],
      [withC({ "": { takers: ["-x"] }, "*": { booleans: ["-x"] } }), ["-x", "-c"], undefined],
      [withC(), ["--file=x", "-c"], "known"],
      [withC(), ["--file", "-c"], undefined],
      [withC({ "*": { takers: ["-C"] } }), ["-C foo", "-c"], "known"],
      [withC(), ["-d -c", "-c"], undefined],
      [withC({ "*": { takers_if: { "-i": ["", ".*"] } } }), ["-i", "-c"], "known"],
      [withC({ "*": { takers_if: { "-i": ["", ".*"] } } }), ["-i", ".bak", "-c"], "known"],
      [withC({ "*": { takers_if: { "-i": ["", ".*"] } } }), ["-ic", "-c"], "known"],
      [withC({ "*": { takers_if: { "-i": ["-c"] } } }), ["-i", "-c"], undefined],
      [withC(), ["-i", "-c"], undefined],
    ];
    for (const [rules, words, expected] of cases) assert.equal(decide(rules, "foo", words), expected, words.join(" "));
  });

  test("a taker that is the last word leaves no condition", () => {
    const rules = { git: { calls: [{ positionals: ["log"] }], arity: { "": { takers: ["-C"] } } } };
    assert.equal(decide(rules, "git", ["-C"]), "known");
  });

  test("an unknown option may take `--`", () => {
    const rules = { foo: { calls: [{ positionals: ["log"] }] } };
    assert.equal(decide(rules, "foo", ["-x", "--", "-p", "log"]), undefined);
    assert.equal(decide(rules, "foo", ["-x", "--", "log"]), "known");
  });

  test("no positional matches at or after a word that is not static", () => {
    const rules = { aws: { calls: [{ positionals: ["*", "describe-*"] }], arity: { "*": { takers: ["--region"] } } } };
    assert.equal(decide(rules, "aws", ["--region", "$x", "ec2", "describe-x"]), undefined);
    assert.equal(decide(rules, "aws", ["$x", "describe-a"]), undefined);
    assert.equal(decide(rules, "aws", ["ec2", '"d-$x"']), undefined);
  });

  test("a positional scope applies only after that positional", () => {
    const rules = { git: { calls: [{ positionals: ["config"], options: ["get"] }], arity: { config: { takers: ["--file"] } } } };
    assert.equal(decide(rules, "git", ["config", "--file", "x", "--get"]), "known");
    assert.equal(decide(rules, "git", ["--file", "x", "config", "--get"]), undefined);
  });

  test("an allow identifier matches exactly", () => {
    const rules = { "*": { calls: [{ leading_options: ["help"] }] } };
    assert.equal(decide(rules, "cp", ["--help"]), "known");
    assert.equal(decide(rules, "cp", ["-S", "--help", "a", "b"]), undefined);
    for (const flag of ["--he", "-help", "-he", "-h"]) assert.equal(decide(rules, "foo", [flag]), undefined, flag);
  });

  test("an option after a single word is still read", () => {
    const rules = { curl: { calls: [{ options: ["s"] }] } };
    assert.equal(decide(rules, "curl", ['"https://h/$p"', "-s"]), "known");
    assert.equal(decide(rules, "curl", ["$u", "-s"]), undefined);
  });

  test("positionals match in order from the first, with later ones free", () => {
    const cases: [object, string, string[], string | undefined][] = [
      [{ git: { calls: [{ positionals: ["push"] }] } }, "git", ["push", "--foo", "bar"], "known"],
      [{ git: { calls: [{ positionals: ["push"] }] } }, "git", ["pop"], undefined],
      [{ pdftotext: { calls: [{ positionals: ["*.pdf", "-"] }] } }, "pdftotext", ["foo.pdf", "-"], "known"],
      [{ git: { calls: [{ positionals: ["diff"] }] } }, "git", ["-C", "diff", "push"], undefined],
      [
        { git: { calls: [{ positionals: ["config"], options: ["get"] }], arity: { "": { takers: ["-C"] } } } },
        "git",
        ["-C", "path", "config", "--get", "foo"],
        "known",
      ],
      [{ xargs: { calls: [{ positionals: ["ls"] }], arity: { "": { booleans: ["-0"] } } } }, "xargs", ["-0", "ls"], "known"],
    ];
    for (const [rules, name, words, expected] of cases) assert.equal(decide(rules, name, words), expected, `${name} ${words.join(" ")}`);
  });

  test("a calls list matches nothing when empty, and an empty pattern matches anything", () => {
    assert.equal(decide({ grep: { calls: [] } }, "grep", ["x"]), undefined);
    assert.equal(decide({ grep: { calls: [{}] } }, "grep", ["x", "f"]), "known");
  });
});

describe("when holds in some parse", () => {
  const git = {
    git: {
      calls: [{ positionals: ["log"] }, { positionals: ["diff"] }],
      effects: [{ when: { positionals: ["push"] }, kind: "run" }, { when: { positionals: ["commit"] }, kind: "run" }, { when: { leading_options: ["c", "config-env"] }, kind: "run" }],
      arity: { "": { takers: ["-C"] } },
    },
  };

  test("a parse where an option takes no value exposes a subcommand", () => {
    const cases: [string[], string | undefined][] = [
      [["-C", "/repo", "log"], "known"],
      [["-C", "push", "log"], "effect"],
      [["-p", "push"], "effect"],
      [["--no-pager", "push"], "effect"],
      [["--new-global", "val", "push"], "effect"],
      [["--foo", "ci", "log"], undefined],
      [["-c", "x", "log"], "effect"],
      [["log", "-c"], "known"],
      [["--attr-source", "--", "-p", "push"], "effect"],
    ];
    for (const [words, expected] of cases) assert.equal(decide(git, "git", words), expected, words.join(" "));
  });

  test("a multi-word positional pattern matches through options that may take values", () => {
    assert.equal(decide({ gh: { effects: [{ when: { positionals: ["issue", "create"] }, kind: "run" }] } }, "gh", ["-R", "x", "issue", "create"]), "effect");
    assert.equal(decide({ git: { effects: [{ when: { positionals: ["remote", "add"] }, kind: "run" }] } }, "git", ["-c", "--", "-p", "remote", "add"]), "effect");
    assert.equal(decide({ git: { effects: [{ when: { leading_options: ["p"] }, kind: "run" }] } }, "git", ["-c", "--", "-p", "push"]), "effect");
  });

  test("a dynamic word matches what it could expand to", () => {
    const find = { find: { calls: [{}], effects: [{ when: { options: ["exec"] }, kind: "sys" }] } };
    assert.equal(decide(find, "find", [".", "$f"]), "some");
    assert.equal(decide(find, "find", [".", '"a$f"']), "known");
    assert.equal(decide(git, "git", ["$sub"]), "effect");
    assert.equal(decide(git, "git", ["log", "$ref"]), "known");
    assert.equal(decide(git, "git", ["-C", "$x", "log"]), "effect");
    assert.equal(decide({ ls: { calls: [{ positionals: ["src"] }] } }, "ls", ["$dir"]), undefined);
  });

  test("an option after `--` that may be a value counts", () => {
    const tar = { tar: { calls: [{ options: ["t"] }], effects: [{ when: { options: ["use-compress-program"] }, kind: "run" }] } };
    assert.equal(decide(tar, "tar", ["-tf", "--", "--use-compress-program=./p.sh"]), "effect");
    assert.equal(decide(tar, "tar", ["-tf", "--", "--", "--use-compress-program=./p.sh"]), "known");
    assert.equal(decide(tar, "tar", ["$o", "--", "--use-compress-program=./p.sh"]), "effect");
  });

  test("a letter of a cluster asks", () => {
    const pacman = { pacman: { calls: [{ options: ["Q", "Si", "Ss"] }], effects: [{ when: { options: ["R", "U", "D"] }, kind: "run" }] } };
    assert.equal(decide(pacman, "pacman", ["-QR", "foo"]), "effect");
    assert.equal(decide(pacman, "pacman", ["-Q", "kitty"]), "known");
  });
});

describe("an effect is certain only when when holds in every parse", () => {
  test("with the option a flag in every parse", () => {
    const cases: [object, string, string[], string | undefined][] = [
      [{ sed: { calls: [{}], effects: [{ when: { options: ["i"] }, kind: "sys" }] } }, "sed", ["-i", "s/a/b/", "f"], "every"],
      [{ curl: { calls: [{}], effects: [{ when: { options: ["K", "config"] }, kind: "sys" }] } }, "curl", ["-K", "config.txt"], "every"],
      [{ sort: { effects: [{ when: { options: ["o", "output"] }, kind: "sys" }] } }, "sort", ["-oFILE"], "every"],
      [{ sort: { effects: [{ when: { options: ["o", "output"] }, kind: "sys" }] } }, "sort", ["-uo", "out"], "some"],
      [{ sort: { effects: [{ when: { options: ["o"] }, kind: "sys" }], arity: { "*": { booleans: ["-u"], takers: ["-o"] } } } }, "sort", ["-uo", "out"], "every"],
      [{ sort: { effects: [{ when: { options: ["o", "output"] }, kind: "sys" }] } }, "sort", ["--out=x"], "some"],
      [{ find: { effects: [{ when: { options: ["exec"] }, kind: "sys" }] } }, "find", [".", "-exec", "rm", "{}"], "some"],
      [{ find: { effects: [{ when: { options: ["exec"] }, kind: "sys" }], arity: { "*": { booleans: ["-exec"] } } } }, "find", [".", "-exec", "rm", "{}"], "every"],
      [{ find: { effects: [{ when: { options: ["exec"] }, kind: "sys" }] } }, "find", [".", "-name", "x"], "known"],
      [{ date: { calls: [{}], effects: [{ when: { options: ["s", "set"] }, kind: "sys" }] } }, "date", ["-d", "-5 minutes", "+%s"], "known"],
      [{ date: { calls: [{}], effects: [{ when: { options: ["s", "set"] }, kind: "sys" }] } }, "date", ["-s", "12:00"], "every"],
    ];
    for (const [rules, name, words, expected] of cases) assert.equal(decide(rules, name, words), expected, `${name} ${words.join(" ")}`);
  });

  test("a value of an option of unknown arity only asks", () => {
    const awk = { awk: { calls: [{}], effects: [{ when: { positionals: ["*system*"] }, kind: "sys" }] } };
    assert.equal(decide(awk, "awk", ['{system("x")}', "f"]), "every");
    assert.equal(decide(awk, "awk", ["-F,", "{print $1}", "systems.csv"]), "some");
    assert.equal(decide(awk, "awk", ["-v", "kind=system", "{print kind}", "log.txt"]), "some");
  });

  test("a dynamic word or `--` after an option only asks", () => {
    const rm = { rm: { effects: [{ when: { options: ["f", "force"] }, kind: "sys" }], arity: { "*": { booleans: ["-r", "-f"] } } } };
    assert.equal(decide(rm, "rm", ["-rf", "x"]), "every");
    assert.equal(decide(rm, "rm", ["$flags", "x"]), "some");
    assert.equal(decide({ rm: { effects: [{ when: { options: ["f"] }, kind: "sys" }] } }, "rm", ["-r", "--", "-f"]), "some");
    for (const words of [["--", "-f"], ["x", "--", "-f"], ["-a", "--", "--", "-f"]]) {
      assert.equal(decide({ rm: { effects: [{ when: { options: ["f"] }, kind: "sys" }] } }, "rm", words), "known", words.join(" "));
    }
  });

  test("patternHolds reads a pattern with the entry's arity, in every or some parse", () => {
    const commands = commandsFrom({ rm: { arity: { "*": { booleans: ["-r", "-f"] } } }, find: {} });
    const holds = (name: string, words: string[], options: string[]) => patternHolds({ name, words: words.map(word) }, { options }, commands);
    assert.equal(holds("rm", ["-rf", "x"], ["f", "force"]), "every");
    assert.equal(holds("rm", ["$o", "x"], ["f", "force"]), "some");
    assert.equal(holds("rm", ["-r", "x"], ["f", "force"]), undefined);
    assert.equal(holds("find", [".", "-delete"], ["delete"]), "some");
    assert.equal(holds("find", [".", "-name", "x"], ["delete"]), undefined);
  });
});

describe("pattern fields", () => {
  test("unless and option_values read the other way", () => {
    const rules = {
      foo: {
        calls: [{}],
        effects: [{ when: { options: ["m"], unless: [{ option_values: { options: ["m"], values: ["GET"] }, unless: [{ options: ["f"] }] }] }, kind: "run" }],
        arity: { "*": { takers: ["-m", "-f"] } },
      },
    };
    const cases: [string[], string | undefined][] = [
      [["-m", "GET", "x"], "known"],
      [["-mGET", "x"], "known"],
      [["-m", "GET", "-f", "y"], "effect"],
      [["-m", "POST"], "effect"],
      [["-m=GET"], "effect"],
      [["-m", "GET", "-m", "POST"], "effect"],
      [["-m", "GET", "$x"], "effect"],
      [["-q", "-m", "GET"], "effect"],
    ];
    for (const [words, expected] of cases) assert.equal(decide(rules, "foo", words), expected, words.join(" "));
  });

  test("any_positionals matches a positional at any place", () => {
    const ask = { identify: { calls: [{}], effects: [{ when: { any_positionals: ["msl:*"] }, kind: "run" }] } };
    const cases: [string[], string | undefined][] = [
      [["-verbose", "a.png", "msl:s"], "effect"],
      [["a.png"], "known"],
      [["$x"], "effect"],
      [["--", "msl:x"], "effect"],
      [["-x", "msl:s"], "effect"],
    ];
    for (const [words, expected] of cases) assert.equal(decide(ask, "identify", words), expected, words.join(" "));
    const allow = { tool: { calls: [{ any_positionals: ["*.png"] }] } };
    assert.equal(decide(allow, "tool", ["a.png"]), "known");
    assert.equal(decide(allow, "tool", ["-x", "a.png"]), undefined);
    assert.equal(decide({ tool: { ...allow.tool, arity: { "*": { booleans: ["-x"] } } } }, "tool", ["-x", "a.png"]), "known");
    assert.equal(decide(allow, "tool", ["$x", "a.png"]), undefined);
    const unless = { tool: { calls: [{ unless: [{ any_positionals: ["bad*"] }] }] } };
    assert.equal(decide(unless, "tool", ["ok"]), "known");
    assert.equal(decide(unless, "tool", ["ok", "bad1"]), undefined);
    assert.equal(decide({ tool: { effects: [{ when: { any_positionals: ["bad*"] }, kind: "sys" }] } }, "tool", ["$x"]), "some");
  });

  test("bundle reads the letters of a first word with no dash", () => {
    const tar = {
      tar: {
        calls: [{ options: ["t"] }, { bundle: ["t"] }],
        effects: [{ when: { options: ["c", "x", "I", "use-compress-program"] }, kind: "run" }, { when: { bundle: ["c", "x", "I"] }, kind: "run" }],
      },
    };
    const cases: [string[], string | undefined][] = [
      [["tf", "x.tar"], "known"],
      [["tzf", "x.tar"], "known"],
      [["-tf", "x.tar"], "known"],
      [["-tf", "x.tar", "cx"], "known"],
      [["tfI", "x.tar", "prog"], "effect"],
      [["fI", "x.tar", "prog", "-t"], "effect"],
      [["xf", "a.tar"], "effect"],
      [["$b", "x.tar"], "effect"],
      [['"t$b"', "x.tar"], "effect"],
    ];
    for (const [words, expected] of cases) assert.equal(decide(tar, "tar", words), expected, words.join(" "));
  });

  test("options_after matches an option after a given positional", () => {
    const mlr = { mlr: { calls: [{}], effects: [{ when: { options_after: { positionals: ["put", "filter"], options: ["f"] } }, kind: "run" }] } };
    const cases: [string[], string | undefined][] = [
      [["-t", "put", "-f", "s.mlr", "x.tsv"], "effect"],
      [["-t", "cat", "then", "filter", "-f", "s.mlr", "x.tsv"], "effect"],
      [["-t", "sort", "-f", "a", "x.tsv"], "known"],
      [["-t", "sort", "-f", "a", "then", "put", "$x=1", "x.tsv"], "effect"],
      [["-t", "sort", "-f", "a", "then", "put", "'$x=1'", "x.tsv"], "known"],
      [["$v", "-f", "s"], "effect"],
    ];
    for (const [words, expected] of cases) assert.equal(decide(mlr, "mlr", words), expected, words.join(" "));
    const allow = { foo: { calls: [{ options_after: { positionals: ["log"], options: ["q"] } }] } };
    assert.equal(decide(allow, "foo", ["log", "-q"]), "known");
    assert.equal(decide(allow, "foo", ["-q", "log"]), undefined);
    assert.equal(decide(allow, "foo", ["-x", "log", "-q"]), undefined);
  });
});

describe("entries", () => {
  test("the * entry's calls apply to every command but one named by a path", () => {
    const commands = { "*": { calls: [{ options: ["help"] }] }, ls: null };
    assert.equal(decide(commands, "ls", ["--help"]), "known");
    assert.equal(decide(commands, "./s.sh", ["--help"]), undefined);
    assert.equal(decide(commands, "sort", ["x"]), undefined);
  });

  test("no calls knows every call, calls: [] none; a * entry with no calls knows none", () => {
    assert.equal(decide({ tee: { effects: [{ kind: "write", mode: "truncate" }] } }, "tee", ["out"]), "effect");
    assert.equal(classify({ name: "tee", words: [word("out")] }, commandsFrom({ tee: {} })).known, true);
    assert.equal(classify({ name: "tee", words: [word("out")] }, commandsFrom({ tee: { calls: [] } })).known, false);
    assert.equal(classify({ name: "tee", words: [word("out")] }, commandsFrom({ "*": {} })).known, false);
    assert.equal(classify({ name: "perl", words: [word("--version")] }, commandsFrom({ perl: { calls: [] }, "*": { calls: [{ leading_options: ["version"] }] } })).known, true);
  });

  test("a user entry's calls replace the bundled ones", () => {
    const commands = commandsFrom({ make: { calls: [] } }, { make: { calls: [{ positionals: ["test"] }] } });
    const known = (words: string[]) => classify({ name: "make", words: words.map(word) }, commands).known;
    assert.deepEqual([known(["test"]), known(["install"])], [true, false]);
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
    db: { effects: [write({ positionals: "1" }, { when: { positionals: ["put", "*.db"] } })] },
    sel: { effects: [write({ positionals: "--" })], arity: { "*": { booleans: ["-a"] } } },
  };
  const effects = (name: string, words: string[]) => classify({ name, words: words.map(word) }, commandsFrom(rules)).effects;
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
        expected.map((target) => ({ kind: "write", mode: "truncate", target })),
        words.join(" "),
      );
    }
    assert.deepEqual(values("qux", ["-Do", "F"]), ["o"]);
    assert.deepEqual(values("qux", ["-Ko", "F"]), []);
  });

  test("gives an effect with no target when a written path cannot be named", () => {
    const unknown = [{ kind: "write", mode: "truncate", unknownTarget: true }];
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
      ["db", ["put", "a.db", "k"], ["a.db"]],
      ["db", ["put", "a", "k"], []],
      ["sel", ["-a", "a", "--", "b", "c"], ["b", "c"]],
      ["sel", ["a", "b"], []],
    ];
    for (const [name, words, expected] of cases) assert.deepEqual(values(name, words), expected, `${name} ${words.join(" ")}`);
    assert.deepEqual(effects("ed", ["-i", "s/a/b/", "f"]), [{ kind: "write", mode: "modify", target: { value: "f", word: 2 } }]);
  });

  test("an effect with no targets has none; one whose when holds in some parse only is possible", () => {
    const commands = { tool: { effects: [{ kind: "run" }, { when: { positionals: ["push"] }, kind: "net", mode: "send" }] } };
    const of = (words: string[]) => classify({ name: "tool", words: words.map(word) }, commandsFrom(commands)).effects;
    assert.deepEqual(of(["log"]), [{ kind: "run" }]);
    assert.deepEqual(of(["push"]), [{ kind: "run" }, { kind: "net", mode: "send" }]);
    assert.deepEqual(of(["$x"]), [{ kind: "run" }, { kind: "net", mode: "send", possible: true }]);
    const inPlace = { ed: { effects: [{ kind: "write", mode: "modify", targets: { positionals: "1.." }, inPlace: true }] } };
    assert.deepEqual(classify({ name: "ed", words: [word("f")] }, commandsFrom(inPlace)).effects, [{ kind: "write", mode: "modify", target: { value: "f", word: 0 }, inPlace: true }]);
  });
});

describe("matching is exact at any word count", () => {
  const pairs = (n: number, value: (i: number) => string) => Array.from({ length: n }, (_, i) => ["-x", value(i)]).flat();

  test("a multi-word when matches only a parse that shows it, past many options", () => {
    const rules = { tool: { effects: [{ when: { positionals: ["danger", "now"] }, kind: "sys" }], calls: [{ positionals: ["safe", "*"] }] } };
    assert.equal(decide(rules, "tool", [...pairs(30, (i) => `v${i}`), "safe", "file"]), undefined);
    assert.equal(decide(rules, "tool", [...pairs(30, (i) => `v${i}`), "danger", "now"]), "some");
    const wide = { tool: { effects: [{ when: { positionals: ["*", "*", "*", "*", "*", "*", "b"] }, kind: "sys" }] } };
    assert.equal(decide(wide, "tool", [...pairs(200, () => "a"), "x"]), "known");
  });

  test("a long command neither overflows nor loses a pattern", () => {
    const rules = { tool: { calls: [{ positionals: ["safe"] }], arity: { "*": { booleans: ["-a"] } } } };
    const flags = Array(20_000).fill("-a");
    assert.equal(decide(rules, "tool", [...flags, "safe", "file"]), "known");
    assert.equal(decide({ tool: { calls: [{ positionals: ["safe"] }] } }, "tool", [...flags, "safe"]), undefined);
  });
});

test("globs and option scans stay linear on long words", () => {
  const start = Date.now();
  const rules = { mlr: { effects: [{ when: { any_positionals: ["*tee*>*"] }, kind: "run" }, { when: { options_after: { positionals: ["put"], options: ["f"] } }, kind: "run" }] } };
  assert.equal(decide(rules, "mlr", ["put", "tee".repeat(100_000)]), "known");
  assert.equal(decide(rules, "mlr", Array(8_000).fill(["-f", "a"]).flat()), "known");
  assert.equal(decide({ tar: { effects: [{ when: { options: ["c"] }, kind: "run" }] } }, "tar", [`-${"字".repeat(40_000)}`]), "known");
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
});

