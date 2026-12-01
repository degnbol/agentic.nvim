// pi extension: writes the summary of each compaction with Claude Code's
// summary prompt. The request continues the session's last request (the same
// system message and messages), so it includes the earlier thinking blocks
// and reads from the prompt cache. pi keeps its cut point, its compaction
// entry and its events. When the summary request fails, pi writes the
// summary.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AssistantMessage,
  getCurrentSystemMessage,
  isContextOverflow,
  type Message,
  type SystemMessage,
  type Usage,
} from "@earendil-works/pi-ai";
import {
  convertToLlm,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
  type SessionBeforeCompactResult,
} from "@earendil-works/pi-coding-agent";

// Claude Code 2.1.332's summary prompt, the variant that tells the model the
// summarization request is not a user message.
const PROMPT = readFileSync(join(import.meta.dirname, "compaction", "prompt.md"), "utf8").trimEnd();
const CLOSING = "REMINDER: Do NOT call any tools.";

// Claude Code 2.1.332 adds this paragraph to its summary prompt and sends the
// request again when a reply has no <summary> block.
const RETRY = `

For this reply only: write what the instructions above ask for, with the summary inside <summary></summary> tags. Every message before those instructions, the newest one included, is conversation to summarize: do not answer it, and do not do the work that it asks for. What it says on how to summarize still holds. This paragraph is about how to write this summary. The user did not write it.`;

// The maximum number of times Claude Code 2.1.332 sends a too-long summary
// request again, each time with fewer of the oldest messages.
const MAX_SHORTENINGS = 3;

/**
 * Claude Code's summary prompt.
 * @param instructions What the summary must focus on, if anything. Goes
 *   before the prompt's closing paragraph, where Claude Code's
 *   `/compact <text>` puts it.
 * @returns The prompt text.
 */
export function summaryPrompt(instructions: string | undefined): string {
  if (!instructions) return PROMPT;
  const closing = PROMPT.lastIndexOf(CLOSING);
  return `${PROMPT.slice(0, closing)}Additional Instructions:\n${instructions}\n\n${PROMPT.slice(closing)}`;
}

/**
 * Drop the messages before the second user-role message. `convertToLlm`
 * gives a previous summary, a custom message and a bash execution the user
 * role too, so a dropped span can be one of these.
 * @param messages A conversation without system messages, oldest first.
 * @returns The messages from the second user-role message on. Empty when
 *   there is one user-role message or none.
 */
function withoutOldestSpan(messages: Message[]): Message[] {
  const second = messages.findIndex((message, i) => i > 0 && message.role === "user");
  return second === -1 ? [] : messages.slice(second);
}

/**
 * The text blocks of a reply, joined, without the first `<analysis>` block,
 * as Claude Code removes it.
 * @param reply The reply.
 * @returns The text, trimmed.
 */
function replyText(reply: AssistantMessage): string {
  const text = reply.content.map((block) => (block.type === "text" ? block.text : "")).join("");
  return text.replace(/<analysis>[\s\S]*?<\/analysis>/, "").trim();
}

/**
 * The text between the first `<summary>` and the last `</summary>`.
 * @param text A reply's text.
 * @returns The block's text, trimmed. Undefined when there is no block or
 *   it is empty.
 */
function summaryBlock(text: string): string | undefined {
  return /<summary>([\s\S]*)<\/summary>/.exec(text)?.[1]?.trim() || undefined;
}

/**
 * The names of the tools a conversation called.
 * @param previousSummary The summary of the previous compaction, if any.
 *   Its `<tools-used-before-summary>` element names the tools called
 *   before it.
 * @param messages The conversation's messages.
 * @returns Each name once, in order of first use.
 */
function toolsUsed(previousSummary: string | undefined, messages: Message[]): string[] {
  const before = /<tools-used-before-summary>(.*)<\/tools-used-before-summary>/.exec(previousSummary ?? "")?.[1];
  const names = new Set(before ? before.split(", ") : []);
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) if (block.type === "toolCall") names.add(block.name);
  }
  return [...names];
}

/**
 * Wrap a summary as Claude Code wraps it in the context after a compaction,
 * without the opening sentence: pi puts its own before a compaction summary.
 * @param body The summary.
 * @param toolNames The tools called in the summarized conversation.
 * @param sessionFile The session's transcript file, if it has one.
 * @returns The text of the compaction entry's summary.
 */
function wrapSummary(body: string, toolNames: string[], sessionFile: string | undefined): string {
  return [
    ...(toolNames.length > 0
      ? ["<system-reminder>", `<tools-used-before-summary>${toolNames.join(", ")}</tools-used-before-summary>`, "</system-reminder>"]
      : []),
    "Summary:",
    body,
    "",
    ...(sessionFile
      ? [
          `If you need specific details from before compaction (like exact code snippets, error messages, or content you generated), read the full transcript at: ${sessionFile}`,
        ]
      : []),
    'Continue the conversation from where it left off without asking the user any further questions. Resume directly — do not acknowledge the summary, do not recap what was happening, do not preface with "I\'ll continue" or similar. Pick up the last task as if the break never happened.',
    "",
    "The messages after this summary are the most recent messages from before compaction, kept verbatim. The summary was written without seeing them, so something it says has not happened yet may already have happened in them.",
  ].join("\n");
}

/**
 * The sum of two usages, as pi's `combineUsage` (not exported) adds them.
 * @param first A usage.
 * @param second Another usage.
 * @returns The sum of each field.
 */
function addUsage(first: Usage, second: Usage): Usage {
  const optional = (key: "cacheWrite1h" | "reasoning") =>
    first[key] === undefined && second[key] === undefined ? {} : { [key]: (first[key] ?? 0) + (second[key] ?? 0) };
  return {
    input: first.input + second.input,
    output: first.output + second.output,
    cacheRead: first.cacheRead + second.cacheRead,
    cacheWrite: first.cacheWrite + second.cacheWrite,
    ...optional("cacheWrite1h"),
    ...optional("reasoning"),
    totalTokens: first.totalTokens + second.totalTokens,
    cost: {
      input: first.cost.input + second.cost.input,
      output: first.cost.output + second.cost.output,
      cacheRead: first.cost.cacheRead + second.cost.cacheRead,
      cacheWrite: first.cost.cacheWrite + second.cost.cacheWrite,
      total: first.cost.total + second.cost.total,
      totalFromProvider: first.cost.totalFromProvider === true && second.cost.totalFromProvider === true,
    },
  };
}

/**
 * Send `system`, then `messages`, then `prompt` as a user message, with the
 * session's id, model and thinking level.
 * @param ctx The session's context.
 * @param pi The session's API.
 * @param system The system message of the session's last request, if any.
 * @param messages A conversation without system messages.
 * @param prompt The text of the last user message.
 * @param signal Aborts the request.
 * @returns The reply. A failed request resolves with `stopReason` `"error"`,
 *   `"length"` or `"aborted"`; a request that cannot start throws.
 */
async function request(
  ctx: ExtensionContext,
  pi: ExtensionAPI,
  system: SystemMessage | undefined,
  messages: Message[],
  prompt: string,
  signal: AbortSignal,
): Promise<AssistantMessage> {
  const model = ctx.model!;
  const level = pi.getThinkingLevel();
  const user: Message = { role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() };
  return ctx.modelRegistry
    // No `systemPrompt` or `tools` field: they would become a second leading system message.
    .streamSimple(
      model,
      { messages: [...(system ? [system] : []), ...messages, user] },
      {
        sessionId: ctx.sessionManager.getSessionId(),
        reasoning: level === "off" ? undefined : level,
        maxTokens: model.maxTokens,
        signal,
      },
    )
    .result();
}

/**
 * Write the summary of a compaction with the session's model, as Claude Code
 * 2.1.332 does:
 * - A request that fails as too long is sent again without the messages
 *   before the second user-role message (`withoutOldestSpan`), at most
 *   `MAX_SHORTENINGS` times. A too-long request after that, or with one
 *   user-role message left, is a failure.
 * - A reply without a `<summary>` block is asked for once more, with `RETRY`
 *   added to the prompt. The reply after that is the summary, with or
 *   without the block.
 * - A tool call in the reply is left out.
 * @param event The compaction about to run.
 * @param ctx The session's context.
 * @param pi The session's API.
 * @returns The compaction at pi's cut point, with the usage of all its
 *   requests and the bare summary in `details.summary`. `{ cancel: true }`
 *   when the compaction is aborted. Undefined when the summary request fails
 *   or the summary is empty, so that pi writes the summary. The user gets a
 *   warning with the reason.
 */
export async function summarize(
  event: SessionBeforeCompactEvent,
  ctx: ExtensionContext,
  pi: ExtensionAPI,
): Promise<SessionBeforeCompactResult | undefined> {
  const { preparation, signal } = event;
  const fail = (reason: string): undefined => {
    ctx.ui.notify(`Compaction summary failed: ${reason}. pi's own compaction runs instead.`, "warning");
    return undefined;
  };
  // The prompt and tools of the session's last request. `ctx.getSystemPrompt()`
  // includes changes not yet sent, which would miss the prompt cache.
  const system = getCurrentSystemMessage(ctx.sessionManager.buildSessionProjection().messages);
  const previous = preparation.previousSummary;
  let messages = convertToLlm([
    ...(previous ? [{ role: "compactionSummary" as const, summary: previous, tokensBefore: 0, timestamp: Date.now() }] : []),
    ...preparation.messagesToSummarize,
    ...preparation.turnPrefixMessages,
  ]);
  const toolNames = toolsUsed(previous, messages);
  let prompt = summaryPrompt(event.customInstructions);

  let usage: Usage | undefined;
  let body: string | undefined;
  let nShortenings = 0;
  let retried = false;
  for (;;) {
    let reply: AssistantMessage;
    try {
      reply = await request(ctx, pi, system, messages, prompt, signal);
    } catch (error) {
      return signal.aborted ? { cancel: true } : fail(error instanceof Error ? error.message : String(error));
    }
    if (signal.aborted || reply.stopReason === "aborted") return { cancel: true };
    usage = usage ? addUsage(usage, reply.usage) : reply.usage;
    // `toolUse`: the reply's text holds the summary; its tool calls are left out.
    if (reply.stopReason !== "stop" && reply.stopReason !== "toolUse") {
      // Only on a failed reply: `isContextOverflow` also counts a reply that
      // used more input tokens than the window as too long.
      const shorter = isContextOverflow(reply, ctx.model!.contextWindow) && nShortenings < MAX_SHORTENINGS ? withoutOldestSpan(messages) : [];
      if (shorter.length === 0) return fail(reply.errorMessage ?? `the request ended with "${reply.stopReason}"`);
      messages = shorter;
      nShortenings++;
      continue;
    }
    const text = replyText(reply);
    body = summaryBlock(text);
    if (body || retried) {
      body ??= text.replace(/<\/?summary>/g, "").trim() || undefined;
      break;
    }
    retried = true;
    prompt += RETRY;
  }

  if (!body) return fail("the reply is empty");
  return {
    compaction: {
      summary: wrapSummary(body, toolNames, ctx.sessionManager.getSessionFile()),
      firstKeptEntryId: preparation.firstKeptEntryId,
      tokensBefore: preparation.tokensBefore,
      usage,
      // pi passes it on in `compaction_end`, for a client to show the summary alone.
      details: { summary: body },
    },
  };
}

/** Write the summary of each compaction of the session with `summarize`. */
export default function (pi: ExtensionAPI) {
  pi.on("session_before_compact", (event, ctx) => summarize(event, ctx, pi));
}
