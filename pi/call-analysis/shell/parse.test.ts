import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadZsh, parse } from "./parse.ts";

const parser = await loadZsh(join(import.meta.dirname, "../../dist"));

/** The sources of `sources` that parse (true) or fail (false), whichever `parses` is not. */
function mismatches(sources: string[], parses: boolean): string[] {
  return sources.filter((src) => {
    const result = parse(parser, src);
    if (result.ok) result.tree.delete();
    return result.ok !== parses;
  });
}

test("parse keeps backticks the tree represents", () => {
  assert.deepEqual(
    mismatches(
      [
        "echo `id`",
        "echo $(echo `id`)",
        "echo 'a`b'",
        "echo $'a`b'",
        "echo a\\`b",
        'echo "a\\`b"',
        "echo hi # `x`",
        "cat <<'EOF'\n```lua\n`id`\nEOF",
        "cat << 'EOF'\n```lua\n`id`\nEOF",
        'cat <<"EOF"\n```lua\n`id`\nEOF',
        "cat <<\\EOF\n```lua\n`id`\nEOF",
        "git commit -m \"$(cat <<'EOF'\nfix\n\n```\ncode\n```\nEOF\n)\"",
      ],
      true,
    ),
    [],
  );
});

test("parse refuses a backtick substitution with no node", () => {
  assert.deepEqual(mismatches(["echo `a \\`id\\` b`", "echo `a 'b` c'`", "cat <<EOF\n`id`\nEOF"], false), []);
});

test("parse keeps a line continuation between words and refuses one inside a word", () => {
  assert.deepEqual(mismatches(["cmd a \\\n  --flag", "echo a |\\\ngrep a", "echo a &&\\\necho b"], true), []);
  assert.deepEqual(mismatches(["rm -r\\\nf x", "echo a\\\n  b", "rm \\ \\\n-rf", "a\\|\\\nb"], false), []);
});

test("parse refuses expansions that run code or assign", () => {
  assert.deepEqual(
    mismatches(
      [
        "echo ${(e)x}",
        "echo ${(P)x}",
        "echo ${(#)x}",
        "echo ${(%%)x}",
        "echo ${(l:n:)x}",
        "echo ${(r:n:)x}",
        "echo ${(I:n:)x#a}",
        "echo ${(fe)x}",
        "echo ${~x}",
        "ls $~x",
        "echo d/*(+pwd)",
        "echo *(.+f)",
        "echo *(oe:x:)",
        "echo *(Y$n)",
        "echo ${x::=y}",
        ": ${x:=y}",
        "echo ${x=y}",
        "echo ${(A)x::=y}",
      ],
      false,
    ),
    [],
  );
});

test("parse refuses arithmetic that reads a value", () => {
  assert.deepEqual(
    mismatches(
      [
        "echo $((n))",
        "echo $(($n + 1))",
        "echo $(($1)) $((${1})) $(($@)) $(($*))",
        "echo $(($(cat f)))",
        "echo ${x[$1]}",
        "echo ${x:$n} ${x:0:$n}",
        'echo "${x:1:$n}"',
        "y=([n]=Q)",
        "[[ $1 -eq 1 ]]",
        "echo $[n]",
        "echo ${x[n]}",
        "echo $x[n]",
        'echo "${x[i]:-d}"',
        "echo ${x[n,2]}",
        "x[n]=b",
        "[[ n -eq 1 ]]",
        "[[ 1 -lt $a ]]",
        "[[ -v a[n] ]]",
      ],
      false,
    ),
    [],
  );
});

test("parse keeps arithmetic on numbers, expansion flags with no side effect, and plain defaults", () => {
  assert.deepEqual(
    mismatches(
      [
        "echo $((1 + 2 * 3)) $[4] $(($# - 1)) $(($? + 1))",
        "echo ${x[1]} ${x[-1]} ${x[1,2]} ${#x} ${x:1:2}",
        "y=([2]=a b)",
        "[[ $# -gt 0 ]]",
        "[ n -eq 1 ]",
        "[ -f foo ] && [[ -n $x ]]",
        "echo ${x//[a-z]/} ${x#[ab]}",
        "echo ${(f)x} ${(U)x} ${(@)x} ${(k)x} ${(j:,:)x}",
        "echo ${(@ps:\\t:)x} ${(s:/:)x} ${(j: OR :)x}",
        "echo ${=x} ${#x} ${^x}",
        "echo *(.) *(N) *(.N) *(/) *(om) *(Lk+5)",
        "echo ${x:-y} ${x+y}",
        "[[ -v a[1] ]]",
        "c=${x//[^)]}",
      ],
      true,
    ),
    [],
  );
});

test("parse refuses a redirect glued to a glob or brace", () => {
  assert.deepEqual(mismatches(["echo a >{a,b}", "ls >x*", "ls >f?", "ls >[ab]", "ls >>{a,b}", "echo a &>x*"], false), []);
  assert.deepEqual(
    mismatches(["echo *>f", "echo x*>>f", "echo {a,b}>f", "echo a>x*", "echo a&>x*", "echo a>~/.z{shrc,shenv}", "export a >x*", "local >x*", "x=1 >x*"], false),
    [],
  );
  assert.deepEqual(mismatches(["cat <(ls)", "echo '>x*'", "echo \\>x*", "ls f<1-5>", "echo '<'*"], true), []);
  const result = parse(parser, "echo é >x*");
  assert.deepEqual(result.ok ? undefined : [result.unknown.code, result.unknown.range], ["redirect", [8, 11]]);
});

test("parse refuses a syntax error with its range in bytes", () => {
  const result = parse(parser, "echo é; ls )");
  assert.deepEqual(result.ok ? undefined : [result.unknown.code, result.unknown.range], ["unparsed", [12, 13]]);
});

test("parse refuses a parse past its timeout", () => {
  const result = parse(parser, "echo a\n".repeat(20_000), 0);
  assert.deepEqual(result.ok ? undefined : result.unknown.detail, "the parse timed out");
});
