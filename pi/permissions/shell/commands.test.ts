import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  builtinArgsReadValue,
  builtinBindTargets,
  cdTarget,
  hostActions,
  isSafeVarName,
  pythonSource,
  rmOperands,
  runsWithoutCall,
  scriptFileSource,
  shellCodeIndex,
  stripCommandPath,
  wrapperOperands,
} from "./commands.ts";
import { loadZsh, parse } from "./parse.ts";
import { deliver, type Word } from "./words.ts";
import { ZSH_SPECIAL_PARAMS } from "./zsh-special-params.ts";

const parser = await loadZsh(join(import.meta.dirname, "../../dist"));

/** The name and delivered argument words of the single simple command `src`. */
function commandOf(src: string): { name: string; words: Word[] } {
  const result = parse(parser, src);
  assert.ok(result.ok, src);
  const command = result.tree.rootNode.descendantsOfType("command")[0]!;
  const name = stripCommandPath(command.childForFieldName("name")!.text);
  const words = command.childrenForFieldName("argument").map((n) => {
    const word = deliver(n, new Map());
    assert.ok(word, `${src}: ${n.text}`);
    return word;
  });
  result.tree.delete();
  return { name, words };
}

const fixed = (...texts: string[]): Word[] => texts.map((text) => ({ text, knowledge: "static" }));
const dynamic = (text: string): Word => ({ text, knowledge: "dynamic" });

test("isSafeVarName rejects names that change execution", () => {
  const names = ["path", "path[1]", "functions", "options", "mapfile", "http_proxy", "npm_config_x", "chpwd_functions", "zshexit_functions", "_JAVA_OPTIONS", "PATH"];
  assert.deepEqual(names.filter(isSafeVarName), []);
});

test("isSafeVarName accepts scratch names", () => {
  const names = ["f", "dir", "X", "out_file", "outDir", "x[1]", "LANG", "LC_ALL"];
  assert.deepEqual(
    names.filter((n) => !isSafeVarName(n)),
    [],
  );
});

test("runsWithoutCall is true only for names zsh calls on its own", () => {
  for (const name of ["chpwd", "zshexit", "precmd", "TRAPEXIT", "TRAPZERR", "command_not_found_handler", "zsh_directory_name"]) {
    assert.equal(runsWithoutCall(name), true, name);
  }
  assert.equal(runsWithoutCall("ls"), false);
  assert.equal(runsWithoutCall("chpwd_functions"), false);
});

test("stripCommandPath strips only system bin dirs", () => {
  assert.equal(stripCommandPath("/usr/bin/time"), "time");
  assert.equal(stripCommandPath("/bin/ls"), "ls");
  assert.equal(stripCommandPath("/opt/homebrew/bin/rg"), "rg");
  assert.equal(stripCommandPath("/tmp/evil/grep"), "/tmp/evil/grep");
  assert.equal(stripCommandPath("./grep"), "./grep");
});

test("builtinBindTargets names printf and print -v targets", () => {
  assert.deepEqual(builtinBindTargets("printf", fixed("-v", "a", "-vb", "%s", "x")), ["a", "b"]);
  assert.deepEqual(builtinBindTargets("print", fixed("-f", "%s", "-v", "path", "x")), ["path"]);
});

test("builtinBindTargets names every read operand, without option values and prompt", () => {
  const cases: [string[], string[]][] = [
    [["-A", "a", "b"], ["a", "b"]],
    [["-t", "5", "line"], ["line"]],
    [["-r", "-d", "", "f"], ["f"]],
    [["-rd:", "a"], ["a"]],
    [["-u", "3", "line"], ["line"]],
    // zsh binds a non-number after `-t` as a name.
    [["-t", "path"], ["path"]],
    [["x?p"], ["x"]],
  ];
  for (const [args, targets] of cases) assert.deepEqual(builtinBindTargets("read", fixed(...args)), targets, args.join(" "));
});

test("builtinBindTargets is undefined for a word that is not static where a target or option may be", () => {
  assert.equal(builtinBindTargets("read", [dynamic("$x")]), undefined);
  assert.equal(builtinBindTargets("printf", [...fixed("-v"), dynamic("$x"), ...fixed("%s")]), undefined);
  assert.equal(builtinBindTargets("printf", [dynamic("$x"), ...fixed("path", "y")]), undefined);
  assert.equal(builtinBindTargets("print", [dynamic("$x"), ...fixed("y")]), undefined);
  assert.deepEqual(builtinBindTargets("print", [...fixed("-r", "--"), dynamic("$x")]), []);
});

test("builtinBindTargets gives no targets for other commands", () => {
  assert.deepEqual(builtinBindTargets("echo", [dynamic("$x")]), []);
});

test("builtinArgsReadValue is true when an arithmetic argument reads a value", () => {
  const commands = [
    "shift n",
    "return n",
    "exit $code",
    "exit $1",
    "printf '%d' $1",
    "break n",
    "continue n",
    "printf '%d\\n' n",
    "printf -v out '%5.2f' n",
    "printf '%*s' w x",
    'printf "$fmt" n',
    "print -f '%d' n",
    "print -rf '%x' n",
    "print -f%d n",
    "print -rf%d n",
    "print -C 1 -f %d n",
    "printf '%ld' n",
    "printf '%5ld' n",
    "printf '%hd' $1",
    "printf -v 'x[n]' %s Z",
    "print -v 'x[n]' Z",
    "logout n",
    // A glob or brace expansion may give a name.
    "shift *",
    "shift ?",
    "let {n,1}",
    "printf %d *",
  ];
  assert.deepEqual(
    commands.filter((src) => {
      const { name, words } = commandOf(src);
      return !builtinArgsReadValue(name, words);
    }),
    [],
  );
});

test("builtinArgsReadValue is false for numbers and formats without arithmetic", () => {
  const commands = [
    "shift 2",
    "exit $?",
    'exit "$?"',
    "break",
    "printf '%d items\\n' 3",
    "printf '%s\\n' name",
    "printf '%%d %s' name",
    "printf '%-10s|%.3s|%c|%q|%b' a b c d e",
    "printf -v out '%s' name",
    "print -r name",
    "echo n",
  ];
  assert.deepEqual(
    commands.filter((src) => {
      const { name, words } = commandOf(src);
      return builtinArgsReadValue(name, words);
    }),
    [],
  );
});

test("shellCodeIndex finds the code operand after a -c option", () => {
  const cases: [string, number | undefined][] = [
    ["zsh -c 'rm -f y'", 1],
    ['bash -c "echo hi"', 1],
    ["zsh -lc 'rg foo'", 1],
    ["zsh -c -x 'ls'", 2],
    ["zsh -o pipefail -c 'ls'", 3],
    ["bash -O extglob -c 'ls'", 3],
    ["zsh -co errexit 'ls'", 2],
    ["zsh --emulate sh -c 'ls'", 3],
    ["zsh -c -- 'ls'", 2],
    // The code word itself, or a word that may be `-c` or the code, is not static.
    ['zsh -c "$x"', 1],
    ["zsh $x -c 'ls'", 0],
    ["zsh -o $x -c 'ls'", 1],
    // The first operand is a script file.
    ["zsh evil.sh -c 'ls'", undefined],
    ["zsh script.zsh", undefined],
    ["zsh -x script.zsh", undefined],
    ["zsh -- -c 'ls'", undefined],
    ["zsh -c", undefined],
    ["zsh -oc errexit 'ls'", undefined],
    ["ls -c 'x'", undefined],
  ];
  for (const [src, index] of cases) {
    const { name, words } = commandOf(src);
    assert.equal(shellCodeIndex(name, words), index, src);
  }
});

test("wrapperOperands finds the inner command of an exec-wrapper", () => {
  const cases: [string, number | undefined][] = [
    ["timeout 5 rm -f x", 1],
    ["timeout -s KILL -k 1 5 grep foo", 5],
    ["timeout --signal=KILL 5 grep foo", 2],
    // grep is DURATION.
    ["timeout grep foo", 1],
    ["timeout 5", 1],
    ["timeout --unknown-opt 5 grep foo", undefined],
    ["time grep foo", 0],
    ["/usr/bin/time grep foo", 0],
    ["time -p grep foo", 1],
    ["time -o out grep foo", undefined],
    ["stdbuf -oL grep foo", 1],
    ["stdbuf -i0 -o0 grep foo", 2],
    ["stdbuf -oL timeout 5 grep foo", 1],
    ["command ls", 0],
    ["command -p ls", undefined],
    ["command -v ls", undefined],
    ["command -- -v ls", 1],
    ["command -${v:-p} rm -rf /tmp/x", undefined],
    ["command -$v rm -rf /tmp/x", undefined],
    ["xargs -0 -n1 grep foo", 2],
    ["xargs -I {} cp {} d", 2],
    ["nohup rm -f x", undefined],
    ["uv run basedpyright probe.py", undefined],
    ["grep foo", undefined],
  ];
  for (const [src, inner] of cases) {
    const { name, words } = commandOf(src);
    assert.equal(wrapperOperands(name, words)?.inner, inner, src);
  }
});

test("wrapperOperands with visible finds the inner command of every launcher", () => {
  const cases: [string, number | undefined][] = [
    ["sudo -u bob rm -f x", 2],
    ["sudo -ubob rm -f x", 1],
    ["sudo -- rm -f x", 1],
    ["sudo --frob rm -f x", undefined],
    ["nice -n 5 rm -f x", 2],
    ["nohup rm -f x", 0],
    ["exec rm -f x", 0],
    ["builtin eval 'rm -f x'", 0],
    ["noglob rm -f x", 0],
    ["script -q out ls", 2],
    ["timeout 5 grep foo", 1],
    ["uv run basedpyright probe.py", 1],
    ["uv run --with=evil basedpyright probe.py", 2],
    ["uv run --with x rm -f y", 3],
    ["uv --quiet run -q ls", 3],
    ["uv run --script s.py", undefined],
    ["uv pip list", undefined],
  ];
  for (const [src, inner] of cases) {
    const { name, words } = commandOf(src);
    assert.equal(wrapperOperands(name, words, true)?.inner, inner, src);
  }
});

test("wrapperOperands gives env's assignments and script's code", () => {
  assert.deepEqual(wrapperOperands("env", fixed("-i", "A=1", "B=2", "rm", "-f", "x"), true), { inner: 3, code: false, assignments: [1, 2] });
  for (const src of ["script -c 'ls' out", "script -qc 'ls' out", "script --command 'ls' out"]) {
    const { name, words } = commandOf(src);
    assert.deepEqual(wrapperOperands(name, words, true), { inner: 1, code: true, assignments: [] }, src);
  }
  // -t is not a flag, so -tc is unknown.
  const { name, words } = commandOf("script -tc 'ls' out");
  assert.equal(wrapperOperands(name, words, true), undefined);
});

test("wrapperOperands is undefined for a dynamic word before the inner command", () => {
  for (const src of ["timeout $D grep foo", "stdbuf -o$m grep foo", "timeout -s $s 5 grep foo", "env A=$x rm"]) {
    const { name, words } = commandOf(src);
    assert.equal(wrapperOperands(name, words, true), undefined, src);
  }
  // One word that is never an option.
  const { name, words } = commandOf('timeout "x$d" grep foo');
  assert.equal(wrapperOperands(name, words)?.inner, 1);
  // The inner command and the code may be dynamic: the caller judges them.
  assert.equal(wrapperOperands("timeout", [...fixed("5"), dynamic("$cmd")])?.inner, 1);
});

/** `hostActions` of the single command `src`. */
function actionsOf(src: string) {
  const { name, words } = commandOf(src);
  return hostActions(name, words);
}

/** `actionsOf`, asserted to resolve. */
function resolved(src: string) {
  const actions = actionsOf(src);
  assert.ok(actions, src);
  return actions;
}

test("hostActions replaces a placeholder word with a dynamic path", () => {
  assert.deepEqual(resolved(String.raw`find . -exec rm -f {} \;`), { inner: "'rm' '-f' $__exec_path", words: fixed("."), foreignCwd: false });
});

test("hostActions puts each action on its own line", () => {
  const actions = resolved(String.raw`find . -exec echo {} \; -print -exec wc {} +`);
  assert.equal(actions.inner, "'echo' $__exec_path\n'wc' $__exec_path");
  assert.deepEqual(actions.words, fixed(".", "-print"));
});

test("hostActions ends a find action at + only directly after {}", () => {
  assert.equal(resolved(String.raw`find . -exec sort + -o out {} \;`).inner, "'sort' '+' '-o' 'out' $__exec_path");
  const actions = resolved("find . -exec rm {} + -print");
  assert.equal(actions.inner, "'rm' $__exec_path");
  assert.deepEqual(actions.words, fixed(".", "-print"));
});

test("hostActions single-quotes each action word as delivered", () => {
  assert.equal(resolved("find . -exec grep -n 'a b' {} +").inner, "'grep' '-n' 'a b' $__exec_path");
  assert.equal(resolved(String.raw`find . -exec cat "it's" X=1 \;`).inner, String.raw`'cat' 'it'\''s' 'X=1'`);
  // A delivered `~` is literal; an unquoted one is already home.
  assert.equal(resolved(String.raw`find . -exec zsh '~/x' \;`).inner, "'zsh' '~/x'");
  assert.equal(resolved(String.raw`find . -exec zsh ~/x \;`).inner, `'zsh' '${homedir()}/x'`);
});

test("hostActions appends fd's path to an action without a placeholder", () => {
  assert.equal(resolved("fd -x file").inner, "'file' $__exec_path");
  assert.equal(resolved("fd -x mv {} {.}.bak").inner, "'mv' $__exec_path $__exec_path");
  const actions = resolved(String.raw`fd -x echo \; -H`);
  assert.equal(actions.inner, "'echo' $__exec_path");
  assert.deepEqual(actions.words, fixed("-H"));
  assert.equal(resolved("fd -t f -X wc -l").inner, "'wc' '-l' $__exec_path");
});

test("hostActions makes an option word inside a fd action a word of it", () => {
  assert.equal(resolved("fd -x echo -x rm").inner, "'echo' '-x' 'rm' $__exec_path");
});

test("hostActions marks an action outside the cwd", () => {
  for (const src of [
    String.raw`find . -execdir rm {} \;`,
    String.raw`find . -okdir rm {} \;`,
    "fd --base-directory d -x rm foo",
    "fd --base-directory=d -x rm foo",
    "fd -C d -x rm foo",
    "fd -HC d -x rm foo",
    // The dynamic word may be `--base-directory=d`.
    "fd $x -H -x rm foo",
  ]) {
    assert.equal(resolved(src).foreignCwd, true, src);
  }
});

test("hostActions is undefined when the actions do not resolve", () => {
  for (const src of [
    "find . -name x",
    String.raw`ls -exec rm {} \;`,
    "find . -exec rm {}",
    String.raw`find . -exec \;`,
    "fd -x",
    "fd -x echo $t -x rm {}",
    "fd --exec=echo",
    "fd -Hx echo",
    String.raw`find . -exec cat ';x' -delete -exec cat {} \;`,
    String.raw`find . -exec cat {} +x -delete -exec cat {} \;`,
    "fd --and -x cat -x rm {}",
    String.raw`find -f -exec cat -exec rm {} \;`,
    String.raw`find . -fprintf /dev/null -exec -delete -exec true \;`,
    String.raw`find . $x -exec cat {} \;`,
    "fd -- -x echo",
    "fd -x echo '{{}}'",
    "fd -x echo '{{x}}'",
    String.raw`find . -exec zsh ~u/x \;`,
  ]) {
    assert.equal(actionsOf(src), undefined, src);
  }
});

test("hostActions lets an action follow a self-contained --opt=value", () => {
  assert.equal(resolved("fd --type=f -x cat").inner, "'cat' $__exec_path");
});

test("cdTarget knows the operands that name one directory", () => {
  const home = homedir();
  const cases: [string, string][] = [
    ["cd", home],
    ["cd ~", home],
    ["chdir ~/a", `${home}/a`],
    ["cd /a/../b", "/b"],
    ["cd /a/", "/a"],
    ["cd /", "/"],
    ["cd ./a", "./a"],
    ["pushd ../a", "../a"],
  ];
  for (const [src, dir] of cases) {
    const { name, words } = commandOf(src);
    assert.equal(cdTarget(name as "cd", words), dir, src);
  }
});

test("cdTarget is false for operands it cannot pin", () => {
  for (const src of ["cd -", "cd -P /x", "cd name", "cd ''", "cd ~u", "cd ~+", "cd ~-", "cd ~1", "cd /a /b", "pushd", "cd $d", "cd '~/a'"]) {
    const { name, words } = commandOf(src);
    assert.equal(cdTarget(name as "cd", words), false, src);
  }
});

test("rmOperands splits operands from options", () => {
  assert.deepEqual(rmOperands(fixed("-v", "a", "-", "b")), {
    operands: [
      { path: "a", dynamic: false },
      { path: "-", dynamic: false },
      { path: "b", dynamic: false },
    ],
    recursive: false,
  });
  assert.deepEqual(rmOperands(fixed("--", "-f", "--")).operands, [
    { path: "-f", dynamic: false },
    { path: "--", dynamic: false },
  ]);
});

test("rmOperands marks a dynamic operand, which may also be a recursive option", () => {
  assert.deepEqual(rmOperands([...fixed("a"), dynamic("$x")]), {
    operands: [
      { path: "a", dynamic: false },
      { path: "$x", dynamic: true },
    ],
    recursive: true,
  });
  assert.deepEqual(rmOperands([dynamic("-$x"), ...fixed("a")]).recursive, true);
  assert.deepEqual(rmOperands([...fixed("--"), dynamic("$x")]).recursive, false);
  assert.deepEqual(rmOperands([{ text: '"a$x"', knowledge: "single" }]), { operands: [{ path: '"a$x"', dynamic: true }], recursive: false });
});

test("rmOperands reports a recursive or directory delete", () => {
  for (const opt of ["-r", "-R", "-d", "-fr", "--rec", "--dir"]) assert.equal(rmOperands(fixed(opt, "a")).recursive, true, opt);
  assert.equal(rmOperands(fixed("--force", "a")).recursive, false);
});

test("scriptFileSource gives the script operand of a shell or source", () => {
  const cases: [string, string | undefined][] = [
    ["zsh run.sh -x", "run.sh"],
    ["bash ./run.sh", "./run.sh"],
    ["source ./env.zsh", "./env.zsh"],
    [". d/env.zsh", "d/env.zsh"],
    // A bare name searches $path.
    ["source env.zsh", undefined],
    ["zsh -x run.sh", undefined],
    ["zsh +x run.sh", undefined],
    ["zsh $f", undefined],
    ["zsh", undefined],
    ["ls run.sh", undefined],
  ];
  for (const [src, operand] of cases) {
    const { name, words } = commandOf(src);
    assert.equal(scriptFileSource(name, words), operand, src);
  }
});

test("pythonSource reads CPython's argv rules", () => {
  const cases: [string, string[], ReturnType<typeof pythonSource>][] = [
    ["python3", ["-c", "x"], { kind: "c", word: 1, offset: 0 }],
    ["python3", ["-u", "-X", "dev", "-W", "error", "-c", "x"], { kind: "c", word: 6, offset: 0 }],
    ["python", ["-uc", "x"], { kind: "c", word: 1, offset: 0 }],
    ["python3.12", ["-cprint(1)"], { kind: "c", word: 0, offset: 2 }],
    ["python3", ["-"], { kind: "stdin" }],
    ["python3", [], { kind: "stdin" }],
    ["python3", ["--", "-"], { kind: "stdin" }],
    ["python3", ["-m", "json.tool"], undefined],
    ["python3", ["script.py", "-c", "x"], undefined],
    ["python3", ["--", "script.py"], undefined],
    ["python3", ["-c"], undefined],
    ["python2", ["-c", "x"], undefined],
    ["node", ["-c", "x"], undefined],
  ];
  for (const [name, words, expected] of cases) assert.deepEqual(pythonSource(name, fixed(...words)), expected, `${name} ${words.join(" ")}`);
});

test("ZSH_SPECIAL_PARAMS covers every special parameter of the installed zsh", (t) => {
  if (spawnSync("zsh", ["-fc", "true"]).error) {
    if (process.env.CI) assert.fail("zsh is not on $PATH; the drift test needs it under CI");
    t.skip("zsh is not on $PATH");
    return;
  }
  const generator = join(import.meta.dirname, "zsh-special-params.ts.sh");
  const result = spawnSync(generator, { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const generated = [...result.stdout.matchAll(/^ {2}"([^"]+)",$/gm)].map((m) => m[1]!);
  assert.ok(generated.length > 0);
  assert.deepEqual(
    generated.filter((name) => !ZSH_SPECIAL_PARAMS.has(name)),
    [],
  );
});
