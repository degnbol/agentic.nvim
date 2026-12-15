import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import bundledRules from "../rules.json" with { type: "json" };
import { classify } from "../rules/classify.ts";
import { rulesFrom } from "../rules/load.ts";
import { loadPython, loadZsh } from "./parse.ts";
import { nodeFileAccess, READERS, runsCode } from "./readers/index.ts";
import { redirectedParts } from "./redirected.ts";
import { type Analysis, analyse, DYNAMIC_ASK, leafKey, type WalkOptions } from "./walk.ts";

const parser = await loadZsh(join(import.meta.dirname, "../../dist"));
const pythonParser = await loadPython(join(import.meta.dirname, "../../dist"));

const RULES = {
  cat: { read_only: [{}] },
  echo: { read_only: [{}] },
  ls: { read_only: [{}] },
  grep: { read_only: [{}] },
  wc: { read_only: [{}] },
  cd: { read_only: [{}] },
  true: { read_only: [{}] },
  touch: { safe_write: [{}] },
  find: { read_only: [{}], ask: [{ options: ["exec", "execdir"] }], deny: [{ options: ["delete"] }], arity: { "*": { booleans: ["-delete"] } } },
  rm: { ask: [{}], deny: [{ options: ["f", "force"] }], arity: { "*": { booleans: ["-r", "-f"] } } },
  sort: { read_only: [{}], effects: [{ kind: "write", mode: "truncate", targets: { options: ["o", "output"] } }] },
  sed: { read_only: [{ unless: [{ options: ["i"] }] }] },
  git: { read_only: [{ positionals: ["log"] }] },
  tool: { read_only: [{}], deny: [{ positionals: ["bad"] }] },
  prettier: { read_only: [{}], runs: [{ path: "prettier.config.*", up: true }] },
};

/** Analyses `src` with `RULES` at tier safe_write, readers on. */
function run(src: string, extra: Partial<WalkOptions> & { user?: Record<string, unknown> } = {}): Analysis {
  const rules = rulesFrom(RULES, extra.user ?? {});
  return analyse(src, {
    parser,
    classify: (leaf) => classify(leaf, rules),
    tier: "safe_write",
    cwd: undefined,
    readers: READERS,
    runsCode,
    fs: nodeFileAccess,
    ...extra,
  });
}

/** Each effect as `<mode> <via> <path>`, `?` for a path that is not known, and ` user` when user-allowed. */
function files(a: Analysis): string[] {
  return a.effects.map((e) => `${e.mode} ${e.via} ${e.path ?? "?"}${e.userAllowed ? " user" : ""}`);
}

/** `allow`, `reject` or the refusal codes, sorted. */
function outcome(a: Analysis): string {
  if (a.refusals.some((r) => r.code === "deny")) return "reject";
  if (a.refusals.length === 0) return a.effects.length === 0 ? "allow" : "effects";
  return [...new Set(a.refusals.map((r) => (r.detail === DYNAMIC_ASK ? "dynamic" : r.code)))].sort().join(",");
}

/** The text of each refusal's range in `src`. */
function refusedTexts(src: string, a: Analysis): string[] {
  const bytes = Buffer.from(src);
  return a.refusals.map((r) => bytes.subarray(r.range![0], r.range![1]).toString());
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
      ["case $x in a) ls;; *) frob;; esac", "no-allow"],
      ["{ ls; frob; }", "no-allow"],
      ["(ls; frob)", "no-allow"],
      ["! frob", "no-allow"],
      ["[[ -f x ]] && ls", "allow"],
      ["ls & frob", "no-allow"],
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
      ["cat $(frob)", "no-allow"],
      ["[[ -f $(frob) ]]", "no-allow"],
      ["x=(a $(frob))", "no-allow"],
      ["cat a$(ls)b", "dirty-subst"],
      ["$(echo rm) x", "dynamic"],
    ];
    for (const [src, expected] of cases) assert.equal(outcome(run(src)), expected, src);
  });

  test("a substitution's output is a dynamic word, so it wildcards ask and deny gates", () => {
    assert.equal(outcome(run("find . $(echo -exec rm)")), "dynamic");
  });

  test("code-taking builtins and unsafe assignments are refused", () => {
    const cases: [string, string][] = [
      ['eval "ls"', "code-builtin"],
      ["source", "code-builtin"],
      ["PATH=/evil ls", "structure"],
      ["LANG=C ls", "allow"],
      ["PATH=/x", "structure"],
      ["read path", "code-builtin"],
      ["x=$(ls) ls", "dirty-subst"],
    ];
    for (const [src, expected] of cases) assert.equal(outcome(run(src, { user: { read: { read_only: [{}] } } })), expected, src);
  });

  test("a plain export is an assignment; any other declaration is refused", () => {
    const cases: [string, string][] = [
      ["export PYTHONUNBUFFERED=1\nls", "allow"],
      ["export A=1 B; ls", "allow"],
      ["export A=$(frob)", "no-allow"],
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
    assert.equal(outcome(run("find $f")), "dynamic");
    assert.equal(outcome(run("find . $f")), "dynamic");
  });

  test("a statement that may rebind a name drops it", () => {
    assert.equal(outcome(run("f=x; f=$(ls); find . $f")), "dynamic");
    assert.equal(outcome(run("f=x; if true; then f=$(ls); fi; find . $f")), "dynamic");
    assert.equal(outcome(run("f=x; read f; find . $f", { user: { read: { read_only: [{}] } } })), "dynamic");
    assert.equal(outcome(run("f=x; if true; then ls; fi; find $f")), "allow");
  });

  test("a loop body does not see values bound before the loop", () => {
    assert.equal(outcome(run("f=x; for i in 1 2; do find . $f; f=-delete; done")), "dynamic");
  });

  test("a literal for-loop unrolls", () => {
    assert.equal(outcome(run("for d in a b; do find $d; done")), "allow");
    assert.equal(outcome(run("for d in a -delete; do find . $d; done")), "reject");
  });
});

describe("functions", () => {
  test("a call to a function defined clean approves", () => {
    assert.equal(outcome(run("f() { ls; }; f a b")), "allow");
    assert.equal(outcome(run("f() { frob; }")), "allow");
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
    assert.deepEqual(a.refusals, []);
    assert.deepEqual(files(a), ["truncate redirect /tmp/x/f"]);
  });

  test("effects are a set across re-walks and unrolls", () => {
    for (const src of ["echo a > /tmp/f & echo b", "echo a > /tmp/f | cat", "for i in 1 2; do echo a > /tmp/f; done"]) {
      assert.deepEqual(files(run(src)), ["truncate redirect /tmp/f"], src);
    }
  });

  test("unmodelled redirects are refused", () => {
    for (const src of ["echo a > $f", "echo a >! f", "echo a > f b", "echo a > $(ls)"]) assert.equal(outcome(run(src)), "redirect", src);
    assert.equal(outcome(run("echo a 2>&1 >/dev/null")), "allow");
  });

  test("rm of literal files is a delete effect, against the cwd", () => {
    assert.deepEqual(files(run("rm a /tmp/b", { cwd: "/w" })), ["delete rm /w/a", "delete rm /tmp/b"]);
    assert.equal(outcome(run("rm -r a")), "ask");
    assert.equal(outcome(run("rm $x")), "ask");
    assert.equal(outcome(run("rm -f a")), "reject");
  });

  test("writes options give effects; an opaque value is refused", () => {
    assert.deepEqual(files(run("sort -o /tmp/o f")), ["truncate rule /tmp/o"]);
    assert.equal(outcome(run("sort -o $x f")), "dynamic");
  });

  test("a user allow approves past the entry's effects, and marks them", () => {
    const user = { sort: { read_only: [{}] } };
    const a = run("sort -o /tmp/o f", { user });
    assert.deepEqual(a.refusals, []);
    assert.deepEqual(files(a), ["truncate rule /tmp/o user"]);
  });

  test("a remembered leaf approves, but not past a deny", () => {
    const remembered = new Set([leafKey({ name: "frob", words: [{ text: "x", knowledge: "static" }] })]);
    assert.equal(outcome(run("frob x", { remembered })), "allow");
    assert.equal(outcome(run("frob y", { remembered })), "no-allow");
  });
});

describe("prefixes and action hosts", () => {
  test("wrapped commands and -c bodies are walked", () => {
    const cases: [string, string][] = [
      ["timeout 5 ls", "allow"],
      ["timeout 5 frob", "no-allow"],
      ["xargs grep x", "allow"],
      ["xargs find .", "dynamic"],
      ["zsh -c 'ls | wc'", "allow"],
      ["sh -c 'frob'", "no-allow"],
      ["command ls", "allow"],
      ["timeout 5 find . -delete", "reject"],
    ];
    for (const [src, expected] of cases) assert.equal(outcome(run(src)), expected, src);
  });

  test("find -exec actions are walked, and the host is judged without them", () => {
    assert.equal(outcome(run("find . -name x -exec cat {} \\;")), "allow");
    assert.equal(outcome(run("find . -exec frob {} \\;")), "no-allow");
    assert.equal(outcome(run("find . -exec rm -f {} \\;")), "reject");
    assert.equal(outcome(run("find . -exec cat {} \\; -delete")), "reject");
  });

  test("a refusal inside a wrapped command points at its place, clipped to the command", () => {
    const src = "printf x | xargs sed -i s/a/b/";
    assert.deepEqual(refusedTexts(src, run(src, { user: { printf: { read_only: [{}] } } })), ["sed -i s/a/b/"]);
    const quoted = "zsh -c 'ls; frob x'";
    assert.deepEqual(refusedTexts(quoted, run(quoted)), ["frob x"]);
  });
});

describe("cwd", () => {
  test("cd moves later commands; a child shell does not move the rest", () => {
    assert.deepEqual(files(run("cd /a && rm x")), ["delete rm /a/x"]);
    assert.deepEqual(files(run("(cd /a); rm x", { cwd: "/w" })), ["delete rm /w/x"]);
    assert.deepEqual(files(run("command cd /a; rm x", { cwd: "/w", user: { command: { read_only: [{}] } } })), ["delete rm /w/x"]);
    assert.deepEqual(files(run("cd sub || rm x", { cwd: "/w" })), ["delete rm /w/x"]);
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
    assert.equal(outcome(run("zsh bad.sh", { cwd: dir })), "no-allow");
    // A deny in read code prompts.
    assert.equal(outcome(run("zsh deny.sh", { cwd: dir })), "ask");
    // So does a gate that holds in some parse only: the classifier sees only the command that reads the code.
    assert.equal(outcome(run("tool -x bad", { cwd: dir })), "may-ask");
    assert.equal(outcome(run("zsh may.sh", { cwd: dir })), "ask");
    assert.deepEqual(refusedTexts("zsh bad.sh", run("zsh bad.sh", { cwd: dir })), ["zsh bad.sh"]);
    assert.equal(outcome(run("zsh ok.sh")), "no-allow");
  });

  test("a write earlier in the command wins over the disk", () => {
    const dir = tmp();
    writeFileSync(join(dir, "run.sh"), "frob\n");
    assert.equal(outcome(run("cat > run.sh <<'EOF'\nls\nEOF\nzsh run.sh", { cwd: dir })), "effects");
    assert.equal(outcome(run("echo x > run.sh; zsh run.sh", { cwd: dir })), "no-allow");
  });

  test("once something may have changed files, no file is read", () => {
    const dir = tmp();
    writeFileSync(join(dir, "ok.sh"), "ls\n");
    assert.equal(outcome(run("touch y; zsh ok.sh", { cwd: dir })), "no-allow");
  });

  test("a runs item withholds the allow while a config file is present", () => {
    const dir = tmp();
    mkdirSync(join(dir, "sub"));
    assert.equal(outcome(run("prettier --check .", { cwd: join(dir, "sub") })), "allow");
    writeFileSync(join(dir, "prettier.config.js"), "");
    assert.equal(outcome(run("prettier --check .", { cwd: join(dir, "sub") })), "inner-code");
    assert.equal(outcome(run("prettier --check .")), "inner-code");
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
    assert.deepEqual(files(run("() { ls; } >> /tmp/rc")), ["append redirect /tmp/rc"]);
  });

  test("xargs with a replacement string is not unwrapped", () => {
    assert.equal(outcome(run("echo id | xargs -I{} sh -c {}")), "no-allow");
  });

  test("known variables drop at a function call, an anonymous function, a prefixed builtin, =~ and an if condition", () => {
    const user = { "*": { read_only: [{ positionals: ["*"] }] }, read: { read_only: [{}] } };
    for (const src of [
      "x=a; f() { x=-delete; }; f; find . $x",
      "x=a; () { x=-delete }; find . $x",
      "x=a; time read x; find . $x",
      "match=a; [[ b =~ (b) ]]; find . $match",
    ]) {
      assert.equal(outcome(run(src, { user })), "dynamic", src);
    }
    assert.equal(outcome(run("x=a; if x=-delete; then find . $x; fi")), "reject");
    assert.equal(outcome(run("x=a; if x=-delete; then ls; else find . $x; fi")), "reject");
  });

  test("read and test arguments that zsh evaluates as arithmetic are refused", () => {
    const user = { read: { read_only: [{}] }, test: { read_only: [{}] } };
    for (const src of ["read 'a[$(id)]'", "read -t 'HOME[x]' v", "test -t 'HOME[x]'", "[[ -t 'HOME[x]' ]]"]) {
      assert.notEqual(outcome(run(src, { user })), "allow", src);
    }
  });

  test("heredoc bytes count as written only when the source shows them", () => {
    const dir = tmp();
    const shows = (src: string) => outcome(run(`${src}\nzsh s.sh`, { cwd: dir }));
    assert.equal(shows("cat > s.sh <<'EOF'\nls\nEOF"), "effects");
    assert.equal(shows("cat > s.sh <<EOF\necho \\\\'; frob; echo \\\\'\nEOF"), "no-allow");
    assert.equal(shows("cat > s.sh <<-EOF\n\tls\n\tEOF"), "effects");
    assert.equal(shows("cat() { echo; }; cat > s.sh <<'EOF'\nls\nEOF"), "no-allow");
  });

  test("a redirect on an && chain applies to its last command, in the cwd it reaches", () => {
    assert.deepEqual(files(run("cd /etc && echo x > hosts", { cwd: "/w" })), ["truncate redirect /etc/hosts"]);
  });

  test("commands in unmodelled statements and behind refused words are still classified", () => {
    for (const src of ["repeat 2 rm -f /", "PATH=/x rm -f /", "FOO=$(ls) rm -f /", "select x in a; do rm -f /; done"]) {
      assert.equal(outcome(run(src)), "reject", src);
    }
  });

  test("a user ask on rm keeps the prompt", () => {
    assert.equal(outcome(run("rm important", { user: { rm: { ask: [{ positionals: ["important"] }] } } })), "ask");
  });

  test("nested loops that change directory stay fast", () => {
    const start = Date.now();
    run(`${"while true; do ".repeat(18)}cd ..; ls > f; ${"done; ".repeat(18)}`);
    assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
  });
});

describe("declared effects of every leaf", () => {
  const bundled = rulesFrom(bundledRules);
  /** Analyses `src` with the bundled rules and the python parser, in `/w`. */
  const walk = (src: string) =>
    analyse(src, { parser, classify: (leaf) => classify(leaf, bundled), tier: "safe_write", cwd: "/w", fs: nodeFileAccess, pythonParser });

  test("each write redirect gives its operator's mode", () => {
    assert.deepEqual(files(walk("ls > a; ls >> b; ls >| c; ls &> d; ls &>> e; ls <> g")), [
      "truncate redirect /w/a",
      "append redirect /w/b",
      "truncate redirect /w/c",
      "truncate redirect /w/d",
      "append redirect /w/e",
      "modify redirect /w/g",
    ]);
  });

  test("in-place editors and tee give effects and keep their refusal", () => {
    const cases: [string, string[]][] = [
      ["sed -i 's/a/b/' f g", ["modify rule /w/f", "modify rule /w/g"]],
      ["sed -i -e 's/a/b/' f", ["modify rule /w/f"]],
      ["gsed --in-place 's/a/b/' f", ["modify rule /w/f"]],
      ["perl -pi -e 's/a/b/' f", ["modify rule /w/f"]],
      ["ruby -pi -e 'x' f", ["modify rule /w/f"]],
      ["gawk -i inplace '{print}' f", ["modify rule /w/f"]],
      ["echo x | tee f /tmp/g", ["truncate rule /w/f", "truncate rule /tmp/g"]],
      ["echo x | tee -a f", ["append rule /w/f"]],
    ];
    for (const [src, expected] of cases) {
      const a = walk(src);
      assert.deepEqual(files(a), expected, src);
      assert.notDeepEqual(a.refusals, [], src);
    }
    assert.deepEqual(files(walk("sed 's/a/b/' f")), []);
  });

  test("a dynamic word of a git subcommand that takes no --output gives no effect", () => {
    for (const src of ["git cat-file -t $(git rev-parse HEAD)", "git show-ref $r", "git for-each-ref $r"]) {
      const a = walk(src);
      assert.deepEqual(files(a), [], src);
      assert.deepEqual(a.refusals, [], src);
    }
    for (const src of ["git blame $c -- f", "git rev-list $r", "git $sub HEAD"]) assert.deepEqual(files(walk(src)), ["truncate rule ?"], src);
    assert.deepEqual(files(walk("git diff --output=d.patch")), ["truncate rule /w/d.patch"]);
  });

  test("uniq writes its second operand, and option values are not operands", () => {
    assert.deepEqual(files(walk("uniq in out")), ["truncate rule /w/out"]);
    assert.deepEqual(files(walk("uniq -f 1 in")), []);
    assert.deepEqual(files(walk("uniq -c in")), []);
    assert.deepEqual(files(walk("uniq in -")), []);
  });

  test("output options of read-only commands give effects", () => {
    const cases: [string, string[]][] = [
      ["xmllint --output o.xml f.xml", ["truncate rule /w/o.xml"]],
      ["tree -o t.txt", ["truncate rule /w/t.txt"]],
      ["info -o i.txt ls", ["truncate rule /w/i.txt"]],
      ["info -o - ls", []],
      ["journalctl --cursor-file=c.txt", ["modify rule /w/c.txt"]],
      ["h5dump -o d.bin f.h5", ["truncate rule /w/d.bin"]],
      ["chktex -o r.txt f.tex", ["truncate rule /w/r.txt"]],
      ["bandit -o r.txt f.py", ["truncate rule /w/r.txt"]],
      ["flake8 --output-file=r.txt f.py", ["truncate rule /w/r.txt"]],
    ];
    for (const [src, expected] of cases) assert.deepEqual(files(walk(src)), expected, src);
  });

  test("a target that is not known has no path", () => {
    assert.deepEqual(files(walk("sed -i 's/a/b/' $f")), ["modify rule ?"]);
    assert.deepEqual(files(walk("perl -pi -e 's/a/b/' *.txt")), ["modify rule ?"]);
    assert.deepEqual(files(walk("echo x | tee $f")), ["truncate rule ?", "append rule ?"]);
  });

  test("the effects of a command none of whose effect gates holds in every parse are possible", () => {
    const a = walk(`sed -n "$\{n}p" f`);
    assert.deepEqual(files(a), ["modify rule ?"]);
    assert.equal(a.effects[0]!.possible, true);
    assert.equal(walk("sed -i 's/a/b/' $f").effects[0]!.possible, undefined);
  });

  test("rm records its deletes also when a user rule allows it", () => {
    const a = run("rm a", { cwd: "/w", user: { rm: { read_only: [{}], ask: [] } } });
    assert.deepEqual(a.refusals, []);
    assert.deepEqual(files(a), ["delete rm /w/a user"]);
  });

  test("inline python gives the files it writes, from -c, a heredoc or a herestring", () => {
    const cases: [string, string[]][] = [
      [`python3 -c 'open("f", "w").write("x")'`, ["truncate python /w/f"]],
      [`python3 -u -c 'open("f", "a")'`, ["append python /w/f"]],
      [`python3 -c'open("f","r+")'`, ["modify python /w/f"]],
      ["python3 - <<'EOF'\nfrom pathlib import Path\np = Path('/x/f')\np.write_text('y')\nEOF", ["truncate python /x/f"]],
      ["python <<< 'open(\"f\", \"w\")'", ["truncate python /w/f"]],
      [`python3 -c "open('$f', 'w')"`, []],
      [`python3 -c "open('$f', 'w'); open('r').read()"`, ["truncate python ?"]],
      ["uv run python - <<'EOF'\nopen('f', 'w')\nEOF", ["truncate python /w/f"]],
      ["python3 - <<-'EOF'\n\tif True:\n\t    open('f', 'w')\n\tEOF", ["truncate python /w/f"]],
      ["xargs python3 - <<'EOF'\nopen('f', 'w')\nEOF", []],
      [`python3 script.py -c 'open("f", "w")'`, []],
      ["python3 -m json.tool <<'EOF'\nopen('f', 'w')\nEOF", []],
      [`python3 -c 'open("f", "w"'`, []],
    ];
    for (const [src, expected] of cases) assert.deepEqual(files(walk(src)), expected, src);
    assert.notDeepEqual(walk(`python3 -c 'open("f", "w")'`).refusals, []);
  });
});
