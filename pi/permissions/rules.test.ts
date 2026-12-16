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

test("the bundled rules approve read-only git subcommands, and ask on the forms that change refs or worktrees or run a program", () => {
  const cases: [string, string][] = [
    ["git worktree list --porcelain", "read_only"],
    ["git for-each-ref refs/worktree", "read_only"],
    ["git show-ref --heads", "read_only"],
    ["git rev-list --count HEAD", "read_only"],
    ["git merge-base HEAD main", "read_only"],
    ["git describe --tags", "read_only"],
    ["git name-rev HEAD", "read_only"],
    ["git shortlog -sn", "read_only"],
    ["git ls-remote origin main", "read_only"],
    ["git count-objects -v", "read_only"],
    ["git diff-tree -r HEAD", "read_only"],
    ["git check-attr -a f", "read_only"],
    ["git var GIT_EDITOR", "read_only"],
    ["git cherry main", "read_only"],
    ["git range-diff a...b", "read_only"],
    ["git stash show -p", "read_only"],
    ["git reflog -n 5", "read_only"],
    ["git worktree add ../w", "prompt"],
    ["git worktree remove ../w", "prompt"],
    ["git reflog expire --all", "prompt"],
    ["git reflog delete HEAD@{1}", "prompt"],
    ["git reflog write HEAD a b m", "prompt"],
    ["git grep -Ovim x", "prompt"],
    ["git grep --open-files-in-pager=vim x", "prompt"],
    ["git ls-remote --upload-pack=prog origin", "prompt"],
    ["git ls-remote --exec=prog origin", "prompt"],
    ["git ls-remote --exec prog origin", "prompt"],
  ];
  for (const [src, expected] of cases) assert.equal(outcome(src), expected, src);
});

test("the bundled rules approve read-only commands, and not the forms that change the system or run a program", () => {
  const cases: [string, string][] = [
    ["test -f x", "read_only"],
    ["env", "read_only"],
    ["env -uHOME", "read_only"],
    ["env -u HOME", "prompt"],
    ["env $x", "prompt"],
    ["env FOO=1 cmd", "prompt"],
    ["env cmd", "prompt"],
    ["env -S'cmd x'", "prompt"],
    ["env --split-string=cmd", "prompt"],
    ["rg --pre=prog x", "prompt"],
    ["rg --hostname-bin=prog x", "prompt"],
    ["rg -n x", "read_only"],
    ["file -C -m magic", "prompt"],
    ["man -P prog ls", "prompt"],
    ["man --html=prog ls", "prompt"],
    ["man ls", "read_only"],
    ["bat --pager=prog f", "prompt"],
    ["bat cache --build", "prompt"],
    ["bat --generate-config-file", "prompt"],
    ["bat f", "read_only"],
    ["vale sync", "prompt"],
    ["vale README.md", "read_only"],
    ["xq -i . f.xml", "prompt"],
    ["xmllint --shell f.xml", "prompt"],
    ["tree -R -L 2 -H . -o x.html", "prompt"],
    ["actionlint -shellcheck=prog", "prompt"],
    ["actionlint --pyflakes=prog", "prompt"],
    ["actionlint", "read_only"],
    ["journalctl --vacuum-time=1d", "prompt"],
    ["journalctl -u x", "read_only"],
    ["dmesg -c", "prompt"],
    ["dmesg -C", "prompt"],
    ["sysctl -w a.b=1", "prompt"],
    ["sysctl a.b=1", "prompt"],
    ["sysctl -p", "prompt"],
    ["sysctl -a", "read_only"],
    ["hostname new", "prompt"],
    ["hostname -F f", "prompt"],
    ["hostname -s", "read_only"],
    ["mount /dev/x /mnt", "prompt"],
    ["mount -a", "prompt"],
    ["mount", "read_only"],
    ["timedatectl set-timezone UTC", "prompt"],
    ["timedatectl", "read_only"],
    ["timedatectl $x", "prompt"],
    ["timedatectl status", "read_only"],
    ["localectl set-locale LANG=C", "prompt"],
    ["localectl list-keymaps", "read_only"],
    ["loginctl terminate-session 1", "prompt"],
    ["loginctl enable-linger", "prompt"],
    ["loginctl list-sessions", "read_only"],
    ["loginctl session-status", "read_only"],
    ["loginctl", "read_only"],
    ["loginctl $v", "prompt"],
    ["conda env remove -n x", "prompt"],
    ["conda env export -f env.yml", "prompt"],
    ["conda env export", "read_only"],
    ["conda env list", "read_only"],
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

test("git commit has no ask rule, so the classifier verdict decides it; a leading -c asks", () => {
  assert.equal(gates("git commit -m x"), "- - -");
  assert.equal(gates("git -c core.hooksPath=h commit -m x"), "- every -");
});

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

test("the bundled sed rules withhold the allow on a script that may hold a command that writes or runs code", () => {
  const cases: [string, string][] = [
    ["sed -n 1,10p f", "read_only"],
    ["sed s/foo/bar/ notes.txt", "read_only"],
    ["sed '/^#/d' f", "read_only"],
    ["sed 'w out' f", "prompt"],
    ["sed 'W out' f", "prompt"],
    ["sed -n 's/a/b/w /tmp/out' f", "prompt"],
    ["sed '1e touch x' f", "prompt"],
    ["sed 's/a/b/e' f", "prompt"],
    ["sed 's/hello/x/' f", "prompt"],
    ["sed -e s/a/b/ f", "prompt"],
    ["sed --expression=s/a/b/ f", "prompt"],
    ["sed -f s.sed f", "prompt"],
    ["sed --sandbox '1e touch x' f", "read_only"],
    ["sed --sandbox -f s.sed f", "read_only"],
    ["sed --sandbox -i s/a/b/ f", "prompt"],
    ["gsed 'w out' f", "prompt"],
    ["gsed --sandbox 'w out' f", "read_only"],
  ];
  for (const [src, expected] of cases) assert.equal(outcome(src), expected, src);
});

test("the bundled sed rule names the files an in-place edit writes in either flavour (GNU, BSD)", () => {
  const cases: [string, string[]][] = [
    ["sed -i s/a/b/ f g", ["f", "g"]],
    ["sed -i.bak s/a/b/ f", ["f"]],
    ["sed -in s/a/b/ f", ["f"]],
    ["sed --in-place s/a/b/ f", ["f"]],
    ["sed -i '' s/a/b/ f", ["f"]],
    ["sed -i .bak s/a/b/ f", ["f"]],
    ["sed -ni '' 1p f", ["f"]],
    ["sed -I '' s/a/b/ f", ["f"]],
    ["sed -I bak s/a/b/ f", ["f"]],
    ["sed -i -e s/a/b/ f", ["f"]],
    ["sed -i '' -e s/a/b/ f", ["f"]],
    ["sed -n 1p f", []],
  ];
  for (const [src, expected] of cases) {
    assert.deepEqual(
      classify(leafOf(src), rules).effects.map((e) => e.target?.value),
      expected,
      src,
    );
  }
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
    ["sed --sandbox -es/I/x/ f", "read_only"],
    ["sed --sandbox -es/i/x/ f", "read_only"],
    ["sed -n 1p f", "read_only"],
    ["sed -l 5 -n 1p f", "read_only"],
    ["gsed -n 1p f", "read_only"],
    ["gsed -i s/a/b/ f", "prompt"],
    ["gsed --in-place=.bak s/a/b/ f", "prompt"],
    ["sort -k2 f", "read_only"],
  ];
  for (const [src, expected] of cases) assert.equal(outcome(src), expected, src);
});
