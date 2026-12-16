import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { PROMPT_AUTHOR_TYPE } from "./agents/prompt-author.ts";
import { assistant, toolCall, toolResult, user } from "./test/session-fixture.ts";

const SKILL_BLOCK = '<skill name="plan" location="/skills/plan/SKILL.md">\nskill body\n</skill>';
const LONG_PROMPT = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join("\n");
const tmp = mkdtempSync(join(tmpdir(), "session-summary-"));
const cwd = join(tmp, "project");
const sessionDir = join(tmp, "sessions");
let main: SessionManager;
let fork: SessionManager;
let task: SessionManager;
let skilled: SessionManager;
let searched: SessionManager;

/** Runs the CLI with `args` and pi's directories in the temp dir; returns stdout. */
function run(...args: string[]): string {
  return execFileSync(process.execPath, [join(import.meta.dirname, "session-summary.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, PI_CODING_AGENT_DIR: join(tmp, "agent"), PI_CODING_AGENT_SESSION_DIR: sessionDir },
  });
}

/** Returns the `- ` items of the `## <title>` section of `text`. */
function items(text: string, title: string): string[] {
  const section = text.split(`## ${title}\n`)[1]?.split("\n## ")[0] ?? "";
  return section.split("\n").flatMap((line) => (line.startsWith("- ") ? [line.slice(2)] : []));
}

before(() => {
  mkdirSync(cwd);
  main = SessionManager.create(cwd, sessionDir);
  main.appendMessage(user("first prompt"));
  main.appendMessage(
    assistant(
      toolCall("t1", "edit", { path: join(cwd, "src/a.ts") }),
      toolCall("t2", "write", { path: "/elsewhere/b.md" }),
      toolCall("t3", "plan_edit", { ops: [{ op: "set", id: "my-plan" }, { op: "review", id: "app:ops-plan" }] }),
      toolCall("t3b", "plan_edit", { op: "set", id: "old-shape-plan" }),
      toolCall("t4", "edit", { path: join(cwd, ".agents/plans/other-plan.yaml") }),
    ),
  );
  main.appendMessage(toolResult("t1", "edit"));
  main.appendMessage(toolResult("t2", "write", true));
  main.appendMessage(toolResult("t3", "plan_edit"));
  main.appendMessage(toolResult("t3b", "plan_edit"));
  main.appendMessage(toolResult("t4", "edit"));
  main.appendMessage(user("second prompt"));
  const fork_point = main.appendMessage(assistant({ type: "text", text: "done" }));
  main.appendMessage(user("abandoned prompt"));
  main.appendMessage(assistant(toolCall("t5", "edit", { path: join(cwd, "src/abandoned.ts") })));
  main.appendMessage(toolResult("t5", "edit"));
  main.branch(fork_point);
  main.appendMessage(user("last prompt"));
  main.appendMessage(assistant({ type: "text", text: "ok" }));

  fork = SessionManager.forkFrom(main.getSessionFile()!, cwd, sessionDir);

  task = SessionManager.create(cwd, sessionDir);
  task.appendCustomEntry(PROMPT_AUTHOR_TYPE, { author: "agent" });
  task.appendMessage(user("the task"));
  task.appendMessage(assistant({ type: "text", text: "ok" }));

  skilled = SessionManager.create(cwd, sessionDir);
  skilled.appendMessage(user(`${SKILL_BLOCK}\n\n${LONG_PROMPT}`));
  skilled.appendMessage(user(LONG_PROMPT));

  searched = SessionManager.create(cwd, sessionDir);
  searched.appendMessage(user("alpha\n  the Needle here\nomega"));
  searched.appendMessage(assistant({ type: "text", text: "reply with  two\twords" }, toolCall("t6", "read", {})));
  searched.appendMessage(toolResult("t6", "read", false, "toolonly"));
});

/** Returns the rows of `search <query> <cwd>`, in order. */
function search(query: string): Record<string, unknown>[] {
  return run("search", query, cwd)
    .split("\n")
    .flatMap((line) => (line ? [JSON.parse(line) as Record<string, unknown>] : []));
}

after(() => rmSync(tmp, { recursive: true, force: true }));

test("show counts the prompts and tool calls of the active branch only", () => {
  const text = run("show", cwd, main.getSessionId());
  assert.match(text, /^Model: test\/model$/m);
  assert.match(text, /^Prompts: 3$/m);
  assert.match(text, /^Tool calls: 5$/m);
  assert.match(text, /## First prompt\n\nfirst prompt\n/);
  assert.match(text, /## Last prompt\n\nlast prompt\n/);
  assert.doesNotMatch(text, /abandoned/);
});

test("show ends with the reply to the last prompt", () => {
  assert.match(run("show", cwd, main.getSessionId()), /## Last prompt\n\nlast prompt\n\n## Last reply\n\nok\n$/);
  assert.match(run("show", cwd, task.getSessionId()), /## Last reply\n\nok\n$/);
});

test("show has no last reply when none follows the last prompt", () => {
  assert.doesNotMatch(run("show", cwd, skilled.getSessionId()), /## Last reply/);
});

test("show cuts the first prompt and states the size of the cut; the last prompt is whole", () => {
  const text = run("show", cwd, skilled.getSessionId());
  assert.match(text, /## First prompt\n\n\[skill: plan\] line 1\n[^#]*line 10\n… 5 more lines\n\n## Last prompt/);
  assert.match(text, /## Last prompt\n\nline 1\n[\s\S]*line 15\n$/);
});

test("show lists edited plans and the files of edits without an error", () => {
  const text = run("show", cwd, main.getSessionId());
  assert.deepEqual(items(text, "Plans edited"), ["my-plan", "app:ops-plan", "old-shape-plan", "other-plan"]);
  assert.deepEqual(items(text, "Files edited"), ["src/a.ts"]);
});

test("show of an unknown session fails", () => {
  assert.throws(() => run("show", cwd, "no-such-id"), /no-such-id/);
});

test("parent of a fork is the source session id", () => {
  assert.equal(run("parent", cwd, fork.getSessionId()), `${main.getSessionId()}\n`);
});

test("parent of an unforked or missing session is empty", () => {
  assert.equal(run("parent", cwd, main.getSessionId()), "");
  assert.equal(run("parent", cwd, "no-such-id"), "");
});

test("list gives each session's parent and whether an agent wrote its first prompt", () => {
  const rows = new Map<string, Record<string, unknown>>();
  for (const line of run("list", cwd).trim().split("\n")) {
    const row = JSON.parse(line) as Record<string, unknown>;
    rows.set(row.id as string, row);
  }
  assert.equal(rows.size, 5);
  const mainRow = rows.get(main.getSessionId())!;
  assert.equal(mainRow.cwd, cwd);
  assert.equal(mainRow.path, main.getSessionFile());
  assert.equal(mainRow.firstMessage, "first prompt");
  assert.equal(mainRow.agentTask, false);
  assert.equal(mainRow.parentId, undefined);
  assert.equal(typeof mainRow.modified, "number");
  assert.equal(rows.get(fork.getSessionId())!.parentId, main.getSessionId());
  assert.equal(rows.get(task.getSessionId())!.agentTask, true);
  assert.equal(rows.get(skilled.getSessionId())!.firstMessage, `[skill: plan] ${LONG_PROMPT}`);
});

test("list without a cwd lists all sessions", () => {
  assert.equal(run("list").trim().split("\n").length, 5);
});

test("search gives the sessions whose message text holds a token, with the line", () => {
  const rows = search("needle");
  assert.deepEqual(
    rows.map((row) => [row.id, row.line]),
    [[searched.getSessionId(), "the Needle here"]],
  );
  assert.equal(rows[0]!.path, searched.getSessionFile());
});

test("search matches a phrase across whitespace and a regex", () => {
  assert.deepEqual(search('"with two words"').map((row) => row.line), ["reply with  two\twords"]);
  assert.deepEqual(search("re:ne+dle").map((row) => row.line), ["the Needle here"]);
});

test("search does not read tool results", () => {
  assert.deepEqual(search("toolonly"), []);
});

test("search gives a cwd-only hit without a line", () => {
  const rows = search("project");
  assert.equal(rows.length, 5);
  assert.ok(rows.every((row) => row.line === undefined));
});
