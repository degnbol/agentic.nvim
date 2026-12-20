import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type Analyser, createAnalyser } from "../call-analysis/index.ts";
import { makeRepo } from "../test/git-fixture.ts";
import { bashScope } from "./bash-scope.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "bash-scope-")));
after(() => rmSync(tmp, { recursive: true }));
const root = join(tmp, "repo");
makeRepo(root, { ".gitignore": "build/\n", "sub/a.txt": "a\n" });
mkdirSync(join(root, "build"));
symlinkSync("sub/a.txt", join(root, "link"));
const other = join(tmp, "other");
makeRepo(other, { "o.txt": "o\n" });
const outside = join(tmp, "outside");
mkdirSync(outside);
writeFileSync(join(outside, "f.txt"), "f\n");
execFileSync("mkfifo", [join(tmp, "fifo")]);

let analyser: Analyser;
before(async () => {
  analyser = await createAnalyser({ distDir: join(import.meta.dirname, "../dist"), shellPath: "/bin/zsh" });
});

/** The scope of a command in `cwd`, with the codes of its unknown items. */
async function scopeOf(command: string, cwd = root) {
  const { scope, unknowns } = await bashScope(analyser.analyse(command, cwd));
  return { ...scope, codes: unknowns.map((u) => u.code) };
}

const empty = { paths: [], git: [], folders: [], codes: [] };

test("a command that only reads has an empty scope", async () => {
  assert.deepEqual(await scopeOf("rg x; ls -la sub; cat sub/a.txt | wc -l"), empty);
});

test("a file write is checked as a path; a write to a special file is unknown", async () => {
  assert.deepEqual(await scopeOf("echo x > sub/a.txt; echo y >> new.txt"), { ...empty, paths: [join(root, "sub/a.txt"), join(root, "new.txt")] });
  assert.deepEqual(await scopeOf(`echo x > /dev/stderr; echo y > ${join(tmp, "fifo")}`), { ...empty, codes: ["special-file", "special-file"] });
  assert.deepEqual(await scopeOf("rm link"), { ...empty, paths: [join(root, "link"), join(root, "sub/a.txt")] });
});

test("a directory write is checked by git status in a work tree, else by a walk", async () => {
  assert.deepEqual(await scopeOf("rm sub"), { ...empty, git: [{ root, pathspecs: ["sub"] }] });
  assert.deepEqual(await scopeOf("rm ."), { ...empty, git: [{ root }] });
  assert.deepEqual(await scopeOf("rm build"), { ...empty, folders: [join(root, "build")] });
  assert.deepEqual(await scopeOf("rm .", outside), { ...empty, folders: [outside] });
});

test("an unknown part checks the git work tree of its known directory, none outside git", async () => {
  assert.deepEqual(await scopeOf("frob; echo x > f.txt", join(root, "sub")), { ...empty, paths: [join(root, "sub/f.txt")], git: [{ root }], codes: ["unknown-command"] });
  const dynamic = await scopeOf("cd $x; frob");
  assert.deepEqual(dynamic.git, []);
  assert.ok(dynamic.codes.length);
  assert.deepEqual(await scopeOf("frob", outside), { ...empty, codes: ["unknown-command"] });
});

test("an unknown part with no leaf checks the git work tree of its known directory, also another repository", async () => {
  assert.deepEqual(await scopeOf("$CMD foo", join(root, "sub")), { ...empty, git: [{ root }], codes: ["dynamic"] });
  assert.deepEqual(await scopeOf(`cd ${other} && $CMD foo`), { ...empty, git: [{ root: other }], codes: ["dynamic"] });
  assert.deepEqual(await scopeOf(`cd ${outside} && $CMD foo`), { ...empty, codes: ["dynamic"] });
  assert.deepEqual(await scopeOf("cd $x; $CMD foo"), { ...empty, codes: ["dynamic"] });
  assert.deepEqual(await scopeOf("echo 'x", join(root, "sub")), { ...empty, git: [{ root }], codes: ["unparsed"] });
});

test("effects with no known files are unknown", async () => {
  assert.deepEqual((await scopeOf("curl -X POST -d x https://example.com")).codes, ["net-send", "unknown-command"]);
  assert.deepEqual(await scopeOf("rm -r sub"), { ...empty, git: [{ root }], codes: ["no-target"] });
});
