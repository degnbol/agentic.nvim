import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { allowKind, classify } from "./rules/classify.ts";
import { rulesFrom } from "./rules/load.ts";
import { loadZsh, parse } from "./shell/parse.ts";
import { deliver, type Leaf } from "./shell/words.ts";

const parser = await loadZsh(join(import.meta.dirname, "../dist"));
const rules = rulesFrom(JSON.parse(readFileSync(join(import.meta.dirname, "rules.json"), "utf8")));

/** The leaf of a one-command source. */
function leafOf(src: string): Leaf {
  const result = parse(parser, src);
  assert.ok(result.ok, src);
  const command = result.tree.rootNode.descendantsOfType("command")[0]!;
  const env = new Map<string, string>();
  const leaf = {
    name: deliver(command.childForFieldName("name")!.namedChild(0)!, env)!.text,
    words: command.childrenForFieldName("argument").map((n) => deliver(n, env, true)!),
  };
  result.tree.delete();
  return leaf;
}

/** `reject`, `prompt` or the allow kind of a command at the read_only tier. */
function outcome(src: string): string {
  const c = classify(leafOf(src), rules);
  if (c.deny === "every") return "reject";
  return allowKind(c, "read_only") ?? "prompt";
}

test("the bundled rules gate mlr's code channels", () => {
  const cases: [string, string][] = [
    ["mlr --prepipe 'touch y; cat' cat x.tsv", "prompt"],
    ["mlr --prepipex 'touch y' cat x.tsv", "prompt"],
    ["mlr -s args cat x.tsv", "prompt"],
    ["mlr --load s.mlr put '$y=1' x.tsv", "prompt"],
    ["mlr put -f s.mlr x.tsv", "prompt"],
    ["mlr -t filter -f s.mlr x.tsv", "prompt"],
    ["mlr -t cat then put -f s.mlr x.tsv", "prompt"],
    ["mlr -t put -s n=1 '$b=@n' x.tsv", "prompt"],
    ["mlr -t cat then tee t.tsv x.tsv", "prompt"],
    ["mlr -t cat + split -n 1 x.tsv", "prompt"],
    ["mlr -n put 'end{print system(\"touch x\")}'", "prompt"],
    ["mlr -n put 'end{print | \"sh\", \"x\"}'", "prompt"],
    ["mlr -t sort -nr a x.tsv", "read_only"],
    ["mlr -t sort -f a x.tsv", "read_only"],
    ["mlr -t cat then sort -f a x.tsv", "read_only"],
    ["mlr --prepipe-gunzip -t cat x.tsv.gz", "read_only"],
  ];
  for (const [src, expected] of cases) assert.equal(outcome(src), expected, src);
});

test("the bundled rules gate ImageMagick's msl: and @ inputs", () => {
  const cases: [string, string][] = [
    ["magick identify -verbose MSL:s.msl", "prompt"],
    ["identify @list.txt", "prompt"],
    ["identify -format '%[mean]' msl:s.msl", "prompt"],
    ["magick identify -verbose a.png", "read_only"],
    ["identify a.png b.jpg", "read_only"],
  ];
  for (const [src, expected] of cases) assert.equal(outcome(src), expected, src);
});

test("the bundled rules read tar's old-style bundle", () => {
  const cases: [string, string][] = [
    ["tar tfI x.tar prog", "prompt"],
    ["tar fI x.tar prog -t", "prompt"],
    ["tar xf a.tar", "prompt"],
    ["tar tzf x.tar", "read_only"],
    ["tar -tf x.tar", "read_only"],
    ["tar -tvf x.tar", "read_only"],
    ["bsdtar tfI x.tar prog", "prompt"],
    ["bsdtar tf x.tar", "read_only"],
  ];
  for (const [src, expected] of cases) assert.equal(outcome(src), expected, src);
});

test("the bundled deny gates reject only when every parse matches", () => {
  const cases: [string, string][] = [
    ["rm -rf x", "reject"],
    ["rm -f x", "reject"],
    ["rm -r -- -f", "prompt"],
    ["find . -delete", "reject"],
    ["find . -name x -delete", "reject"],
    ["date -s 12:00", "reject"],
  ];
  for (const [src, expected] of cases) assert.equal(outcome(src), expected, src);
});

/**
 * The gates of a command under the bundled rules.
 *
 * @param src One simple command.
 *
 * @returns The deny and ask holding (`every`, `some`, or `-`) and the allow
 *          kind at the read_only tier (or `-`), space-separated.
 */
function gates(src: string): string {
  const c = classify(leafOf(src), rules);
  return [c.deny, c.ask, allowKind(c, "read_only")].map((x) => x ?? "-").join(" ");
}

test("the bundled awk rules ask on code from options, and withhold the allow on a | or system that may be in the program", () => {
  const cases: [string, string][] = [
    ["awk -e'BEGIN{system(\"x\")}'", "- every -"],
    ["awk --source='BEGIN{system(\"x\")}'", "- every -"],
    ["awk -E prog.awk f", "- every -"],
    ["awk --exec=prog.awk f", "- every -"],
    ["awk -f prog.awk f", "- every -"],
    ["awk -i lib.awk '{print}' f", "- every -"],
    ["awk -p '{print}' f", "- every -"],
    ["awk -oout.awk '{print}' f", "- every -"],
    ["awk --dump-variables '{print}' f", "- every -"],
    ["awk -f stats.awk /var/log/system.log", "- every -"],
    ["awk '{system(\"x\")}' f", "- - -"],
    ["awk -v x=1 '{system(\"x\")}' f", "- - -"],
    ["awk '/filesystem/' f", "- - -"],
    ["awk -F, '{print $1}' systems.csv", "- - -"],
    ["awk '{print | \"sh\"}' f", "- - -"],
    ["awk '/a|b/' f", "- - -"],
    ["awk -v x=1 '{print | \"sh\"}' f", "- - -"],
    ["awk -F '|' '{print $1}' f", "- - -"],
    ["awk -v x=system '{print x}' f", "- - -"],
    ["awk -F'|' '{print $1}' f", "- - read_only"],
    ["awk '{print}' 'a|b.txt' system.log", "- - read_only"],
    ["awk -F, '{print $1}' f.csv", "- - read_only"],
    ["awk '$1 > 3' f", "- - read_only"],
  ];
  for (const [src, expected] of cases) assert.equal(gates(src), expected, src);
});

test("the bundled mlr rules ask on the verbs that write files, and withhold the allow on DSL text or a DSL file that may write or run code", () => {
  const cases: [string, string][] = [
    ["mlr -t cat then tee t.tsv x.tsv", "- every -"],
    ["mlr -t cat + split -n 1 x.tsv", "- every -"],
    ["mlr -n put 'end{print system(\"touch x\")}'", "- - -"],
    ["mlr -n put 'end{print | \"sh\", \"x\"}'", "- - -"],
    ["mlr -t put '$y = $filesystem' x.tsv", "- - -"],
    ["mlr -t put -f s.mlr x.tsv", "- - -"],
    ["mlr -t filter '$a == 1' then cut -f a x.tsv", "- - -"],
    ["mlr -t sort -nr a x.tsv", "- - read_only"],
  ];
  for (const [src, expected] of cases) assert.equal(gates(src), expected, src);
});

test("the bundled rules ask on options that edit in place or run a program in either flavour (GNU, BSD)", () => {
  const cases: [string, string][] = [
    ["sed -I '' s/a/b/ f", "prompt"],
    ["sed -nI x f", "prompt"],
    ["/usr/bin/sed -I '' s/a/b/ f", "prompt"],
    ["sed -li s/a/b/ f", "prompt"],
    ["sed -nlI x f", "prompt"],
    ["sed --in s/a/b/ f", "prompt"],
    ["sed -I .bak s/a/b/ f", "prompt"],
    ["sed -i s/a/b/ f", "prompt"],
    ["sort --compress-program=gzip f", "prompt"],
    ["sort --com gzip f", "prompt"],
    ["sed -es/I/x/ f", "read_only"],
    ["sed -es/i/x/ f", "read_only"],
    ["sed -n 1p f", "read_only"],
    ["sed -l 5 -n 1p f", "read_only"],
    ["sort -k2 f", "read_only"],
  ];
  for (const [src, expected] of cases) assert.equal(outcome(src), expected, src);
});
