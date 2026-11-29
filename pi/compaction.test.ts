import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage, Context, Message, SimpleStreamOptions, Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ProjectedSessionEntry, SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { summarize, summaryPrompt } from "./compaction.ts";

type Call = { context: Context; options: SimpleStreamOptions | undefined };
type Notice = { message: string; type: string | undefined };

const SYSTEM = { role: "system", content: "You are pi.", timestamp: 0 };
const OVERFLOW = "prompt is too long: 213462 tokens > 200000 maximum";

function user(text: string): Message {
  return { role: "user", content: [{ type: "text", text }], timestamp: 0 };
}

/** A usage of `n` tokens of each kind, costing `n` of each kind. */
function usage(n: number): Usage {
  return {
    input: n,
    output: n,
    cacheRead: n,
    cacheWrite: n,
    totalTokens: n,
    cost: { input: n, output: n, cacheRead: n, cacheWrite: n, total: n, totalFromProvider: true },
  };
}

function assistant(content: unknown[], fields: Record<string, unknown> = {}): AssistantMessage {
  return { role: "assistant", content, stopReason: "stop", usage: usage(7), timestamp: 0, ...fields } as unknown as AssistantMessage;
}

function toolCall(name: string): unknown {
  return { type: "toolCall", id: `call-${name}`, name, arguments: {} };
}

function toolResult(name: string): Message {
  return { role: "toolResult", toolCallId: `call-${name}`, toolName: name, content: [{ type: "text", text: "ok" }], isError: false, timestamp: 0 } as Message;
}

function reply(text: string): AssistantMessage {
  return assistant([{ type: "text", text }]);
}

/** The texts of a message's text blocks. */
function texts(message: Message | undefined): string[] {
  if (message === undefined || typeof message.content === "string") return [];
  return message.content.flatMap((block) => (block.type === "text" ? [block.text] : []));
}

/**
 * A session whose entries are one message each, with ids "e0", "e1", …, and
 * the compaction event that cuts it before entry `firstKept`.
 * @param messages The session's messages, oldest first.
 * @param firstKept Index of the first kept entry.
 * @param responses What the model answers to each request, in order. An
 *   `Error` is thrown from the request.
 * @param fields Fields of the event and of its preparation to override.
 * @returns The requests sent to the model, the user notifications, and
 *   `run`, which calls `summarize` on the event.
 */
function fixture(
  messages: Message[],
  firstKept: number,
  responses: (AssistantMessage | Error)[],
  fields: { previousSummary?: string; customInstructions?: string; sessionFile?: string | null; signal?: AbortSignal } = {},
) {
  const entries = messages.map((message, i): ProjectedSessionEntry => {
    return { sourceEntry: { type: "message", id: `e${i}`, message }, messages: [message] } as unknown as ProjectedSessionEntry;
  });
  const calls: Call[] = [];
  const notices: Notice[] = [];
  const event = {
    type: "session_before_compact",
    preparation: {
      firstKeptEntryId: `e${firstKept}`,
      messagesToSummarize: messages.slice(0, firstKept),
      turnPrefixMessages: [],
      tokensBefore: 1234,
      previousSummary: fields.previousSummary,
    },
    customInstructions: fields.customInstructions,
    signal: fields.signal ?? new AbortController().signal,
  } as unknown as SessionBeforeCompactEvent;
  const ctx = {
    model: { id: "m", maxTokens: 4096, contextWindow: 200000 },
    sessionManager: {
      buildSessionProjection: () => ({ entries, messages: [SYSTEM, ...messages] }),
      getSessionId: () => "session-1",
      getSessionFile: () => (fields.sessionFile === null ? undefined : (fields.sessionFile ?? "/sessions/s.jsonl")),
    },
    modelRegistry: {
      streamSimple: (_model: unknown, context: Context, options?: SimpleStreamOptions) => {
        calls.push({ context, options });
        return {
          result: async () => {
            const response = responses.shift();
            if (response instanceof Error) throw response;
            return response;
          },
        };
      },
    },
    ui: { notify: (message: string, type?: string) => notices.push({ message, type }) },
  } as unknown as ExtensionContext;
  const pi = { getThinkingLevel: () => "high" } as unknown as ExtensionAPI;
  return { calls, notices, run: () => summarize(event, ctx, pi) };
}

const TURNS = [
  user("one"),
  assistant([{ type: "thinking", thinking: "hm" }, toolCall("read"), toolCall("bash")]),
  toolResult("read"),
  toolResult("bash"),
  assistant([toolCall("read")]),
  toolResult("read"),
  assistant([{ type: "text", text: "done one" }]),
  user("two"),
  assistant([{ type: "text", text: "done two" }]),
  user("three"),
  assistant([{ type: "text", text: "done three" }]),
];

test("instructions go before the prompt's closing reminder", () => {
  const prompt = summaryPrompt("Focus on file names");
  assert.match(prompt, /<\/example>\n\n\nAdditional Instructions:\nFocus on file names\n\nREMINDER: Do NOT call any tools\./);
  assert.match(prompt, /^CRITICAL: Respond with TEXT ONLY\./);
  assert.match(summaryPrompt(undefined), /<\/example>\n\n\nREMINDER: Do NOT call any tools\./);
  assert.doesNotMatch(summaryPrompt(undefined), /Additional Instructions:\n/);
});

test("the request continues the live session: its system message, the messages before the cut, then the prompt", async () => {
  const { calls, run } = fixture(TURNS, 9, [reply("<summary>s</summary>")], { customInstructions: "Focus on tests" });
  await run();
  assert.equal(calls.length, 1);
  const { context, options } = calls[0]!;
  assert.deepEqual(Object.keys(context), ["messages"]);
  assert.deepEqual(context.messages.slice(0, -1), [SYSTEM, ...TURNS.slice(0, 9)]);
  assert.deepEqual(texts(context.messages.at(-1)), [summaryPrompt("Focus on tests")]);
  assert.equal(context.messages.at(-1)!.role, "user");
  assert.equal(options?.sessionId, "session-1");
  assert.equal(options?.reasoning, "high");
  assert.equal(options?.maxTokens, 4096);
  assert.equal(options?.cacheRetention, undefined);
});

test("a previous summary leads the messages, as in the live session, and its tool names carry over", async () => {
  const previousSummary = "<system-reminder>\n<tools-used-before-summary>grep, read</tools-used-before-summary>\n</system-reminder>\nSummary:\nEARLIER";
  const { calls, run } = fixture(TURNS, 9, [reply("<summary>s</summary>")], { previousSummary });
  const result = await run();
  assert.match(result!.compaction!.summary, /<tools-used-before-summary>grep, read, bash<\/tools-used-before-summary>/);
  const messages = calls[0]!.context.messages;
  assert.equal(messages[1]!.role, "user");
  assert.match(texts(messages[1]).join(""), /compacted into the following summary:\n\n<summary>\n<system-reminder>[\s\S]*Summary:\nEARLIER\n<\/summary>/);
  assert.deepEqual(messages.slice(2, -1), TURNS.slice(0, 9));
});

test("the cut stays where pi put it, also after a user message", async () => {
  // Cut inside turn three, after its user message.
  const { calls, run } = fixture(TURNS, 10, [reply("<summary>s</summary>")]);
  const result = await run();
  assert.deepEqual(calls[0]!.context.messages.slice(0, -1), [SYSTEM, ...TURNS.slice(0, 10)]);
  assert.equal(result?.compaction?.firstKeptEntryId, "e10");
});

test("the summary is the reply's <summary> body in Claude Code's wrapping", async () => {
  const text = "<analysis>\nI will write a <summary>draft</summary> first.\n</analysis>\n\n<summary>\n1. Primary Request:\n   BODY\n</summary>";
  const { run } = fixture(TURNS, 9, [reply(text)]);
  const result = await run();
  assert.deepEqual(result, {
    compaction: {
      summary: [
        "<system-reminder>",
        "<tools-used-before-summary>read, bash</tools-used-before-summary>",
        "</system-reminder>",
        "Summary:",
        "1. Primary Request:",
        "   BODY",
        "",
        "If you need specific details from before compaction (like exact code snippets, error messages, or content you generated), read the full transcript at: /sessions/s.jsonl",
        "Continue the conversation from where it left off without asking the user any further questions. Resume directly — do not acknowledge the summary, do not recap what was happening, do not preface with \"I'll continue\" or similar. Pick up the last task as if the break never happened.",
        "",
        "The messages after this summary are the most recent messages from before compaction, kept verbatim. The summary was written without seeing them, so something it says has not happened yet may already have happened in them.",
      ].join("\n"),
      firstKeptEntryId: "e9",
      tokensBefore: 1234,
      usage: usage(7),
      details: { summary: "1. Primary Request:\n   BODY" },
    },
  });
});

test("no tool calls and no session file: no reminder and no transcript pointer", async () => {
  const { run } = fixture([user("a"), reply("b"), user("c")], 2, [reply("<summary>BODY</summary>")], { sessionFile: null });
  const summary = (await run())!.compaction!.summary;
  assert.match(summary, /^Summary:\nBODY\n\nContinue the conversation/);
  assert.doesNotMatch(summary, /transcript/);
});

test("a reply without a <summary> block is asked for once more, then taken whole", async () => {
  const answered = reply("<analysis>a</analysis>\nThe third line is gamma.");
  const retried = fixture(TURNS, 10, [answered, reply("<summary>BODY</summary>")]);
  const result = await retried.run();
  assert.equal(retried.calls.length, 2);
  const [first, second] = retried.calls.map((call) => texts(call.context.messages.at(-1)).join(""));
  assert.ok(second!.startsWith(first!));
  assert.match(second!.slice(first!.length), /^\n\nFor this reply only: [\s\S]*do not answer it/);
  assert.deepEqual(retried.calls[1]!.context.messages.slice(0, -1), retried.calls[0]!.context.messages.slice(0, -1));
  assert.equal((result?.compaction?.details as { summary: string } | undefined)?.summary, "BODY");

  const whole = fixture(TURNS, 10, [answered, reply("<analysis>b</analysis>\nGoal: X.\n<summary>  </summary>")]);
  assert.equal(((await whole.run())?.compaction?.details as { summary: string } | undefined)?.summary, "Goal: X.");
  assert.equal(whole.calls.length, 2);
});

test("a tool call in the reply is left out: its text is the reply", async () => {
  const withCall = assistant([{ type: "text", text: "<summary>BODY</summary>" }, toolCall("read")], { stopReason: "toolUse" });
  const { calls, run } = fixture(TURNS, 9, [withCall]);
  assert.equal(((await run())?.compaction?.details as { summary: string } | undefined)?.summary, "BODY");
  assert.equal(calls.length, 1);
});

test("a too-long request is sent again without its oldest user-message span, at most 3 times", async () => {
  const tooLong = assistant([], { stopReason: "error", errorMessage: OVERFLOW });
  const sent = (call: Call) => call.context.messages.slice(0, -1);

  const recovered = fixture(TURNS, 9, [tooLong, reply("<summary>BODY</summary>")]);
  const result = await recovered.run();
  assert.deepEqual(recovered.calls.map(sent), [
    [SYSTEM, ...TURNS.slice(0, 9)],
    [SYSTEM, ...TURNS.slice(7, 9)],
  ]);
  assert.match(result!.compaction!.summary, /Summary:\nBODY/);
  assert.match(result!.compaction!.summary, /<tools-used-before-summary>read, bash<\/tools-used-before-summary>/);
  assert.deepEqual(result!.compaction!.usage, usage(14));

  const single = fixture([user("a"), reply("b"), user("c")], 2, [tooLong]);
  assert.equal(await single.run(), undefined);
  assert.equal(single.calls.length, 1);
  assert.match(single.notices[0]!.message, /prompt is too long/);

  // A too-long request after the retry for a <summary> block keeps the retry's prompt.
  const afterRetry = fixture(TURNS, 9, [reply("Gamma."), tooLong, reply("<summary>BODY</summary>")]);
  assert.equal(((await afterRetry.run())?.compaction?.details as { summary: string } | undefined)?.summary, "BODY");
  assert.deepEqual(afterRetry.calls.map(sent), [
    [SYSTEM, ...TURNS.slice(0, 9)],
    [SYSTEM, ...TURNS.slice(0, 9)],
    [SYSTEM, ...TURNS.slice(7, 9)],
  ]);
  assert.match(texts(afterRetry.calls[2]!.context.messages.at(-1)).join(""), /For this reply only:/);

  // A reply that ends normally is never too long, whatever its usage says.
  const heavy = fixture(TURNS, 9, [assistant([{ type: "text", text: "<summary>BODY</summary>" }], { usage: usage(300000) })]);
  assert.ok((await heavy.run())?.compaction);
  assert.equal(heavy.calls.length, 1);

  const turns = ["a", "b", "c", "d", "e", "f"].flatMap((name) => [user(name), reply(name)]);
  const exhausted = fixture(turns, 12, [tooLong, tooLong, tooLong, tooLong]);
  assert.equal(await exhausted.run(), undefined);
  assert.deepEqual(
    exhausted.calls.map((call) => sent(call).length),
    [13, 11, 9, 7],
  );
  assert.equal(exhausted.notices.length, 1);
});

test("a failed summary request leaves the summary to pi, and says why", async () => {
  const failures: [AssistantMessage | Error, RegExp][] = [
    [assistant([], { stopReason: "error", errorMessage: "overloaded" }), /overloaded/],
    [assistant([{ type: "text", text: "<summary>cut" }], { stopReason: "length" }), /length/],
    [new Error("socket closed"), /socket closed/],
  ];
  for (const [response, reason] of failures) {
    const { notices, run } = fixture(TURNS, 9, [response]);
    assert.equal(await run(), undefined);
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.message, reason);
    assert.match(notices[0]!.message, /pi's own compaction/);
    assert.equal(notices[0]!.type, "warning");
  }

  const empty = fixture(TURNS, 9, [reply("<summary> </summary>"), assistant([toolCall("read")], { stopReason: "toolUse" })]);
  assert.equal(await empty.run(), undefined);
  assert.match(empty.notices[0]!.message, /empty/);

  const failedRetry = fixture(TURNS, 9, [reply("Gamma."), assistant([], { stopReason: "error", errorMessage: "overloaded" })]);
  assert.equal(await failedRetry.run(), undefined);
  assert.match(failedRetry.notices[0]!.message, /overloaded/);
});

test("an aborted summary request cancels without a notice", async () => {
  const controller = new AbortController();
  controller.abort();
  const aborted = assistant([], { stopReason: "aborted" });
  for (const signal of [controller.signal, undefined]) {
    const { notices, run } = fixture(TURNS, 9, [aborted], { signal });
    assert.deepEqual(await run(), { cancel: true });
    assert.deepEqual(notices, []);
  }
  const thrown = fixture(TURNS, 9, [new Error("This operation was aborted")], { signal: controller.signal });
  assert.deepEqual(await thrown.run(), { cancel: true });
  assert.deepEqual(thrown.notices, []);
});
