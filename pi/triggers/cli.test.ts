import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type Input, run } from "./cli.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "triggers-cli-")));
process.env.HOME = root;
process.env.XDG_CACHE_HOME = join(root, "cache");
after(() => rmSync(root, { recursive: true }));

const input = (event: unknown) => ({ event, seen: [], read: [], skills: [] }) as unknown as Input;

test("an event of an unknown type fails, naming the type", () =>
  assert.rejects(run(input({ type: "tool", cwd: root, path: "x", edit: true })), /event type "tool" is not one of prompt, command/));

test("an event without a field of its type fails, naming the field", () =>
  assert.rejects(run(input({ type: "edit", cwd: root, path: "x" })), /the edit event has no string text/));

test("a known event runs", async () => assert.deepEqual(await run(input({ type: "read", cwd: root, path: "x" })), []));

test("a delete event fires delete", async () => {
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  writeFileSync(join(repo, ".agents.md"), "---\nrequired: [delete]\n---\nGuidance\n");
  writeFileSync(join(repo, "x"), "");
  const outputs = await run(input({ type: "delete", cwd: repo, path: "x" }));
  assert.deepEqual(
    outputs.map((o) => [o.file, o.kind]),
    [[join(repo, ".agents.md"), "required"]],
  );
});
