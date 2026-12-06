// web_search: one WebSearch call of Claude Code, through the Agent SDK of the
// pi-claude-bridge install (https://github.com/elidickinson/pi-claude-bridge):
// the same SDK version and Claude Code login as the bridge, without a second
// copy of its binary.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const MODEL = "claude-haiku-5-5";

/** The fields of an Agent SDK content block that this module reads. */
interface ContentBlock {
  type: string;
  text?: string;
  is_error?: boolean;
  content?: string | ContentBlock[];
}

/** The fields of an Agent SDK message that this module reads. */
interface SdkMessage {
  type: string;
  subtype?: string;
  result?: string;
  message?: { content: string | ContentBlock[] };
}

/** The Agent SDK's `query` function, reduced to the parameters and return members this module uses. */
export type Query = (params: { prompt: string; options: Record<string, unknown> }) => AsyncIterable<SdkMessage> & { close(): void };

/**
 * Loads the Agent SDK's `query` from the pi-claude-bridge install in pi's
 * agent directory.
 *
 * @param agentDir pi's agent directory, which holds global npm packages in `npm/`.
 *
 * @returns `query`, or undefined when the SDK is not installed.
 *
 * @throws {Error} The SDK is installed and does not load.
 */
export async function loadQuery(agentDir: string): Promise<Query | undefined> {
  const sdk = join(agentDir, "npm/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs");
  if (!existsSync(sdk)) return undefined;
  return ((await import(pathToFileURL(sdk).href)) as { query: Query }).query;
}

/**
 * Returns a WebSearch tool result as a list of links (title, then URL),
 * then the summary of the search model. Drops Claude Code's reminder to
 * cite the links.
 *
 * @param result The text of the WebSearch tool result.
 *
 * @returns The formatted result, or `result` unchanged when it has no `Links:` line.
 */
export function formatSearchResult(result: string): string {
  const match = result.match(/^Links: (\[.*\])$/m);
  if (!match) return result;
  const links = (JSON.parse(match[1]) as { title: string; url: string }[]).map((link) => `- ${link.title}\n  ${link.url}`);
  const summary = result
    .slice((match.index ?? 0) + match[0].length)
    .replace(/\n*REMINDER: You MUST include the sources[^\n]*\n*$/, "")
    .trim();
  return [links.join("\n"), summary].filter(Boolean).join("\n\n");
}

/**
 * Runs one web search with Claude Code's WebSearch tool.
 *
 * @param query The Agent SDK's `query` function.
 * @param search The WebSearch input.
 * @param search.query The search query.
 * @param search.allowed_domains Only results from these domains. Unset for
 *                               no filter.
 * @param search.blocked_domains No results from these domains. Unset for no
 *                               filter.
 * @param cwd The working directory of the Claude Code process.
 * @param signal Aborts the search.
 *
 * @returns The result links (title, then URL), then the summary of the search model.
 *
 * @throws {Error} WebSearch returned an error, the search model made no WebSearch
 *                 call, or Claude Code failed or ended without a result.
 */
export async function webSearch(
  query: Query,
  search: { query: string; allowed_domains?: string[]; blocked_domains?: string[] },
  cwd: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const sdkQuery = query({
    prompt: `Call WebSearch once with exactly this input, then stop:\n${JSON.stringify(search)}`,
    options: {
      cwd,
      abortController: abort,
      env: { ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "0" },
      tools: ["WebSearch"],
      allowedTools: ["WebSearch"],
      settingSources: [],
      settings: { autoMemoryEnabled: false },
      skills: [],
      strictMcpConfig: true,
      persistSession: false,
      model: MODEL,
      maxTurns: 2,
      systemPrompt: "You run one web search with the WebSearch tool and pass the input through unchanged.",
    },
  });
  try {
    for await (const message of sdkQuery) {
      if (message.type === "user") {
        const content = message.message?.content;
        const block = Array.isArray(content) ? content.find((b) => b.type === "tool_result") : undefined;
        if (!block) continue;
        const text = typeof block.content === "string" ? block.content : (block.content ?? []).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("");
        if (block.is_error) throw new Error(`WebSearch failed: ${text}`);
        return formatSearchResult(text);
      }
      if (message.type === "result") throw new Error(message.subtype === "success" ? `No WebSearch call: ${message.result}` : `Claude Code failed: ${message.subtype}`);
    }
    throw new Error("Claude Code ended without a WebSearch result.");
  } finally {
    signal?.removeEventListener("abort", stop);
    sdkQuery.close();
  }
}
