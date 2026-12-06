import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { sidecarsOf } from "./find.ts";

// A work tree under /tmp, as the cases of the Claude Code hook's tests.
const root = realpathSync(mkdtempSync(join(tmpdir(), "sidecars-find-")));
after(() => rmSync(root, { recursive: true }));
const repo = join(root, "repo");
const at = (...parts: string[]) => join(repo, ...parts);
for (const dir of [".git", "sub", "deep/er", "inner/.git"]) mkdirSync(at(dir), { recursive: true });
for (const name of [
  "EDITING.md",
  ".editing.md",
  "foo.editing.md",
  ".foo.editing.md",
  ".zshrc.editing.md",
  "foo.test.editing.md",
  "deep/EDITING.md",
])
  writeFileSync(at(name), "");

describe("sidecarsOf", () => {
  const cases: [string, string, string[]][] = [
    ["a file: its file sidecars, then the directory sidecars", "foo.md", ["foo.editing.md", ".foo.editing.md", "EDITING.md", ".editing.md"]],
    ["a file without file sidecars: the directory sidecars", "bar.md", ["EDITING.md", ".editing.md"]],
    ["a dotfile: the stem is the whole name", ".zshrc", [".zshrc.editing.md", "EDITING.md", ".editing.md"]],
    ["a dot-prefixed stem has no second hidden form", ".foo.bar", [".foo.editing.md", "EDITING.md", ".editing.md"]],
    ["the stem drops only the last extension", "foo.test.ts", ["foo.test.editing.md", "EDITING.md", ".editing.md"]],
    ["a new file in a subdirectory: the sidecars of its ancestors", "sub/new.md", ["EDITING.md", ".editing.md"]],
    ["the nearest directory first", "deep/er/x.md", ["deep/EDITING.md", "EDITING.md", ".editing.md"]],
    ["the walk stops at the git root", "inner/x.md", []],
    ["a file sidecar has none", "foo.editing.md", []],
    ["a hidden file sidecar has none", ".foo.editing.md", []],
    ["a directory sidecar has none", "EDITING.md", []],
    ["a hidden directory sidecar has none", ".editing.md", []],
  ];
  for (const [name, target, expected] of cases)
    test(name, () =>
      assert.deepEqual(
        sidecarsOf(at(target)),
        expected.map((p) => at(p)),
      ),
    );

  test("outside a work tree, the walk stops at the home directory", (t) => {
    const home = join(root, "home");
    mkdirSync(home);
    writeFileSync(join(home, "EDITING.md"), "");
    writeFileSync(join(root, "EDITING.md"), "");
    const saved = process.env.HOME;
    t.after(() => {
      process.env.HOME = saved;
    });
    process.env.HOME = home;
    assert.deepEqual(sidecarsOf(join(home, "a.md")), [join(home, "EDITING.md")]);
  });
});
