import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadZsh, parse } from "../shell/parse.ts";
import { deliver, type Leaf } from "../shell/words.ts";
import { classify, patternHolds } from "./classify.ts";
import { commandsFrom } from "./load.ts";

const parser = await loadZsh(join(import.meta.dirname, "../../dist"));
const commands = commandsFrom(JSON.parse(readFileSync(join(import.meta.dirname, "commands.json"), "utf8")));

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

/** The deny forms of the permission check (`rm -f`, `find -delete`), which the bundled arity must read. */
const DENY_FORMS: Record<string, string[]> = { rm: ["f", "force"], find: ["delete"] };

/**
 * A command under the bundled data: `deny-every` or `deny-some` for a deny
 * form, else `known` or `unknown`, then each distinct effect as
 * `kind[/mode][?][:target]` (`?`: possible).
 */
function outcome(src: string): string {
  const leaf = leafOf(src);
  const deny = Object.hasOwn(DENY_FORMS, leaf.name) ? patternHolds(leaf, { options: DENY_FORMS[leaf.name]! }, commands) : undefined;
  if (deny) return `deny-${deny}`;
  const c = classify(leaf, commands);
  const effects = c.effects.map((e) => `${e.kind}${e.mode ? `/${e.mode}` : ""}${e.possible ? "?" : ""}${e.target ? `:${e.target.value}` : ""}`);
  return [c.known ? "known" : "unknown", ...new Set(effects)].join(" ");
}

const check = (cases: [string, string][]) => {
  for (const [src, expected] of cases) assert.equal(outcome(src), expected, src);
};

test("git push is known and sends; git status is pure; perl -e is unknown", () => {
  check([
    ["git push origin main", "known net/send"],
    ["git status", "known"],
    ["perl -e 1", "unknown"],
    ["git commit -m x", "unknown"],
    ["git -c core.hooksPath=h commit -m x", "known run"],
  ]);
});

test("mlr's code channels run code, its file verbs write, and DSL text that may write or run code is unknown", () => {
  check([
    ["mlr --prepipe 'touch y; cat' cat x.tsv", "known run"],
    ["mlr --prepipex 'touch y' cat x.tsv", "known run"],
    ["mlr -s args cat x.tsv", "known run"],
    ["mlr --load s.mlr put '$y=1' x.tsv", "known run"],
    ["mlr put -f s.mlr x.tsv", "unknown"],
    ["mlr -t cat then put -f s.mlr x.tsv", "unknown"],
    ["mlr -t put -s n=1 '$b=@n' x.tsv", "known run?"],
    ["mlr -t cat then tee t.tsv x.tsv", "known write/truncate"],
    ["mlr -t cat + split -n 1 x.tsv", "known write/truncate"],
    ["mlr -I sort -f a x.tsv", "known write/modify"],
    ["mlr -n put 'end{print system(\"touch x\")}'", "unknown"],
    ["mlr -n put 'end{print | \"sh\", \"x\"}'", "unknown"],
    ["mlr -t put '$y = $filesystem' x.tsv", "unknown"],
    ["mlr -t sort -nr a x.tsv", "known"],
    ["mlr -t cat then sort -f a x.tsv", "known"],
    ["mlr --prepipe-gunzip -t cat x.tsv.gz", "known"],
  ]);
});

test("ImageMagick's msl: and @ inputs run code", () => {
  check([
    ["magick identify -verbose MSL:s.msl", "known run?"],
    ["identify @list.txt", "known run"],
    ["identify a.png b.jpg", "known"],
  ]);
});

test("tar's old-style bundle: create and extract write, I and F run code", () => {
  check([
    ["tar tfI x.tar prog", "known run"],
    ["tar fI x.tar prog -t", "known run"],
    ["tar xf a.tar", "known write/modify"],
    ["tar tzf x.tar", "known"],
    ["tar -tvf x.tar", "known"],
    ["bsdtar tfI x.tar prog", "known run"],
    ["bsdtar tf x.tar", "known"],
  ]);
});

test("git's read-only subcommands are pure; the forms that change refs or worktrees write, and a pager or upload program runs", () => {
  check([
    ["git worktree list --porcelain", "known"],
    ["git rev-list --count HEAD", "known"],
    ["git ls-remote origin main", "known"],
    ["git reflog -n 5", "known"],
    ["git worktree add ../w", "unknown"],
    ["git reflog expire --all", "known write/delete"],
    ["git reflog write HEAD a b m", "known write/modify"],
    ["git branch foo", "known write/modify"],
    ["git reset --hard", "known write/modify"],
    ["git grep -Ovim x", "known run"],
    ["git ls-remote --exec prog origin", "known run"],
    ["git log --output=out.txt", "known write/truncate:out.txt"],
  ]);
});

test("each converted ask gate gives its kind", () => {
  check([
    ["rg --pre=prog x", "known run read"],
    ["file -C -m magic", "known write/truncate"],
    ["man --html=prog ls", "known run"],
    ["bat --pager=prog f", "known run read:f"],
    ["bat cache --build", "known write/modify"],
    ["vale sync", "known write/modify"],
    ["xq -i . f.xml", "known write/modify"],
    ["xmllint --shell f.xml", "known run"],
    ["tree -R -L 2 -H . -o x.html", "known write/modify write/truncate:x.html"],
    ["actionlint --pyflakes=prog", "known run"],
    ["journalctl --vacuum-time=1d", "known sys"],
    ["dmesg -C", "known sys"],
    ["sysctl a.b=1", "known sys"],
    ["hostname new", "known sys"],
    ["mount -a", "known sys"],
    ["date -s 12:00", "known sys"],
    ["awk -f prog.awk f", "known run read:f"],
    ["awk -p '{print}' f", "known write/truncate read"],
    ["xxd a.bin out.hex", "known write/truncate:out.hex read:a.bin"],
    ["luac -o out.luac a.lua", "known write/truncate:out.luac"],
    ["gh issue create -t x", "known net/send"],
    ["http POST example.com", "known net/send net/get"],
  ]);
});

test("formatters format their operands; a fix that changes meaning modifies; cache and output writers write", () => {
  check([
    ["black .", "known write/format:."],
    ["cargo fmt", "known write/format"],
    ["ruff format f.py", "known write/format:f.py"],
    ["prettier --write a.js", "known write/format"],
    ["ruff check --fix f.py", "known write/modify"],
    ["ruff check f.py", "known"],
    ["mypy src", "known write/modify"],
    ["mktemp", "known write/truncate"],
    ["typst compile a.typ", "known write/truncate"],
    ["typst compile a.typ out.pdf", "known write/truncate:out.pdf"],
  ]);
});

test("file readers read their operands; curl and wget get their URLs", () => {
  check([
    ["cat a b", "known read:a read:b"],
    ["wc -l f", "known read:f"],
    ["grep -n -A 3 x a b", "known read:a read:b"],
    ["grep -r x src", "known read:src"],
    ["grep -e x -e y a", "known read:a"],
    ["grep -f pats a", "known read:a read:pats"],
    ["grep x", "known"],
    ["rg -n -g '*.ts' x src a.ts", "known read:src read:a.ts"],
    ["rg -r y x a", "known read:a"],
    ["rg --files src", "known read:src"],
    ["rg --pre=prog x a", "known run read:a"],
    ["sed -n 1p f", "known read:f"],
    ["sed -n -e 1p f g", "unknown read:f read:g"],
    ["awk '{print $1}' f", "known read:f"],
    ["awk -F , -v n=1 '{print}' f x=1", "known read:f"],
    ["jq -r .a f.json", "known read:f.json"],
    ["jq --unbuffered . f.json", "known read:f.json"],
    ["jq --arg a b .a f.json", "known read"],
    ["jq --rawfile v key -n '$v'", "known read"],
    ["jq -f prog.jq data.json", "known read:data.json read:prog.jq"],
    ["diff -u a b", "known read:a read:b"],
    ["diff -up a b", "known read:a read:b"],
    ["diff -L x -L y -W 80 -y a b", "known read:a read:b"],
    ["diff --from-file=a b c", "known read:b read:c read:a"],
    ["grep --color x f", "known read:f"],
    ["grep -r x", "known read"],
    ["rg -p -d 2 x f", "known read:f"],
    ["rg --ignore-file ign x f", "known read:f read:ign"],
    ["rg x", "known read"],
    ["rg --files", "known read"],
    ["sed -l 5 -n 1p f", "known read:f"],
    ["gsed -n 1p f", "known read:f"],
    ["awk -E prog f", "known run read:f"],
    ["sort -k 2 -t , f", "known read:f"],
    ["sort -o out f", "known write/truncate:out read:f"],
    ["sort --files0-from=list", "known read"],
    ["shasum -a 256 f", "known read:f"],
    ["shasum -c sums", "known read:sums read"],
    ["md5sum f", "known read:f"],
    ["sha256sum --tag f", "known read:f"],
    ["md5 f", "known read:f"],
    ["cksum f", "known read:f"],
    ["cmp a b", "known read:a read:b"],
    ["tac f", "known read:f"],
    ["cut -d , -f 2 a b", "known read:a read:b"],
    ["cut -f2 -w f", "known read:f"],
    ["paste -d , a b", "known read:a read:b"],
    ["comm -12 a b", "known read:a read:b"],
    ["nl -b a -w 3 f", "known read:f"],
    ["od -A x -t x1 f", "known read:f"],
    ["od -c f +10", "known read:f"],
    ["hexdump -C -n 64 f", "known read:f"],
    ["hexdump -f fmt f", "known read:f read:fmt"],
    ["strings -n 8 f", "known read:f"],
    ["strings -8 f", "known read:f"],
    ["strings -arch arm64 f", "known read:f"],
    ["column -t -s , f", "known read:f"],
    ["base64 f", "known read:f"],
    ["base32 -w 0 f", "known read:f"],
    ["basenc --base64 f", "known read:f"],
    ["xxd -ps -c 32 f", "known read:f"],
    ["xxd -r h out", "known write/modify:out read:h"],
    ["od --endian big f", "known read:f"],
    ["gzcat -d f.gz", "known read:f.gz"],
    ["xzcat -d f.xz", "known read:f.xz"],
    ["base64 -i in -o -", "known read read:in"],
    ["zgrep -n x a.gz", "known read:a.gz"],
    ["zless f.gz", "known read:f.gz"],
    ["gzcat a.gz b.gz", "known read:a.gz read:b.gz"],
    ["gzcat -S .z f.z", "known read:f.z"],
    ["bzcat -s f.bz2", "known read:f.bz2"],
    ["xzcat -T 2 f.xz", "known read:f.xz"],
    ["xzcat --files=list", "known read:list read"],
    ["lz4cat -D dict a.lz4 b.lz4", "known read:a.lz4 read:b.lz4 read:dict"],
    ["lz4cat -B a.lz4", "known read:a.lz4"],
    ["zstdcat -D dict f.zst", "known read:f.zst read:dict"],
    ["zstdcat --patch-from=ref f.zst", "known read:f.zst read:ref"],
    ["zstdcat -o out f.zst", "known write/truncate:out read:f.zst"],
    ["zstdcat --output-dir-flat d f.zst", "unknown read:f.zst"],
    ["defaults read /p/a.plist", "known read:/p/a.plist"],
    ["defaults read /p/a", "known read"],
    ["defaults read sub/a.plist", "known read"],
    ["defaults read ./a.plist", "known read"],
    ["defaults -currentHost read -app TextEdit", "known read"],
    ["defaults read com.apple.dock autohide", "known read"],
    ["curl https://example.com/x", "known net/get:https://example.com/x"],
    ["curl -d a https://x.org", "unknown net/get net/send"],
    ["wget -O - https://example.com", "known net/get:https://example.com"],
  ]);
});

test("rm deletes its literal operands, and a recursive or trailing-slash target is unknown; rm -f and find -delete are fixed denies", () => {
  check([
    ["rm a b", "known write/delete:a write/delete:b"],
    ["rm -r d", "known write/delete"],
    ["rm d/", "known write/delete"],
    ["rm -rf x", "deny-every"],
    ["rm -r -- -f", "deny-some"],
    ["find . -name x -delete", "deny-every"],
  ]);
});

test("in-place editors modify their files in either flavour (GNU, BSD); their other calls stay unknown when the script may write or run code", () => {
  check([
    ["sed -i s/a/b/ f g", "unknown write/modify:f write/modify:g"],
    ["sed -i '' s/a/b/ f", "unknown write/modify:f"],
    ["sed -i .bak s/a/b/ f", "unknown write/modify:f"],
    ["sed -I bak s/a/b/ f", "unknown write/modify:f"],
    ["sed -i '' -e s/a/b/ f", "unknown write/modify:f"],
    ["sed --in s/a/b/ f", "unknown write/modify? read"],
    ["gsed --in-place=.bak s/a/b/ f", "unknown write/modify:f"],
    ["sed -n 1p f", "known read:f"],
    ["sed 'w out' f", "unknown read:f"],
    ["sed --sandbox 'w out' f", "known read:f"],
    ["tee a b", "known write/truncate:a write/truncate:b"],
    ["tee -a a", "known write/append:a"],
    ["perl -pi -e s/a/b/ f", "unknown write/modify:f"],
  ]);
  const inPlace = (src: string) => classify(leafOf(src), commands).effects.every((e) => e.inPlace === true);
  assert.deepEqual([inPlace("sed -i s/a/b/ f"), inPlace("perl -pi -e s/a/b/ f"), inPlace("tee a")], [true, true, false]);
  const fromInput = (src: string) => classify(leafOf(src), commands).effects.every((e) => e.fromInput === true);
  assert.deepEqual([fromInput("tee a"), fromInput("tee -a a"), fromInput("sed -i s/a/b/ f")], [true, true, false]);
});

test("env and the system tools know only the forms that change nothing", () => {
  check([
    ["env -uHOME", "known"],
    ["env -u HOME", "unknown"],
    ["env cmd", "unknown"],
    ["timedatectl status", "known"],
    ["timedatectl set-timezone UTC", "unknown"],
    ["loginctl $v", "unknown"],
    ["conda env export -f env.yml", "unknown"],
    ["conda env list", "known"],
  ]);
});
