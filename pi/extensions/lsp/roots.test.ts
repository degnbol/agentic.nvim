import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { rootOf } from "./roots.ts";

// tmp/
//   .git/
//   .stylua.toml
//   project/
//     .luarc.json
//     src/a.lua
//     sub/
//       .git          (a file, as in a submodule)
//       .luarc.json
//       b.lua
//   loose/c.lua
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lsp-roots-")));
after(() => rmSync(tmp, { recursive: true }));
const project = join(tmp, "project");
const sub = join(project, "sub");
mkdirSync(join(tmp, ".git"));
mkdirSync(join(project, "src"), { recursive: true });
mkdirSync(sub);
mkdirSync(join(tmp, "loose"));
for (const file of [".stylua.toml", "project/.luarc.json", "project/src/a.lua", "project/sub/.git", "project/sub/.luarc.json", "project/sub/b.lua", "loose/c.lua"]) {
  writeFileSync(join(tmp, file), "");
}
const lua = [[".emmyrc.json", ".luarc.json"], [".stylua.toml"], [".git"]];

test("rootOf gives the nearest parent that holds a marker", () => {
  assert.equal(rootOf(join(project, "src/a.lua"), lua), project);
  assert.equal(rootOf(join(sub, "b.lua"), lua), sub);
  assert.equal(rootOf(join(sub, "b.lua"), [".git"]), sub);
});

test("rootOf searches the levels in order, the nearest parent within a level", () => {
  assert.equal(rootOf(join(tmp, "loose/c.lua"), lua), tmp);
  assert.equal(rootOf(join(sub, "b.lua"), [".stylua.toml", ".luarc.json"]), tmp);
  assert.equal(rootOf(join(sub, "b.lua"), [[".stylua.toml", ".luarc.json"]]), sub);
});

test("rootOf gives undefined when no parent holds a marker", () => {
  assert.equal(rootOf(join(sub, "b.lua"), ["no-such-marker"]), undefined);
  assert.equal(rootOf(join(sub, "b.lua"), []), undefined);
});
