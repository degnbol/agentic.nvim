import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadZsh, parse } from "./parse.ts";
import { deliver, type Env, type Word } from "./words.ts";

const parser = await loadZsh(join(import.meta.dirname, "../../dist"));

/** The words `deliver` gives for the arguments of `echo <args>`. */
function argumentWords(args: string, env: Env = new Map(), arithmeticStatic = false): (Word | undefined)[] {
  const result = parse(parser, `echo ${args}`);
  assert.ok(result.ok, args);
  const command = result.tree.rootNode.descendantsOfType("command")[0]!;
  const words = command.childrenForFieldName("argument").map((n) => deliver(n, env, arithmeticStatic));
  result.tree.delete();
  return words;
}

const fixed = (text: string): Word => ({ text, knowledge: "static" });

test("deliver removes quotes as zsh does", () => {
  assert.deepEqual(argumentWords(String.raw`rm "rm" 'r m' \-exec gr"e"p "a\$" "$" "a\"b" "a\qb" "a\`b"`), [
    fixed("rm"),
    fixed("rm"),
    fixed("r m"),
    fixed("-exec"),
    fixed("grep"),
    fixed("a$"),
    fixed("$"),
    fixed('a"b'),
    fixed(String.raw`a\qb`),
    fixed("a`b"),
  ]);
  assert.deepEqual(argumentWords('"a\\\nb"'), [fixed("ab")]);
});

test("deliver decodes ANSI-C strings and gives no word for an unknown escape or a NUL", () => {
  assert.deepEqual(argumentWords(String.raw`$'a\tb' -del$'ete' $'\x41\101\e'`), [fixed("a\tb"), fixed("-delete"), fixed("AA\x1b")]);
  assert.deepEqual(argumentWords(String.raw`$'\q' -x$'\q' $'\0'`), [undefined, undefined, undefined]);
});

test("deliver marks words with runtime values dynamic", () => {
  const dynamic = argumentWords('$x ${x} *.js $d/x -ex"$x"c "pre$(ls)" $(ls) <(ls) $((1)) "$((2))p" {a,b} "$@"');
  assert.deepEqual(
    dynamic.map((w) => w?.knowledge),
    Array(12).fill("dynamic"),
  );
  assert.equal(dynamic[0]!.text, "$x");
});

test("deliver reads arithmetic as static where asked", () => {
  assert.deepEqual(
    argumentWords('$((40)) "$((40))p" -$((5))', new Map(), true).map((w) => w?.knowledge),
    ["static", "static", "static"],
  );
  assert.equal(argumentWords('"$((1))$x"', new Map(), true)[0]!.knowledge, "dynamic");
});

test("deliver resolves known variables and safe concatenations", () => {
  const env: Env = new Map([
    ["f", "/safe"],
    ["base", "-o"],
  ]);
  assert.deepEqual(argumentWords('$f ${f} "$f" "${f}" $f/x $base/x $g "$f/x" $f[1] $f/*.js', env), [
    fixed("/safe"),
    fixed("/safe"),
    fixed("/safe"),
    fixed("/safe"),
    fixed("/safe/x"),
    fixed("-o/x"),
    { text: "$g", knowledge: "dynamic" },
    { text: '"$f/x"', knowledge: "dynamic" },
    { text: "$f[1]", knowledge: "dynamic" },
    { text: "$f/*.js", knowledge: "dynamic" },
  ]);
});

test("deliver gives one word that is not an option for a quoted plain expansion after text", () => {
  assert.deepEqual(
    argumentWords('"https://h/$p" "u/${r}x" "$p" "-$p" "\\\n-$p" "a${=x}" "a$x[1]" "a$1" "a${x:-b}" "a$(ls)"').map((w) => w?.knowledge),
    ["single", "single", "dynamic", "dynamic", "dynamic", "dynamic", "dynamic", "dynamic", "dynamic", "dynamic"],
  );
});

test("deliver expands a leading ~ of an unquoted word and marks other tilde and = forms dynamic", () => {
  const home = homedir();
  assert.deepEqual(argumentWords("~ ~/x ~/x\"y\" '~/x' \\~/x a~/x \"a\"~/x"), [
    fixed(home),
    fixed(`${home}/x`),
    fixed(`${home}/xy`),
    fixed("~/x"),
    fixed("~/x"),
    fixed("a~/x"),
    fixed("a~/x"),
  ]);
  assert.deepEqual(
    argumentWords("~+/x ~-/y ~1/z ~root/w =ls =ls/x '=ls' \\=ls a=b").map((w) => w?.knowledge),
    ["dynamic", "dynamic", "dynamic", "dynamic", "dynamic", "dynamic", "static", "static", "static"],
  );
});
