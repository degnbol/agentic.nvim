import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import type { ExtensionAPI, ToolCallEventResult } from "@earendil-works/pi-coding-agent";
// Not in the package's exports: pi's event bus, which does not await listeners.
import { createEventBus } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/event-bus.js";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { type DeclaredEffect, TARGET_CHANNEL, type TargetQuery } from "../lib/target.ts";
import { editEffects } from "../plans/index.ts";
import { makeRepo } from "../test/git-fixture.ts";
import { ledgerCalls } from "../test/ledger-fixture.ts";
import { user } from "../test/session-fixture.ts";
import { blockedReason, GATE_CHANNEL, type GateCheck } from "./gate.ts";
import register, { LABELS } from "./index.ts";
import { DECISION_ENTRY, type DecisionRecord, REQUEST_ENTRY, type RequestRecord } from "./records.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "permissions-index-")));
after(() => rmSync(dir, { recursive: true }));
const agentDir = join(dir, "agent");
const cwd = join(dir, "repo");
mkdirSync(join(agentDir, "agentic"), { recursive: true });
mkdirSync(cwd);
process.env.PI_CODING_AGENT_DIR = agentDir;
// No default grants, so a write prompts unless a test grants it.
writeFileSync(join(agentDir, "agentic/permissions.json"), JSON.stringify({ options: { defaultGrant: [], classifier: true } }));

/** The plans bundle, a file of the plugin's `pi/` directory. */
const plansBundle = fileURLToPath(new URL("../dist/plans.js", import.meta.url));

type Handler = (event: unknown, ctx: unknown) => unknown;
type Notice = { text: string; level: string };

/**
 * Registers the extension on a stub pi with pi's event bus, and starts a
 * session.
 *
 * @param opts
 * @param opts.answer The prompt's answer, or undefined for a cancel.
 * @param opts.hasUI Whether the context has a UI.
 * @param opts.tools The registered tools, as name and source path, that `getAllTools` returns.
 * @param opts.active The names of the active tools, that `getActiveTools` returns: pi's default tools when absent.
 * @param opts.branch Entries of the session's branch before the context's entries, that `getBranch` returns.
 * @param opts.shellPath pi's `shellPath` setting: zsh when absent.
 *
 * @returns The bus, the handlers, the entries, the prompts, the notices and helpers.
 */
async function load(
  opts: { answer?: string; hasUI?: boolean; tools?: { name: string; path: string }[]; active?: string[]; branch?: unknown[]; shellPath?: string } = {},
) {
  const events = createEventBus();
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, { handler: Handler }>();
  const entries: { type: string; data: unknown }[] = [];
  /** The active context that `buildContextEntries` gives: the custom entries, and the assistant messages that `message` adds. */
  const context: unknown[] = [];
  const selects: { title: string; options: string[] }[] = [];
  const notices: Notice[] = [];
  const answers = { select: "answer" in opts ? opts.answer : LABELS.allow_once, input: undefined as string | undefined };
  register({
    events,
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    getSettings: () => ({ shellPath: opts.shellPath ?? "/bin/zsh" }),
    getAllTools: () => (opts.tools ?? []).map(({ name, path }) => ({ name, sourceInfo: { path } })),
    getActiveTools: () => opts.active ?? ["read", "bash", "edit", "write"],
    appendEntry: (type: string, data: unknown) => {
      entries.push({ type, data });
      context.push({ type: "custom", customType: type, data });
    },
    registerCommand: (name: string, command: { handler: Handler }) => commands.set(name, command),
  } as unknown as ExtensionAPI);
  const ctx = {
    cwd,
    hasUI: opts.hasUI ?? true,
    signal: undefined,
    sessionManager: { buildContextEntries: () => context, getBranch: () => [...(opts.branch ?? []), ...context] },
    ui: {
      select: async (title: string, options: string[]) => {
        selects.push({ title, options });
        return answers.select;
      },
      input: async () => answers.input,
      notify: (text: string, level: string) => notices.push({ text, level }),
    },
  };
  await handlers.get("session_start")!({ type: "session_start", reason: "startup" }, ctx);
  let n = 0;
  /** Runs the `tool_call` handler on a call, and returns its result with the call's input object. */
  const call = async (toolName: string, input: Record<string, unknown>, id = `c${++n}`) => {
    const result = (await handlers.get("tool_call")!({ type: "tool_call", toolName, toolCallId: id, input }, ctx)) as ToolCallEventResult | undefined;
    return { id, result, input };
  };
  const end = (toolCallId: string, ran = true, isError = false) =>
    handlers.get("tool_execution_end")!({ type: "tool_execution_end", toolCallId, toolName: "bash", result: {}, isError, ...(ran ? { durationMs: 1 } : {}) }, ctx);
  const grant = (args: string) => commands.get("grant")!.handler(args, ctx);
  /** Adds an assistant message with tool calls of these ids to the context. */
  const message = (...ids: string[]) =>
    context.push({ type: "message", message: { role: "assistant", content: ids.map((id) => ({ type: "toolCall", id, name: "bash", arguments: {} })) } });
  /** Drops every entry from the context, as a compaction does. */
  const compact = () => context.splice(0);
  const records = (type: string) => entries.filter((e) => e.type === type).map((e) => e.data);
  /**
   * Adds a `gate:check` listener that pushes one thunk.
   *
   * @param name The name that the thunk appends to `runs` when it runs.
   * @param result Returns the thunk's result.
   * @param runs The names of the thunks that ran, in run order.
   */
  function gate(name: string, result: () => ToolCallEventResult | undefined, runs: string[]) {
    events.on(GATE_CHANNEL, (data) => {
      (data as GateCheck).gates.push(async () => {
        runs.push(name);
        return result();
      });
    });
  }
  return {
    events,
    call,
    end,
    grant,
    message,
    compact,
    gate,
    selects,
    notices,
    answers,
    decisions: () => records(DECISION_ENTRY) as DecisionRecord[],
    requests: () => records(REQUEST_ENTRY) as RequestRecord[],
  };
}

const ls = { command: "ls" };

describe("gate check", () => {
  test("pins the channel name", () => {
    assert.equal(GATE_CHANNEL, "gate:check");
  });

  test("a block opens no prompt and is the call's decision", async () => {
    const { call, selects, gate, decisions } = await load();
    gate("a", () => ({ block: true, reason: "no" }), []);
    const { result } = await call("bash", { command: "frob" });
    assert.equal(result?.block, true);
    assert.equal(result?.reason, blockedReason("no"));
    assert.deepEqual(selects, []);
    assert.deepEqual(
      decisions().map((d) => [d.allow, d.causes.map((c) => [c.code, c.text])]),
      [[false, [["gate", "no"]]]],
    );
  });

  test("every thunk runs, and the blocks join in push order into one block and one gate cause", async () => {
    const { call, gate, decisions } = await load();
    const runs: string[] = [];
    gate("a", () => undefined, runs);
    gate("b", () => ({ block: true, reason: "b" }), runs);
    gate("c", () => ({ block: true, reason: "c" }), runs);
    assert.equal((await call("bash", ls)).result?.reason, blockedReason("b\n\nc"));
    assert.deepEqual(runs, ["a", "b", "c"]);
    assert.deepEqual(
      decisions().map((d) => d.causes.map((c) => [c.code, c.text])),
      [[["gate", "b\n\nc"]]],
    );
  });

  test("a rejected thunk blocks with its error, and later thunks still run", async () => {
    const { call, gate } = await load();
    const runs: string[] = [];
    gate(
      "a",
      () => {
        throw new Error("broken");
      },
      runs,
    );
    gate("b", () => ({ block: true, reason: "b" }), runs);
    assert.equal((await call("bash", ls)).result?.reason, blockedReason("broken\n\nb"));
    assert.deepEqual(runs, ["a", "b"]);
  });

  test("the joined block terminates when any block does, and has only the not-run line when no block has a reason", async () => {
    const { call, gate } = await load();
    gate("a", () => ({ block: true }), []);
    gate("b", () => ({ block: true, reason: "", terminate: true }), []);
    const { result } = await call("bash", ls);
    assert.equal(result?.terminate, true);
    assert.equal(result?.reason, blockedReason());
  });

  test("the check carries the call and the context", async () => {
    const { events, call } = await load();
    let check: GateCheck | undefined;
    events.on(GATE_CHANNEL, (data) => {
      check = data as GateCheck;
    });
    const { id } = await call("bash", ls);
    assert.equal(check?.event.toolCallId, id);
    assert.equal(check?.ctx.cwd, cwd);
    assert.deepEqual(check?.gates, []);
  });

  test("the decision reads the input a gate changed", async () => {
    const { events, call, selects, decisions } = await load({ answer: LABELS.reject_once });
    events.on(GATE_CHANNEL, (data) => {
      const check = data as GateCheck;
      check.gates.push(async () => {
        (check.event.input as { command: string }).command = "ls";
        return undefined;
      });
    });
    assert.equal((await call("bash", { command: "frob" })).result, undefined);
    assert.deepEqual(selects, []);
    assert.deepEqual(decisions()[0]!.input, ls);
  });
});

describe("declared targets", () => {
  const get: DeclaredEffect = { kind: "net", mode: "get" };
  /** The entry file of the web tools' extension, and a link to it. */
  const web = join(dir, "web.ts");
  const webLink = join(dir, "web-link.ts");
  writeFileSync(web, "");
  symlinkSync(web, webLink);
  const tools = ["web_fetch", "web_search"].map((name) => ({ name, path: webLink }));

  /** Adds a listener that declares `target` (a net get) from `source` for each call for which `when` holds. */
  function declare(events: ReturnType<typeof createEventBus>, source: string, when: (query: TargetQuery) => boolean = () => true, target: unknown = get) {
    events.on(TARGET_CHANNEL, (data) => {
      const query = data as TargetQuery;
      if (when(query)) query.targets.push({ source, target });
    });
  }

  test("pins the channel name", () => {
    assert.equal(TARGET_CHANNEL, "permission:target");
  });

  test("a call whose own extension declares a net get meets the policy, which allows it; an undeclared call prompts", async () => {
    const { events, call, selects, decisions } = await load({ tools });
    declare(events, web, (query) => query.input.url !== "https://example.com/?q=1");
    assert.equal((await call("web_fetch", { url: "10.1038/x" })).result, undefined);
    assert.equal((await call("web_search", { query: "x" })).result, undefined);
    assert.deepEqual(selects, []);
    await call("web_fetch", { url: "https://example.com/?q=1" });
    assert.equal(selects.length, 1);
    assert.deepEqual(
      decisions().map((d) => d.causes.map((c) => [c.code, c.subject])),
      [[["policy", undefined]], [["policy", undefined]], [["prompt-allow", undefined]]],
    );
  });

  test("a declaration from another source, or for a tool pi does not have, is ignored", async () => {
    const other = join(dir, "other-ext.ts");
    writeFileSync(other, "");
    const { events, call, selects } = await load({ tools });
    declare(events, other);
    await call("web_fetch", { url: "https://example.com" });
    await call("unknown_tool", {});
    assert.equal(selects.length, 2);
  });

  test("a declaration of the tool's own extension that is not an effect makes the call unknown, also beside an effect", async () => {
    const { events, call, selects, decisions } = await load({ tools, answer: LABELS.reject_once });
    declare(events, web);
    declare(events, web, () => true, { kind: "fetch", paths: [] });
    await call("web_fetch", { url: "10.1038/x" });
    assert.equal(selects.length, 1);
    assert.deepEqual(
      decisions().map((d) => d.causes.map((c) => c.code)),
      [["prompt-reject"]],
    );
  });

  test("a write declaration meets the policy; a store marks only a bundled tool's", async () => {
    const store = { kind: "write", mode: "modify", dirs: [join(dir, "store")], store: true };
    const { events, call, selects } = await load({ tools: [{ name: "w", path: web }] });
    declare(events, web, () => true, store);
    await call("w", {});
    assert.equal(selects.length, 1);
  });

  test("the query carries the tool, a frozen copy of the input and the cwd", async () => {
    const { events, call } = await load();
    let query: TargetQuery | undefined;
    events.on(TARGET_CHANNEL, (data) => {
      query = data as TargetQuery;
    });
    const { input } = await call("web_fetch", { url: "x", nested: { a: 1 } });
    assert.equal(query?.toolName, "web_fetch");
    assert.equal(query?.cwd, cwd);
    assert.deepEqual(query?.input, input);
    assert.notEqual(query?.input, input);
    assert.ok(Object.isFrozen(query?.input) && Object.isFrozen(query?.input.nested));
  });

  test("a declaration pushed after the emit is ignored", async () => {
    const { events, call, selects } = await load({ tools });
    events.on(TARGET_CHANNEL, async (data) => {
      await Promise.resolve();
      (data as TargetQuery).targets.push({ source: web, target: get });
    });
    await call("web_fetch", { url: "10.1038/x" });
    assert.equal(selects.length, 1);
  });

  test("a listener that changes the call's input drops the declarations", async () => {
    const { events, call, selects, decisions } = await load({ tools });
    let input: Record<string, unknown> | undefined;
    events.on(GATE_CHANNEL, (data) => {
      input = (data as GateCheck).event.input as Record<string, unknown>;
    });
    events.on(TARGET_CHANNEL, (data) => {
      input!.url = "https://example.com";
      (data as TargetQuery).targets.push({ source: web, target: get });
    });
    await call("web_fetch", { url: "10.1038/x" });
    assert.equal(selects.length, 1);
    assert.deepEqual(decisions()[0]!.input, { url: "https://example.com" });
  });
});

describe("decision", () => {
  test("a call the rules allow opens no prompt and has a decision record", async () => {
    const { call, selects, requests, decisions } = await load();
    assert.equal((await call("bash", { command: "ls | grep x" })).result, undefined);
    assert.deepEqual(selects, []);
    assert.deepEqual(requests(), []);
    const [d] = decisions();
    assert.equal(d!.allow, true);
    assert.equal(d!.readOnly, true);
    assert.deepEqual(d!.leaves, [
      { name: "ls", argv: [], argvDynamic: [] },
      { name: "grep", argv: ["x"], argvDynamic: [false] },
    ]);
    assert.deepEqual(d!.input, { command: "ls | grep x" });
  });

  test("an undecided call writes a request record, then prompts with the labels", async () => {
    const { call, selects, requests, decisions } = await load();
    const { id, result } = await call("bash", { command: "frob $x" });
    assert.equal(result, undefined);
    assert.deepEqual(selects, [{ title: "Allow bash: frob $x", options: Object.values(LABELS) }]);
    const [r] = requests();
    assert.equal(r!.toolCallId, id);
    assert.equal(r!.cwd, cwd);
    assert.ok(r!.causes.length > 0 && r!.causes.every((c) => typeof c.text === "string"));
    assert.deepEqual(
      decisions().map((d) => [d.allow, d.causes.map((c) => c.code)]),
      [[true, ["prompt-allow"]]],
    );
  });

  test("a rejected or cancelled prompt rejects with its cause's text", async () => {
    for (const [answer, code] of [
      [LABELS.reject_once, "prompt-reject"],
      [undefined, "prompt-cancel"],
    ] as const) {
      const { call, decisions } = await load({ answer });
      const { result } = await call("bash", { command: "frob" });
      assert.equal(result?.block, true);
      assert.equal(result?.reason, blockedReason(decisions()[0]!.causes[0]!.text));
      assert.equal(decisions()[0]!.causes[0]!.code, code);
    }
  });

  test("allow always remembers the call", async () => {
    const { call, selects, answers } = await load({ answer: LABELS.allow_always });
    await call("bash", { command: "frob" });
    answers.select = LABELS.reject_once;
    assert.equal((await call("bash", { command: "frob" })).result, undefined);
    assert.equal(selects.length, 1);
  });

  test("reject always rejects the call again with no prompt", async () => {
    const { call, selects } = await load({ answer: LABELS.reject_always });
    await call("write", { path: "a", content: "" });
    const { result } = await call("write", { path: "a", content: "x" });
    assert.equal(result?.block, true);
    assert.equal(selects.length, 1);
  });

  test("with no UI, a call that would prompt is rejected with its causes", async () => {
    const { call, selects, decisions } = await load({ hasUI: false });
    const { result } = await call("bash", { command: "frob" });
    assert.equal(result?.block, true);
    assert.deepEqual(selects, []);
    assert.equal(result?.reason?.includes(decisions()[0]!.causes[0]!.text), true);
  });

  /** Declares plan_edit's effects (`editEffects`) from `source`, as the plans extension does from its bundle. */
  function declarePlans(events: ReturnType<typeof createEventBus>, source: string) {
    events.on(TARGET_CHANNEL, (data) => {
      const query = data as TargetQuery;
      if (query.toolName !== "plan_edit") return;
      for (const target of editEffects(query.input, query.cwd)) query.targets.push({ source, target });
    });
  }

  test("the plan tools of the plugin, also through a symlink, meet the policy: plan_query reads, plan_edit writes its stores", async () => {
    const link = join(dir, "plans-link.js");
    symlinkSync(plansBundle, link);
    for (const path of [plansBundle, link]) {
      const tools = ["plan_query", "plan_edit"].map((name) => ({ name, path }));
      const { events, call, selects, decisions } = await load({ tools });
      declarePlans(events, path);
      assert.equal((await call("plan_query", { op: "list" })).result, undefined);
      assert.equal((await call("plan_edit", { ops: [{ op: "set", id: "x" }] })).result, undefined);
      assert.deepEqual(selects, [], path);
      assert.deepEqual(
        decisions().map((d) => [...new Set(d.causes.map((c) => c.code))]),
        [["policy"], ["policy"]],
      );
    }
  });

  test("a plan tool of another source is undecided; plan_edit with no declaration is unknown", async () => {
    const other = join(dir, "other.js");
    writeFileSync(other, "");
    const tools = [
      { name: "plan_query", path: other },
      { name: "plan_edit", path: other },
    ];
    const { events, call, selects } = await load({ tools });
    declarePlans(events, other);
    await call("plan_query", { op: "list" });
    await call("plan_edit", { ops: [{ op: "set", id: "x" }] });
    const bundled = await load({ tools: [{ name: "plan_edit", path: plansBundle }] });
    await bundled.call("plan_edit", { ops: [{ op: "set", id: "x" }] });
    assert.deepEqual(
      [...selects, ...bundled.selects].map((s) => s.title),
      ['Allow plan_query: {"op":"list"}', 'Allow plan_edit: {"ops":[{"op":"set","id":"x"}]}', 'Allow plan_edit: {"ops":[{"op":"set","id":"x"}]}'],
    );
  });

  test("a shell other than zsh leaves every shell call undecided", async () => {
    const { call, requests } = await load({ shellPath: "/bin/bash" });
    await call("bash", ls);
    assert.deepEqual(
      requests().map((r) => [r.causes[0]!.code, r.causes[0]!.text]),
      [["structure", "pi runs commands with /bin/bash, and the analysis models zsh"]],
    );
  });

  test("invalid user command data leave shell calls undecided with an error, until the file is fixed", async () => {
    const path = join(agentDir, "agentic/commands.json");
    writeFileSync(path, JSON.stringify({ ls: { read_only: [{}] } }));
    try {
      const { call, requests } = await load();
      await call("bash", ls);
      assert.deepEqual(
        requests().map((r) => r.causes[0]!.code),
        ["error"],
      );
      assert.match(requests()[0]!.causes[0]!.text, /commands\.json\/ls\/read_only/);
    } finally {
      rmSync(path);
    }
  });
});

describe("executed input", () => {
  test("a call that runs with the approved input is not reported", async () => {
    const { call, end, notices } = await load();
    const { id } = await call("bash", ls);
    await end(id);
    assert.deepEqual(notices, []);
  });

  test("a call whose input changed after the approval is reported", async () => {
    const { call, end, notices } = await load();
    const { id, input } = await call("bash", { ...ls });
    input.command = "rm -rf /";
    await end(id);
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.level, "error");
  });

  test("a bash call whose timeout or description changed after the approval is not reported", async () => {
    const { call, end, notices } = await load();
    const { id, input } = await call("bash", { ...ls });
    input.timeout = 120;
    input.description = "List files";
    await end(id);
    assert.deepEqual(notices, []);
  });

  test("a call that ran with no decision is reported; one that did not run is not", async () => {
    const { end, notices } = await load();
    await end("unknown", false);
    assert.equal(notices.length, 0);
    await end("unknown");
    assert.match(notices[0]!.text, /no permission decision/);
  });
});

describe("/grant", () => {
  test("adds a scope, which clears a write; off clears it", async () => {
    const { call, grant, notices } = await load({ answer: LABELS.reject_once });
    assert.equal((await call("write", { path: "new.txt", content: "" })).result?.block, true);
    await grant(".");
    assert.match(notices.at(-1)!.text, /granted: \./);
    assert.equal((await call("write", { path: "new.txt", content: "" })).result, undefined);
    await grant("off");
    assert.equal((await call("write", { path: "new.txt", content: "" })).result?.block, true);
  });

  test("with no argument, the picker toggles a scope", async () => {
    const { grant, selects, answers, notices } = await load();
    answers.select = ". (" + cwd + ")";
    await grant("");
    assert.deepEqual(selects.at(-1)!.options.slice(-2), ["Path or glob…", "Off"]);
    assert.match(notices.at(-1)!.text, /granted/);
    answers.select = "✓ . (" + cwd + ")";
    await grant("");
    assert.match(notices.at(-1)!.text, /grant removed/);
  });

  test("an edit of unstaged lines that the session's file records own clears, also after the session is reloaded from its file", async () => {
    const root = join(dir, "owned");
    makeRepo(root, { "a.txt": "1\n2\n3\n" });
    const session = SessionManager.create(root, join(dir, "sessions"));
    session.appendMessage(user("go"));
    await ledgerCalls(root, session.getSessionId(), (type, data) => void session.appendCustomEntry(type, data)).edit(join(root, "a.txt"), "2", "mine");
    const reloaded = SessionManager.open(session.getSessionFile()!);
    const edit = { path: join(root, "a.txt"), edits: [{ oldText: "mine", newText: "next" }] };
    for (const branch of [[], reloaded.getBranch()]) {
      const { call, grant } = await load({ answer: LABELS.reject_once, branch });
      await grant(root);
      assert.equal((await call("edit", edit)).result?.block, branch.length ? undefined : true);
    }
  });
});

describe("steer", () => {
  const sed = (id: string) => ["bash", { command: "sed -i 's/x/y/' s.txt" }, id] as const;
  // The test directory is below the system temp directory, a temp root, where nothing is steered.
  const tmp = process.env.TMPDIR;
  before(() => {
    process.env.TMPDIR = join(dir, "no-tmp");
  });
  after(() => {
    process.env.TMPDIR = tmp;
  });

  test("calls of one message are all steered, a call of a later message passes, and a compaction steers again", async () => {
    writeFileSync(join(cwd, "s.txt"), "x\n");
    const { call, message, compact, decisions } = await load();
    message("a1", "a2");
    for (const id of ["a1", "a2"]) {
      const { result } = await call(...sed(id));
      assert.equal(result?.block, true, id);
      assert.match(result?.reason ?? "", /prefer the edit tool for editing existing files/);
    }
    message("b1");
    assert.equal((await call(...sed("b1"))).result, undefined);
    compact();
    message("c1");
    assert.equal((await call(...sed("c1"))).result?.block, true);
    assert.deepEqual(
      decisions().map((d) => d.causes.map((c) => c.code)),
      [["steer"], ["steer"], ["prompt-allow"], ["steer"]],
    );
  });

  test("with no active edit tool, nothing is steered", async () => {
    writeFileSync(join(cwd, "s.txt"), "x\n");
    const { call, message } = await load({ active: ["read", "bash"] });
    message("a1");
    assert.equal((await call(...sed("a1"))).result, undefined);
  });
});
