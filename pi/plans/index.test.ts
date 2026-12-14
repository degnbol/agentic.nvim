import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import { makeRepo } from "../test/git-fixture.ts";
import { stubPi } from "../test/stub-pi.ts";
import plans from "./index.ts";
import { readRegistry } from "./repos.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "plans-index-")));
after(() => rmSync(tmp, { recursive: true }));
process.env.HOME = join(tmp, "home");
process.env.XDG_STATE_HOME = join(tmp, "state");
process.env.XDG_DATA_HOME = join(tmp, "data");
mkdirSync(join(tmp, "home"));

const app = join(tmp, "app");
const other = join(tmp, "other");
makeRepo(app, { "src/a.ts": "" });
makeRepo(other);
const stub = stubPi(app);
plans(stub.pi);
/** Runs tool `name` with `params` and returns the text of its result. */
async function run(name: string, params: object): Promise<string> {
  const result = await stub.tools.get(name)!.execute("id", params, undefined, undefined, stub.ctx as never);
  return (result.content[0] as { text: string }).text;
}

test("session_start registers the repo of the cwd", async () => {
  await stub.emit("session_start", { reason: "startup" });
  assert.equal((await readRegistry()).get("app"), app);
});

test("edit and write of a path in a plan store are blocked", async () => {
  const cases: [string, string, boolean][] = [
    ["edit", ".agents/plans/fix.yaml", true],
    ["write", "@.agents/plans/new.yaml", true],
    ["write", join(other, ".agents/plans/fix.yaml"), true],
    ["write", join(tmp, "data/agents/plans/fix.yaml"), true],
    ["edit", "~/../data/agents/plans/fix.yaml", true],
    ["edit", "src/a.ts", false],
    ["write", ".agents/plans.md", false],
    ["read", ".agents/plans/fix.yaml", false],
  ];
  for (const [i, [toolName, path, blocked]] of cases.entries()) {
    const result = (await stub.emit("tool_call", { toolName, toolCallId: `t${i}`, input: { path } })) as ToolCallEventResult | undefined;
    assert.equal(result?.block, blocked ? true : undefined, `${toolName} ${path}`);
    if (blocked) assert.match(result?.reason ?? "", /plan_edit/);
  }
});

test("plan_edit writes, and a failed write is an error with the issues", async () => {
  assert.match(await run("plan_edit", { op: "create", id: "fix", fields: { title: "Fix", summary: "fix a", kind: "bug", priority: 1 } }), /fix/);
  assert.match(await run("plan_edit", { op: "add", id: "fix", list: "decisions", item: { what: "w" } }), /d1/);
  assert.match(await run("plan_edit", { op: "add", id: "fix", list: "changes", parent: "d1", item: { kind: "modify", path: "a.ts" } }), /c1/);
  assert.match(await run("plan_edit", { op: "add", id: "fix", list: "non_goals", item_id: "no-ui", item: { text: "t" } }), /item no-ui$/);
  assert.match(readFileSync(join(app, ".agents/plans/fix.yaml"), "utf8"), /path: src\/a\.ts/);
  await assert.rejects(run("plan_edit", { op: "add", id: "fix", list: "changes", parent: "d1", item: { kind: "modify", path: "nope.ts" } }), /error app:fix\/decisions\/d1\/changes\/c2\/path/);
});

test("a word limit passes the parameter schema and fails the write with its message", async () => {
  const params = { op: "add", id: "fix", list: "decisions", item: { what: "w ".repeat(41) } };
  const parameters = stub.tools.get("plan_edit")!.parameters;
  assert.equal(Value.Check(parameters, params), true);
  assert.match(JSON.stringify(parameters), /At most 40 words/);
  await assert.rejects(run("plan_edit", params), /Must have at most 40 words/);
});

test("an op without a field it needs is an error that names the op", async () => {
  await assert.rejects(run("plan_edit", { op: "add", id: "fix", list: "non_goals" }), /add.*item/);
  await assert.rejects(run("plan_edit", { op: "remove", id: "fix" }), /remove.*item_id/);
  await assert.rejects(run("plan_query", { op: "brief" }), /brief.*id/);
});

test("plan_query answers ready bugs by priority in one call", async () => {
  await run("plan_edit", { op: "create", id: "later", fields: { title: "Later", summary: "less urgent", kind: "bug", priority: 3 } });
  await run("plan_edit", { op: "add", id: "later", list: "decisions", item: { what: "w" } });
  await run("plan_edit", { op: "add", id: "later", list: "changes", parent: "d1", item: { what: "x" } });
  await run("plan_edit", { op: "create", id: "empty", fields: { title: "E", summary: "no changes", kind: "bug", priority: 1 } });
  await run("plan_edit", { op: "create", id: "feature", fields: { title: "F", summary: "not a bug", kind: "feature" } });
  const rows = (await run("plan_query", { op: "list", filter: { kind: "bug", ready: true }, sort: "priority" })).split("\n");
  assert.deepEqual(rows.slice(1).map((row) => row.split("\t")[0]), ["fix", "later"]);
  assert.match(await run("plan_query", { op: "read", id: "fix", sections: ["summary"] }), /^summary: fix a\n$/);
  assert.match(await run("plan_query", { op: "brief", id: "fix" }), /stage: spec/);
  assert.equal(await run("plan_query", { op: "check" }), "No issues.");
});
