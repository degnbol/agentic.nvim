import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import bundledCommands from "../commands/commands.json" with { type: "json" };
import { classify, patternHolds } from "../commands/classify.ts";
import { commandsFrom } from "../commands/load.ts";
import { loadPython, loadZsh } from "./parse.ts";
import { nodeFileAccess, READERS, runsCode } from "./readers/index.ts";
import { redirectedParts } from "./redirected.ts";
import { type Analysis, analyse, leafKey, netTarget, type WalkOptions } from "./walk.ts";

const parser = await loadZsh(join(import.meta.dirname, "../../dist"));
const pythonParser = await loadPython(join(import.meta.dirname, "../../dist"));

const COMMANDS = {
  cat: {},
  echo: {},
  ls: {},
  grep: {},
  wc: {},
  cd: {},
  true: {},
  touch: { effects: [{ kind: "write", mode: "modify", targets: { positionals: "1.." } }] },
  find: { effects: [{ when: { options: ["exec", "execdir"] }, kind: "run" }], arity: { "*": { booleans: ["-delete"] } } },
  rm: {
    effects: [
      { when: { unless: [{ options: ["r", "R", "recursive"] }] }, kind: "write", mode: "delete", targets: { positionals: "1.." }, opaque: ["*/"] },
      { when: { options: ["r", "R", "recursive"] }, kind: "write", mode: "delete" },
    ],
    arity: { "*": { booleans: ["-r", "-f"] } },
  },
  sort: { effects: [{ kind: "write", mode: "truncate", targets: { options: ["o", "output"] } }] },
  sed: { calls: [{ unless: [{ options: ["i"] }] }] },
  git: { calls: [{ positionals: ["log"] }] },
  tool: { effects: [{ when: { positionals: ["bad"] }, kind: "sys" }] },
  prettier: { runs: [{ path: "prettier.config.*", up: true }] },
};

/** Analyses `src` with `COMMANDS`, readers on. `user`: a user layer of command data. */
function run(src: string, extra: Partial<WalkOptions> & { user?: Record<string, unknown> } = {}): Analysis {
  const commands = commandsFrom(COMMANDS, extra.user ?? {});
  return analyse(src, {
    parser,
    classify: (leaf) => classify(leaf, commands),
    cwd: undefined,
    readers: READERS,
    runsCode,
    fs: nodeFileAccess,
    ...extra,
  });
}

/** Each effect as `<kind>[/<mode>] <via> <target>`, `?` for no target, ` possible` when set. */
function files(a: Analysis): string[] {
  return a.effects.map((e) => `${e.kind}${e.mode ? `/${e.mode}` : ""} ${e.via} ${e.path ?? e.dir ?? e.url ?? e.host ?? "?"}${e.possible ? " possible" : ""}`);
}

/**
 * The deny forms that the permission check reads off the leaves (`rm -f`,
 * `find -delete`): they show which words a leaf has after the walk.
 */
const DENY_FORMS: Record<string, string[]> = { rm: ["f", "force"], find: ["delete"] };
const denyCommands = commandsFrom(COMMANDS);

/**
 * `reject` (a deny form holds in every reading), `allow` (no unknown, no
 * effect), `effects` (no unknown) or the unknown codes with `ask` (a deny
 * form in read code) and `may-ask` (one in some reading), sorted.
 */
function outcome(a: Analysis): string {
  const forms = a.leaves.flatMap((l) => {
    const holds = Object.hasOwn(DENY_FORMS, l.name) ? patternHolds(l, { options: DENY_FORMS[l.name]! }, denyCommands) : undefined;
    return holds === undefined ? [] : [l.readCode ? "ask" : holds === "every" ? "reject" : "may-ask"];
  });
  if (forms.includes("reject")) return "reject";
  const codes = [...a.unknowns.map((r) => r.code), ...forms];
  if (codes.length === 0) return a.effects.length === 0 ? "allow" : "effects";
  return [...new Set(codes)].sort().join(",");
}

/** The text of each refusal's range in `src`. */
function unknownTexts(src: string, a: Analysis): string[] {
  const bytes = Buffer.from(src);
  return a.unknowns.map((r) => bytes.subarray(r.range![0], r.range![1]).toString());
}

function tmp(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "walk-")));
}

describe("structure", () => {
  test("every leaf must approve, in every position", () => {
    const cases: [string, string][] = [
      ["ls | grep x && wc -l || echo no; true", "allow"],
      ["if ls; then echo a; elif true; then echo b; else echo c; fi", "allow"],
      ["for f in a b; do cat $f; done", "allow"],
      ["while true; do ls; done", "allow"],
      ["case $x in a) ls;; *) frob;; esac", "unknown-command"],
      ["{ ls; frob; }", "unknown-command"],
      ["(ls; frob)", "unknown-command"],
      ["! frob", "unknown-command"],
      ["[[ -f x ]] && ls", "allow"],
      ["ls & frob", "unknown-command"],
    ];
    for (const [src, expected] of cases) assert.equal(outcome(run(src)), expected, src);
  });

  test("substitutions run: their commands must approve", () => {
    const cases: [string, string][] = [
      ["cat $(ls)", "allow"],
      ['cat "$(ls)"', "allow"],
      ['echo "n: $(ls)"', "allow"],
      ["cat <(ls)", "allow"],
      ["x=$(ls)", "allow"],
      ["[[ -f $(ls) ]]", "allow"],
      ["case $(ls) in a) ;; esac", "allow"],
      ["cat $(frob)", "unknown-command"],
      ["[[ -f $(frob) ]]", "unknown-command"],
      ["x=(a $(frob))", "unknown-command"],
      ["cat a$(ls)b", "dirty-subst"],
      ["$(echo rm) x", "dynamic"],
    ];
    for (const [src, expected] of cases) assert.equal(outcome(run(src)), expected, src);
  });

  test("a substitution's output is a dynamic word, so it wildcards a fixed deny and an effect's when", () => {
    const a = run("find . $(echo -exec rm)");
    assert.equal(outcome(a), "may-ask");
    assert.deepEqual(files(a), ["run rule ? possible"]);
  });

  test("code-taking builtins and unsafe assignments are refused", () => {
    const cases: [string, string][] = [
      ["eval $x", "code-builtin"],
      ["source", "code-builtin"],
      ["PATH=/evil ls", "structure"],
      ["LANG=C ls", "allow"],
      ["PATH=/x", "structure"],
      ["read path", "code-builtin"],
      ["x=$(ls) ls", "dirty-subst"],
    ];
    for (const [src, expected] of cases) assert.equal(outcome(run(src, { user: { read: {} } })), expected, src);
  });

  test("a plain export is an assignment; any other declaration is refused", () => {
    const cases: [string, string][] = [
      ["export PYTHONUNBUFFERED=1\nls", "allow"],
      ["export A=1 B; ls", "allow"],
      ["export A=$(frob)", "unknown-command"],
      ["export PATH=/x", "structure"],
      ["export -n A", "structure"],
      ["typeset A=1", "structure"],
      ["local A=$(rm -f x)", "reject"],
    ];
    for (const [src, expected] of cases) assert.equal(outcome(run(src)), expected, src);
  });

  test("a source that is empty or does not parse is one refusal", () => {
    assert.equal(outcome(run("ls |")), "unparsed");
    assert.equal(outcome(run(" \n")), "unparsed");
  });

  test("a leaf of uv run shows the command it runs", () => {
    const [leaf] = run("uv run --with x pytest -q").leaves;
    assert.deepEqual(leaf?.shows, { name: "pytest", words: [{ text: "-q", knowledge: "static" }] });
  });
});

describe("known variables", () => {
  test("a literal assignment resolves later words in the sequence", () => {
    assert.equal(outcome(run("f=x; find $f")), "allow");
    assert.equal(outcome(run("f=-delete; find . $f")), "reject");
    assert.equal(outcome(run("f=x; find $f/y")), "allow");
    assert.equal(outcome(run("find $f")), "may-ask");
    assert.equal(outcome(run("find . $f")), "may-ask");
  });

  test("a statement that may rebind a name drops it", () => {
    assert.equal(outcome(run("f=x; f=$(ls); find . $f")), "may-ask");
    assert.equal(outcome(run("f=x; if true; then f=$(ls); fi; find . $f")), "may-ask");
    assert.equal(outcome(run("f=x; read f; find . $f", { user: { read: {} } })), "may-ask");
    assert.equal(outcome(run("f=x; if true; then ls; fi; find $f")), "allow");
  });

  test("a loop body does not see values bound before the loop", () => {
    assert.equal(outcome(run("f=x; for i in 1 2; do find . $f; f=-delete; done")), "may-ask");
  });

  test("a literal for-loop unrolls", () => {
    assert.equal(outcome(run("for d in a b; do find $d; done")), "allow");
    assert.equal(outcome(run("for d in a -delete; do find . $d; done")), "reject");
  });
});

describe("functions", () => {
  test("a call to a function defined clean approves, with the body's effects at the call", () => {
    assert.equal(outcome(run("f() { ls; }; f a b")), "allow");
    assert.equal(outcome(run("f() { frob; }")), "allow");
    const src = "f() { touch x; }; f";
    const a = run(src, { cwd: "/a" });
    assert.deepEqual([outcome(a), files(a)], ["effects", ["write/modify rule /a/x"]]);
    const [start, end] = a.effects[0]!.range;
    assert.equal(Buffer.from(src).subarray(start, end).toString(), "f");
  });

  test("a call records the body's leaves at its range, with their effects", () => {
    const a = run("f() { touch a; }; ls; f", { cwd: "/w" });
    assert.deepEqual(
      a.leaves.map((l) => [l.name, l.range]),
      [
        ["ls", [18, 20]],
        ["touch", [22, 23]],
      ],
    );
    assert.deepEqual(
      a.effects.map((e) => [e.path, e.leaf, e.range]),
      [["/w/a", 1, [22, 23]]],
    );
    assert.equal(outcome(run("f() { rm -f x; }; f")), "reject");
  });

  test("a definition with an unsafe body shadows the name in any order", () => {
    assert.equal(outcome(run("f() { frob; }; f")), "code-builtin");
    assert.equal(outcome(run("f() { ls; }; g() { cat; }; g; cat() { frob; }", { user: {} })), "code-builtin");
    assert.equal(outcome(run("ls; ls() { frob; }")), "code-builtin");
  });

  test("a hook function or a redirect that writes makes the definition unsafe", () => {
    assert.equal(outcome(run("chpwd() { ls; }")), "structure");
    assert.equal(outcome(run("f() { ls; } > x; f")), "code-builtin");
  });
});

describe("redirects and effects", () => {
  test("a write to a literal path is an effect, not a refusal", () => {
    const a = run("echo a > /tmp/x/f; cat < /tmp/y");
    assert.deepEqual(a.unknowns, []);
    assert.deepEqual(files(a), ["write/truncate redirect /tmp/x/f", "read redirect /tmp/y"]);
  });

  test("effects are a set across re-walks and unrolls", () => {
    for (const src of ["echo a > /tmp/f & echo b", "echo a > /tmp/f | cat", "for i in 1 2; do echo a > /tmp/f; done"]) {
      assert.deepEqual(files(run(src)), ["write/truncate redirect /tmp/f"], src);
    }
  });

  test("unmodelled redirects are refused", () => {
    for (const src of ["echo a > $f", "echo a >! f", "echo a > f b", "echo a > $(ls)"]) assert.equal(outcome(run(src)), "redirect", src);
    assert.equal(outcome(run("echo a 2>&1 >/dev/null")), "allow");
  });

  test("rm of literal files is a delete effect, against the cwd", () => {
    assert.deepEqual(files(run("rm a /tmp/b", { cwd: "/w" })), ["write/delete rule /w/a", "write/delete rule /tmp/b"]);
    assert.deepEqual(files(run("rm -r a")), ["write/delete rule ?"]);
    assert.deepEqual(files(run("rm a/")), ["write/delete rule ?"]);
    assert.deepEqual(files(run("rm $x")), ["write/delete rule ?", "write/delete rule ?"]);
    assert.deepEqual(run("rm $x").effects.map((e) => e.unknownTarget), [true, undefined]);
    assert.equal(outcome(run("rm -f a")), "reject");
  });

  test("writes options give effects; a value that is not known gives an effect with no target", () => {
    assert.deepEqual(files(run("sort -o /tmp/o f")), ["write/truncate rule /tmp/o"]);
    assert.deepEqual([outcome(run("sort -o $x f")), files(run("sort -o $x f"))], ["effects", ["write/truncate rule ?"]]);
  });

  test("a user entry's effects meet the same record as bundled ones", () => {
    const user = { sort: { calls: [{}] } };
    assert.deepEqual(files(run("sort -o /tmp/o f", { user })), ["write/truncate rule /tmp/o"]);
  });

  test("an effect and an unknown of a simple command carry its index in the leaves, and the leaf its cwds", () => {
    const a = run("ls; cd /w && frob x && sort -o o f", { cwd: "/s" });
    assert.deepEqual(
      a.leaves.map((l) => [l.name, l.cwds]),
      [
        ["ls", ["/s"]],
        ["cd", ["/s"]],
        ["frob", ["/w"]],
        ["sort", ["/w"]],
      ],
    );
    assert.deepEqual(
      a.unknowns.map((u) => [u.code, u.leaf]),
      [["unknown-command", 2]],
    );
    assert.deepEqual(
      a.effects.map((e) => [e.path, e.leaf]),
      [["/w/o", 3]],
    );
    assert.equal(a.leaves[2]!.key, leafKey({ name: "frob", words: [{ text: "x", knowledge: "static" }] }));
  });

  test("a background statement that may change files is unknown; its effects are still recorded", () => {
    assert.deepEqual(
      run("touch a &").unknowns.map((u) => u.code),
      ["background"],
    );
    assert.deepEqual(files(run("touch a &", { cwd: "/w" })), ["write/modify rule /w/a"]);
    assert.deepEqual(run("ls & wait", { user: { wait: {} } }).unknowns, []);
    assert.deepEqual(
      run("f() { touch a & }; f").unknowns.map((u) => u.code),
      ["background"],
    );
  });
});

describe("prefixes and action hosts", () => {
  test("wrapped commands and -c bodies are walked", () => {
    const cases: [string, string][] = [
      ["timeout 5 ls", "allow"],
      ["timeout 5 frob", "unknown-command"],
      ["xargs grep x", "allow"],
      ["xargs find .", "may-ask"],
      ["zsh -c 'ls | wc'", "allow"],
      ["sh -c 'frob'", "unknown-command"],
      ["command ls", "allow"],
      ["timeout 5 find . -delete", "reject"],
    ];
    for (const [src, expected] of cases) assert.equal(outcome(run(src)), expected, src);
  });

  test("find -exec actions are walked, and the host is judged without them", () => {
    assert.equal(outcome(run("find . -name x -exec cat {} \\;")), "allow");
    assert.equal(outcome(run("find . -exec frob {} \\;")), "unknown-command");
    assert.equal(outcome(run("find . -exec rm -f {} \\;")), "reject");
    assert.equal(outcome(run("find . -exec cat {} \\; -delete")), "reject");
  });

  test("a refusal inside a wrapped command points at its place, clipped to the command", () => {
    const src = "printf x | xargs sed -i s/a/b/";
    assert.deepEqual(unknownTexts(src, run(src, { user: { printf: {} } })), ["sed -i s/a/b/"]);
    const quoted = "zsh -c 'ls; frob x'";
    assert.deepEqual(unknownTexts(quoted, run(quoted)), ["frob x"]);
  });
});

describe("cwd", () => {
  test("cd moves later commands; a child shell does not move the rest", () => {
    assert.deepEqual(files(run("cd /a && rm x")), ["write/delete rule /a/x"]);
    assert.deepEqual(files(run("(cd /a); rm x", { cwd: "/w" })), ["write/delete rule /w/x"]);
    assert.deepEqual(files(run("command cd /a; rm x", { cwd: "/w", user: { command: {} } })), ["write/delete rule /w/x"]);
    assert.deepEqual(files(run("cd sub || rm x", { cwd: "/w" })), ["write/delete rule /w/x"]);
  });

  test("an unknown carries the cwds of its part: the union over the walks of a node, absent when not known", () => {
    const cwdsOf = (src: string) => run(src, { cwd: "/w" }).unknowns.map((u) => [u.code, u.cwds]);
    assert.deepEqual(cwdsOf("$CMD a"), [["dynamic", ["/w"]]]);
    assert.deepEqual(cwdsOf("cd /x && $CMD a"), [["dynamic", ["/x"]]]);
    assert.deepEqual(cwdsOf("cd /x && PATH=/y"), [["structure", ["/x"]]]);
    assert.deepEqual(cwdsOf("for d in /a /b; do cd $d && $CMD; done"), [["dynamic", ["/a", "/b"]]]);
    assert.deepEqual(cwdsOf("cd $y; $CMD"), [["dynamic", undefined]]);
    // The action runs in the directory of each file found.
    assert.deepEqual(cwdsOf("find /q -execdir rm x \\;"), [["inner-code", undefined]]);
    assert.deepEqual(cwdsOf("echo 'x"), [["unparsed", ["/w"]]]);
  });

  test("a relative target from several cwds is an alternative of each; one path is not", () => {
    const alt = (src: string) => run(src, { cwd: "/w" }).effects.map((e) => [e.path, e.alternative]);
    // Both cds may fail: the cwd stays /w.
    assert.deepEqual(alt("cd /a || cd /b; echo x > f"), [["/a/f", true], ["/b/f", true], ["/w/f", true]]);
    assert.deepEqual(alt("cd /a || cd /b; echo x > /p/g"), [["/p/g", undefined]]);
    assert.deepEqual(alt("echo x > f"), [["/w/f", undefined]]);
  });

  test("a cd in a loop body makes the cwd unknown", () => {
    assert.deepEqual(run("for d in a b; do rm x; cd /y; done", { cwd: "/w" }).effects.map((e) => e.path).sort(), ["x"]);
  });
});

describe("code a command reads", () => {
  test("a script is read from the cwd and its commands are judged", () => {
    const dir = tmp();
    writeFileSync(join(dir, "ok.sh"), "ls\ncat x\n");
    writeFileSync(join(dir, "bad.sh"), "ls\nfrob\n");
    writeFileSync(join(dir, "deny.sh"), "find . -delete\n");
    writeFileSync(join(dir, "may.sh"), "tool -x bad\n");
    assert.equal(outcome(run("zsh ok.sh", { cwd: dir })), "allow");
    assert.equal(outcome(run("source ./ok.sh", { cwd: dir })), "allow");
    assert.equal(outcome(run("zsh bad.sh", { cwd: dir })), "unknown-command");
    // A deny in read code prompts.
    assert.equal(outcome(run("zsh deny.sh", { cwd: dir })), "ask");
    // An effect in read code is marked: the classifier sees only the command that reads the code.
    assert.deepEqual(files(run("tool -x bad", { cwd: dir })), ["sys rule ? possible"]);
    assert.deepEqual(run("zsh may.sh", { cwd: dir }).effects.map((e) => [e.kind, e.readCode]), [["sys", true]]);
    assert.equal(run("tool -x bad", { cwd: dir }).effects[0]!.readCode, undefined);
    assert.deepEqual(unknownTexts("zsh bad.sh", run("zsh bad.sh", { cwd: dir })), ["zsh bad.sh"]);
    assert.equal(outcome(run("zsh ok.sh")), "unknown-command");
  });

  test("a write earlier in the command wins over the disk", () => {
    const dir = tmp();
    writeFileSync(join(dir, "run.sh"), "frob\n");
    assert.equal(outcome(run("cat > run.sh <<'EOF'\nls\nEOF\nzsh run.sh", { cwd: dir })), "effects");
    assert.equal(outcome(run("echo x > run.sh; zsh run.sh", { cwd: dir })), "unknown-command");
  });

  test("once something may have changed files, no file is read", () => {
    const dir = tmp();
    writeFileSync(join(dir, "ok.sh"), "ls\n");
    assert.equal(outcome(run("touch y; zsh ok.sh", { cwd: dir })), "unknown-command");
  });

  test("a runs item gives a possible run effect while a config file is present", () => {
    const dir = tmp();
    mkdirSync(join(dir, "sub"));
    assert.equal(outcome(run("prettier --check .", { cwd: join(dir, "sub") })), "allow");
    writeFileSync(join(dir, "prettier.config.js"), "");
    assert.deepEqual(files(run("prettier --check .", { cwd: join(dir, "sub") })), ["run rule ? possible"]);
    assert.deepEqual(files(run("prettier --check .")), ["run rule ? possible"]);
    assert.deepEqual(files(run("touch x; prettier --check .", { cwd: join(dir, "sub") })), [`write/modify rule ${join(dir, "sub/x")}`, "run rule ? possible"]);
  });

  test("a bare source operand is found in the cwd, then in $path; a bare . operand only in $path", () => {
    const dir = tmp();
    const bin = tmp();
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "x.sh"), "echo x > b\n");
    writeFileSync(join(bin, "lib"), "touch f\n");
    writeFileSync(join(dir, "sub", "rel"), "touch g\n");
    const a = run("source x.sh", { cwd: dir });
    assert.deepEqual([a.unknowns, files(a)], [[], [`write/truncate redirect ${dir}/b`]]);
    assert.deepEqual(files(run(". lib", { cwd: dir, searchPath: [bin] })), [`write/modify rule ${dir}/f`]);
    assert.deepEqual(files(run("source lib", { cwd: dir, searchPath: ["sub", bin] })), [`write/modify rule ${dir}/f`]);
    assert.deepEqual(files(run(". rel", { cwd: dir, searchPath: ["sub"] })), [`write/modify rule ${dir}/g`]);
  });

  test("a source or . that is not walked is a code-builtin unknown, after which the cwds are unknown", () => {
    const dir = tmp();
    const bin = tmp();
    writeFileSync(join(dir, "x.sh"), "ls\n");
    writeFileSync(join(bin, "x"), "ls\n");
    const cases: [string, Partial<WalkOptions>][] = [
      [". x.sh", { cwd: dir, searchPath: [bin] }],
      ["source missing.sh", { cwd: dir, searchPath: [bin] }],
      ["source x", { cwd: undefined, searchPath: [bin] }],
      ["path+=(/y); . x", { cwd: dir, searchPath: [bin] }],
      ["PATH=/y . x", { cwd: dir, searchPath: [bin] }],
      ["PATH=/y eval '. x'", { cwd: dir, searchPath: [bin] }],
      ["path=(/y) time . x", { cwd: dir, searchPath: [bin] }],
      ["f() { source ./x.sh; }; f", { cwd: dir, searchPath: [bin] }],
      ["{ path=(/y); }; . x", { cwd: dir, searchPath: [bin] }],
    ];
    for (const [src, options] of cases) {
      const a = run(`${src}; touch f`, options);
      assert.ok(
        a.unknowns.some((u) => u.code === "code-builtin"),
        src,
      );
      assert.deepEqual(files(a), ["write/modify rule f"], src);
      assert.ok(!a.leaves.some((l) => l.name === "." || l.name === "source"), src);
    }
    // The search itself is not the change: `$path` holds after a statement that binds no path.
    assert.equal(outcome(run("y=1; . x", { cwd: dir, searchPath: [bin] })), "allow");
    assert.equal(outcome(run("(path=(/y)); . x", { cwd: dir, searchPath: [bin] })), "structure");
  });

  test("a sourced file searches $path; a script, in another shell, does not", () => {
    const dir = tmp();
    const bin = tmp();
    writeFileSync(join(dir, "a.sh"), ". lib\n");
    writeFileSync(join(bin, "lib"), "touch f\n");
    assert.deepEqual(files(run("source a.sh", { cwd: dir, searchPath: [bin] })), [`write/modify rule ${dir}/f`]);
    assert.equal(outcome(run("zsh a.sh", { cwd: dir, searchPath: [bin] })), "code-builtin");
  });

  test("eval with static arguments walks their joined text in the current shell", () => {
    const src = "eval 'echo x > b'";
    const a = run(src, { cwd: "/w" });
    assert.deepEqual([a.unknowns, files(a)], [[], ["write/truncate redirect /w/b"]]);
    const [start, end] = a.effects[0]!.range;
    assert.equal(Buffer.from(src).subarray(start, end).toString(), "> b");
    assert.equal(outcome(run("eval ''")), "allow");
    assert.deepEqual(files(run("eval -- touch a", { cwd: "/w" })), ["write/modify rule /w/a"]);
    assert.deepEqual(files(run('eval "f() { touch" a\\; "}"; f', { cwd: "/w" })), ["write/modify rule /w/a"]);
    assert.deepEqual(files(run("eval 'cd sub'; touch f", { cwd: "/w" })), ["write/modify rule f"]);
    assert.deepEqual(files(run("eval 'ls'; touch f", { cwd: "/w" })), ["write/modify rule /w/f"]);
    assert.equal(outcome(run("eval $X")), "code-builtin");
    // eval code reads the command's stdin.
    assert.deepEqual(files(run("eval python3 <<'EOF'\nopen('a', 'w')\nEOF", { cwd: "/w", user: { python3: {} }, pythonParser })), ["write/truncate python /w/a"]);
    assert.equal(outcome(run(`zsh -c 'zsh -c "zsh -c \\"eval ls\\""'`)), "code-builtin");
    assert.equal(outcome(run(`zsh -c 'zsh -c "eval ls"'`)), "allow");
  });

  test("an unknown call taints the command: no file is read after it", () => {
    const dir = tmp();
    writeFileSync(join(dir, "ok.sh"), "ls\n");
    assert.equal(outcome(run("frob; zsh ok.sh", { cwd: dir })), "unknown-command");
    assert.deepEqual(unknownTexts("frob; zsh ok.sh", run("frob; zsh ok.sh", { cwd: dir })), ["frob", "zsh ok.sh"]);
  });
});

describe("redirectedParts", () => {
  const partsOf = (src: string) => {
    const tree = parser.parse(src)!;
    const parts = redirectedParts(tree.rootNode.namedChild(0)!);
    const result = parts && {
      body: parts.body?.text,
      redirects: parts.redirects.map((n) => n.type),
      words: parts.words.map((n) => n.text),
      rest: parts.rest.map((n) => n.text),
      restOp: parts.restOp,
    };
    tree.delete();
    return result;
  };

  test("gives the words on a heredoc's line to the command", () => {
    assert.deepEqual(partsOf("sort <<'EOF' -o f\nx\nEOF"), { body: "sort", redirects: ["heredoc_redirect"], words: ["-o", "f"], rest: [], restOp: undefined });
    assert.deepEqual(partsOf("cat <<'EOF' > f g\nx\nEOF")?.words, ["g"]);
  });

  test("orders the redirects on a heredoc's line after it", () => {
    assert.deepEqual(partsOf("cat <<'EOF' > f 2>/dev/null\nx\nEOF")?.redirects, ["heredoc_redirect", "file_redirect", "file_redirect"]);
    assert.deepEqual(partsOf("cat <<'EOF' <<<y\nx\nEOF")?.redirects, ["heredoc_redirect", "herestring_redirect"]);
    assert.deepEqual(partsOf("cat > f <<'EOF' && zsh f\nx\nEOF")?.redirects, ["file_redirect", "heredoc_redirect"]);
  });

  test("flattens the chain or pipeline a heredoc's line continues into", () => {
    const cases: [string, string[], string][] = [
      ["cat <<'EOF' && a && b && c\nx\nEOF", ["a", "b", "c"], "&&"],
      ["cat <<'EOF' || a > f\nx\nEOF", ["a > f"], "||"],
      ["cat <<'EOF' | a | b\nx\nEOF", ["a", "b"], "|"],
      ["cat <<'EOF' && a | b\nx\nEOF", ["a | b"], "&&"],
      ["cat > f <<'EOF' && zsh f\nx\nEOF", ["zsh f"], "&&"],
    ];
    for (const [src, rest, op] of cases) {
      const parts = partsOf(src);
      assert.deepEqual([parts?.rest, parts?.restOp], [rest, op], src);
    }
  });

  test("has no body for a bare redirect", () => {
    assert.deepEqual(partsOf("> f"), { body: undefined, redirects: ["file_redirect"], words: [], rest: [], restOp: undefined });
  });

  test("is unmodelled where zsh may group the line otherwise", () => {
    for (const src of [
      "cat <<'EOF' |& sh\nx\nEOF",
      "cat <<'EOF' | a |& b\nx\nEOF",
      "cat <<'EOF' && a || b\nx\nEOF",
      "cat <<'EOF' && a || b && c\nx\nEOF",
      "cat <<'EOF' | a && b\nx\nEOF",
      "a && cat <<'EOF' | b\nx\nEOF",
      "cat <<'EOF' &&\nls\nEOF",
      "cat <<'EOF' && a &&\nb\nEOF",
      "cat <<'EOF' | a |\nb\nEOF",
      "cat <<'EOF' && { a\nb\n}\nEOF",
      "cat <<'EOF' # c\nx\nEOF",
    ]) {
      assert.equal(partsOf(src), undefined, src);
    }
  });
});

describe("review cases", () => {
  test("an anonymous function's redirect is a write effect", () => {
    assert.deepEqual(files(run("() { ls; } >> /tmp/rc")), ["write/append redirect /tmp/rc"]);
  });

  test("xargs with a replacement string is not unwrapped", () => {
    assert.equal(outcome(run("echo id | xargs -I{} sh -c {}")), "unknown-command");
  });

  test("known variables drop at a function call, an anonymous function, a prefixed builtin, =~ and an if condition", () => {
    const user = { "*": { calls: [{ positionals: ["*"] }] }, read: {} };
    for (const src of [
      "x=a; f() { x=-delete; }; f; find . $x",
      "x=a; () { x=-delete }; find . $x",
      "x=a; time read x; find . $x",
      "match=a; [[ b =~ (b) ]]; find . $match",
    ]) {
      assert.equal(outcome(run(src, { user })), "may-ask", src);
    }
    assert.equal(outcome(run("x=a; if x=-delete; then find . $x; fi")), "reject");
    assert.equal(outcome(run("x=a; if x=-delete; then ls; else find . $x; fi")), "reject");
  });

  test("read and test arguments that zsh evaluates as arithmetic are refused", () => {
    const user = { read: {}, test: {} };
    for (const src of ["read 'a[$(id)]'", "read -t 'HOME[x]' v", "test -t 'HOME[x]'", "[[ -t 'HOME[x]' ]]"]) {
      assert.notEqual(outcome(run(src, { user })), "allow", src);
    }
  });

  test("heredoc bytes count as written only when the source shows them", () => {
    const dir = tmp();
    const shows = (src: string) => outcome(run(`${src}\nzsh s.sh`, { cwd: dir }));
    assert.equal(shows("cat > s.sh <<'EOF'\nls\nEOF"), "effects");
    assert.equal(shows("cat > s.sh <<EOF\necho \\\\'; frob; echo \\\\'\nEOF"), "unknown-command");
    assert.equal(shows("cat > s.sh <<-EOF\n\tls\n\tEOF"), "effects");
    assert.equal(shows("cat() { echo; }; cat > s.sh <<'EOF'\nls\nEOF"), "unknown-command");
  });

  test("a redirect on an && chain applies to its last command, in the cwd it reaches", () => {
    assert.deepEqual(files(run("cd /etc && echo x > hosts", { cwd: "/w" })), ["write/truncate redirect /etc/hosts"]);
  });

  test("commands in unmodelled statements and behind refused words are still classified", () => {
    for (const src of ["repeat 2 rm -f /", "PATH=/x rm -f /", "FOO=$(ls) rm -f /", "select x in a; do rm -f /; done"]) {
      assert.equal(outcome(run(src)), "reject", src);
    }
  });

  test("a user entry's effects replace the bundled ones", () => {
    assert.deepEqual(files(run("rm important", { user: { rm: { effects: [{ when: { positionals: ["important"] }, kind: "sys" }] } } })), ["sys rule ?"]);
  });

  test("nested loops that change directory stay fast", () => {
    const start = Date.now();
    run(`${"while true; do ".repeat(18)}cd ..; ls > f; ${"done; ".repeat(18)}`);
    assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
  });
});

describe("declared effects of every leaf", () => {
  const bundled = commandsFrom(bundledCommands);
  /** Analyses `src` with the bundled rules and the python parser, in `/w`. */
  const walk = (src: string) =>
    analyse(src, { parser, classify: (leaf) => classify(leaf, bundled), cwd: "/w", fs: nodeFileAccess, pythonParser });

  test("each write redirect gives its operator's mode", () => {
    assert.deepEqual(files(walk("ls > a; ls >> b; ls >| c; ls &> d; ls &>> e; ls <> g")), [
      "write/truncate redirect /w/a",
      "write/append redirect /w/b",
      "write/truncate redirect /w/c",
      "write/truncate redirect /w/d",
      "write/append redirect /w/e",
      "write/modify redirect /w/g",
    ]);
  });

  test("in-place editors and tee give effects and keep their refusal", () => {
    const cases: [string, string[]][] = [
      ["sed -i 's/a/b/' f g", ["write/modify rule /w/f", "write/modify rule /w/g"]],
      ["sed -i -e 's/a/b/' f", ["write/modify rule /w/f"]],
      ["gsed --in-place 's/a/b/' f", ["write/modify rule /w/f"]],
      ["perl -pi -e 's/a/b/' f", ["write/modify rule /w/f"]],
      ["ruby -pi -e 'x' f", ["write/modify rule /w/f"]],
      ["gawk -i inplace '{print}' f", ["write/modify rule /w/f"]],
    ];
    for (const [src, expected] of cases) {
      const a = walk(src);
      assert.deepEqual(files(a), expected, src);
      assert.notDeepEqual(a.unknowns, [], src);
    }
    assert.deepEqual(files(walk("echo x | tee f /tmp/g")), ["write/truncate rule /w/f", "write/truncate rule /tmp/g"]);
    assert.deepEqual(files(walk("echo x | tee -a f")), ["write/append rule /w/f"]);
    assert.deepEqual(walk("echo x | tee f").unknowns, []);
    assert.deepEqual(files(walk("sed 's/a/b/' f")), ["read rule /w/f"]);
  });

  test("a dynamic word of a git subcommand that takes no --output gives no effect", () => {
    for (const src of ["git cat-file -t $(git rev-parse HEAD)", "git show-ref $r", "git for-each-ref $r"]) {
      const a = walk(src);
      assert.deepEqual(files(a), [], src);
      assert.deepEqual(a.unknowns, [], src);
    }
    for (const src of ["git blame $c -- f", "git rev-list $r"]) assert.deepEqual(files(walk(src)), ["write/truncate rule ?"], src);
    const any = walk("git $sub HEAD").effects;
    assert.ok(any.length > 1 && any.every((e) => e.possible || e.mode === "truncate"));
    assert.deepEqual(files(walk("git diff --output=d.patch")), ["write/truncate rule /w/d.patch"]);
  });

  test("uniq writes its second operand, and option values are not operands", () => {
    assert.deepEqual(files(walk("uniq in out")), ["write/truncate rule /w/out"]);
    assert.deepEqual(files(walk("uniq -f 1 in")), []);
    assert.deepEqual(files(walk("uniq -c in")), []);
    assert.deepEqual(files(walk("uniq in -")), []);
  });

  test("output options of read-only commands give effects", () => {
    const cases: [string, string[]][] = [
      ["xmllint --output o.xml f.xml", ["write/truncate rule /w/o.xml"]],
      ["tree -o t.txt", ["write/truncate rule /w/t.txt"]],
      ["info -o i.txt ls", ["write/truncate rule /w/i.txt"]],
      ["info -o - ls", []],
      ["journalctl --cursor-file=c.txt", ["write/modify rule /w/c.txt"]],
      ["h5dump -o d.bin f.h5", ["write/truncate rule /w/d.bin"]],
      ["chktex -o r.txt f.tex", ["write/truncate rule /w/r.txt"]],
      ["bandit -o r.txt f.py", ["write/truncate rule /w/r.txt"]],
      ["flake8 --output-file=r.txt f.py", ["write/truncate rule /w/r.txt", "run rule ? possible"]],
    ];
    for (const [src, expected] of cases) assert.deepEqual(files(walk(src)), expected, src);
  });

  test("a target that is not known has no path", () => {
    assert.deepEqual(files(walk("sed -i 's/a/b/' $f")), ["write/modify rule ?"]);
    assert.deepEqual(files(walk("perl -pi -e 's/a/b/' *.txt")), ["write/modify rule ?"]);
    assert.deepEqual(files(walk("echo x | tee $f")), ["write/truncate rule ?", "write/append rule ? possible"]);
  });

  test("an effect whose when holds in some parse only is possible", () => {
    const a = walk(`sed -n "$\{n}p" f`);
    assert.deepEqual(files(a), ["write/modify rule ? possible", "read rule ?"]);
    assert.equal(a.effects[0]!.possible, true);
    assert.equal(walk("sed -i 's/a/b/' $f").effects[0]!.possible, undefined);
  });

  test("net effects: a URL gives the URL and its host, another value the host", () => {
    assert.deepEqual(files(walk("curl -s https://example.com/a")), ["net/get rule https://example.com/a"]);
    assert.deepEqual(walk("curl -s https://example.com/a").effects.map((e) => e.host), ["example.com"]);
    assert.deepEqual(netTarget("example.com/x"), { host: "example.com" });
    assert.deepEqual(netTarget("http://h.org:8080/p"), { url: "http://h.org:8080/p", host: "h.org" });
    assert.deepEqual(files(walk("git push origin main")), ["net/send rule ?"]);
  });

  test("inline python gives the files it writes, from -c, a heredoc or a herestring", () => {
    const cases: [string, string[]][] = [
      [`python3 -c 'open("f", "w").write("x")'`, ["write/truncate python /w/f"]],
      [`python3 -u -c 'open("f", "a")'`, ["write/append python /w/f"]],
      [`python3 -c'open("f","r+")'`, ["write/modify python /w/f"]],
      ["python3 - <<'EOF'\nfrom pathlib import Path\np = Path('/x/f')\np.write_text('y')\nEOF", ["write/truncate python /x/f"]],
      ["python <<< 'open(\"f\", \"w\")'", ["write/truncate python /w/f"]],
      [`python3 -c "open('$f', 'w')"`, []],
      [`python3 -c "open('$f', 'w'); open('r').read()"`, ["write/truncate python ?"]],
      ["uv run python - <<'EOF'\nopen('f', 'w')\nEOF", ["write/truncate python /w/f"]],
      ["python3 - <<-'EOF'\n\tif True:\n\t    open('f', 'w')\n\tEOF", ["write/truncate python /w/f"]],
      ["xargs python3 - <<'EOF'\nopen('f', 'w')\nEOF", []],
      [`python3 script.py -c 'open("f", "w")'`, []],
      ["python3 -m json.tool <<'EOF'\nopen('f', 'w')\nEOF", []],
      [`python3 -c 'open("f", "w"'`, []],
    ];
    for (const [src, expected] of cases) assert.deepEqual(files(walk(src)), expected, src);
    assert.notDeepEqual(walk(`python3 -c 'open("f", "w")'`).unknowns, []);
  });
});
