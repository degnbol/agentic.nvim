#!/usr/bin/env node
// Lists pi's sessions and summarises one, read with pi's session reader (its
// migrations apply). Nothing is written. Runs standalone: `make pi-build`
// bundles it, with pi, to dist/session-summary.js.
//
// The session directory is pi's: $PI_CODING_AGENT_SESSION_DIR, else the
// cwd's directory under the agent directory ($PI_CODING_AGENT_DIR, default
// ~/.pi/agent). pi's `sessionDir` setting and `--session-dir` are not read.
//
//   list [cwd]
//     One JSON object per line for each session of `cwd`, or of all cwds
//     without it, newest first:
//       id            the session id
//       path          the absolute path of the session file
//       cwd           the session's working directory ("" for old sessions)
//       name          the session name; absent without one
//       firstMessage  the text of the first user message, a skill block
//                     collapsed (see collapseSkill); pi's "(no messages)"
//                     without one
//       modified      the time of the last message, unix seconds
//       parentId      the id of the session it was forked from; absent when
//                     not forked or when that session's file is gone
//       agentTask     true when an agent wrote the first user message: its
//                     parent is an `agentic-prompt-author` entry
//   search <query> [cwd]
//     The `list` rows of the sessions of `cwd`, or of all cwds without it,
//     that pi's session search (its `/resume` query) matches, in its
//     relevance order, each with one more field:
//       line          the first line of the message text (user and
//                     assistant messages, a skill block collapsed) that holds
//                     a token, a phrase or the regex of the query, trimmed;
//                     absent when only the name, id, cwd, a skill block,
//                     or a phrase or regex that spans lines matched
//                     matched
//   parent <cwd> <id>
//     The id of the session that session `id` was forked from, and a newline;
//     nothing when it was not forked or has no file yet.
//   show <cwd> <id>
//     A plain-text summary of the active branch (leaf to root) of session `id`:
//       Model: <provider>/<model id>      (absent without a model)
//       Prompts: <user messages>
//       Tool calls: <tool calls>
//     then the markdown sections, in this order, each absent when empty:
//       ## Plans edited    `- <plan id>`: the plans of plan_edit ops, and
//                          edit and write calls of files in a
//                          `.agents/plans/` directory
//       ## Files edited    `- <path>`, relative to the session cwd when under
//                          it: the other edit and write calls
//       ## First prompt    the text of the first user message, a skill
//                          block collapsed (see collapseSkill); when longer
//                          than PROMPT_LINES lines, its first PROMPT_LINES
//                          lines and the line `… <N> more lines`
//       ## Last prompt     (only with 2+ prompts) the text of the last user
//                          message, a skill block collapsed, in full
//       ## Last reply      the assistant text after the last prompt, in full
//     An edit, write or plan_edit call whose result is an error counts as a
//     tool call, not as an edit.
//
// Errors: a message on stderr, exit 1; a usage error exits 2.
//
// pi's package root loads all of pi (a 9 MB bundle), so the session manager,
// session search and config modules are imported by path.
import { createReadStream } from "node:fs";
import { basename, relative } from "node:path";
import { createInterface } from "node:readline";
import { ENV_SESSION_DIR, expandTildePath } from "./node_modules/@earendil-works/pi-coding-agent/dist/config.js";
import {
  loadEntriesFromFile,
  type SessionEntry,
  type SessionHeader,
  type SessionInfo,
  SessionManager,
} from "./node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js";
import {
  filterAndSortSessions,
  type ParsedSearchQuery,
  parseSearchQuery,
} from "./node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/session-selector-search.js";
import { PROMPT_AUTHOR_TYPE } from "./agents/prompt-author.ts";

const USAGE = "usage: session-summary list [cwd] | search <query> [cwd] | parent <cwd> <id> | show <cwd> <id>";
const EDIT_TOOLS = new Set(["edit", "write"]);
const PLAN_DIR = "/.agents/plans/";
const PROMPT_LINES = 10;

type Line = { type?: string; id?: string; parentId?: string | null; customType?: string; message?: { role?: string } };

/**
 * Reads the JSON lines of a session file in order until `done` returns true
 * or the file ends. pi offers no reader that stops early, and a full load per
 * session would make `list` read every file twice. Lines are not migrated.
 *
 * @param path The session file.
 * @param done Called with each parsed line; true stops the reading.
 */
async function scanLines(path: string, done: (line: Line) => boolean): Promise<void> {
  const stream = createReadStream(path, { encoding: "utf8" });
  try {
    for await (const text of createInterface({ input: stream, crlfDelay: Infinity })) {
      let line: Line;
      try {
        line = JSON.parse(text) as Line;
      } catch {
        continue;
      }
      if (done(line)) return;
    }
  } finally {
    stream.destroy();
  }
}

/**
 * Returns the header (first line) of a session file, unmigrated.
 *
 * @param path The session file.
 * @returns The header; undefined when the file is missing or has no header.
 */
async function readHeader(path: string): Promise<SessionHeader | undefined> {
  let header: SessionHeader | undefined;
  try {
    await scanLines(path, (line) => {
      if (line.type === "session") header = line as SessionHeader;
      return true;
    });
  } catch {
    return undefined;
  }
  return header;
}

/**
 * Whether the first user message of a session file is the child of an
 * `agentic-prompt-author` entry. Sessions from before entry ids (version 1)
 * hold no such entry, so reading the lines unmigrated gives false for them.
 *
 * @param path The session file.
 */
async function isAgentTask(path: string): Promise<boolean> {
  const authorIds = new Set<string>();
  let result = false;
  await scanLines(path, (line) => {
    if (line.type === "custom" && line.customType === PROMPT_AUTHOR_TYPE && line.id) authorIds.add(line.id);
    if (line.type !== "message" || line.message?.role !== "user") return false;
    result = typeof line.parentId === "string" && authorIds.has(line.parentId);
    return true;
  });
  return result;
}

/**
 * Returns the `list` row of a session.
 *
 * @param info pi's listing of the session.
 * @returns The row, see the file header.
 */
async function listRow(info: SessionInfo): Promise<object> {
  return {
    id: info.id,
    path: info.path,
    cwd: info.cwd,
    name: info.name,
    firstMessage: collapseSkill(info.firstMessage),
    modified: Math.floor(info.modified.getTime() / 1000),
    parentId: info.parentSessionPath === undefined ? undefined : (await readHeader(info.parentSessionPath))?.id,
    agentTask: await isAgentTask(info.path),
  };
}

/**
 * Replaces a leading skill block, as pi stores a skill invocation
 * (`<skill name="…" location="…">\n…\n</skill>\n\n<user text>`), with
 * `[skill: <name>] ` followed by the user text on the same line. The regex is
 * pi's parseSkillBlock (core/agent-session.js); importing it would bundle
 * agent-session.js and its imports.
 *
 * @param text A user message's text.
 * @returns The text with the block collapsed; other text unchanged.
 */
function collapseSkill(text: string): string {
  const match = text.match(/^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/);
  if (!match) return text;
  const userText = match[4]?.trim();
  return userText ? `[skill: ${match[1]}] ${userText}` : `[skill: ${match[1]}]`;
}

/**
 * Returns the text of a message's text blocks, joined by blank lines.
 *
 * @param content A message's content.
 */
function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block: { type?: string; text?: string }) => (block.type === "text" && block.text ? [block.text] : []))
    .join("\n\n");
}

/**
 * Returns the first line of `texts` that holds a token, a phrase or the regex
 * of `parsed`, by the rules of pi's session search: a token matches
 * literally, case-insensitive (its fuzzy matching covers only the name and
 * cwd); a phrase matches with runs of whitespace as one space. A line is
 * tested alone, so a phrase or regex that spans lines matches none.
 *
 * @param texts Message texts, in order.
 * @param parsed A query, parsed by pi's parseSearchQuery.
 * @returns The line, trimmed; undefined when no line matches.
 */
function matchedLine(texts: string[], parsed: ParsedSearchQuery): string | undefined {
  const tokens = parsed.tokens.map((t) => ({
    kind: t.kind,
    value: t.kind === "phrase" ? t.value.toLowerCase().replace(/\s+/g, " ").trim() : t.value.toLowerCase(),
  }));
  const holds = (line: string): boolean => {
    if (parsed.mode === "regex") return parsed.regex?.test(line) ?? false;
    const lower = line.toLowerCase();
    const normalized = lower.replace(/\s+/g, " ");
    return tokens.some((t) => (t.kind === "phrase" ? normalized : lower).includes(t.value));
  };
  for (const text of texts) for (const line of text.split("\n")) if (holds(line)) return line.trim();
  return undefined;
}

/**
 * Returns the text of each user and assistant message of a session file, in
 * file order, all branches, a skill block collapsed. It parses the file
 * again: pi's listing joins the texts with spaces, which loses where one
 * ends.
 *
 * @param path The session file.
 * @returns The texts.
 */
function messageTexts(path: string): string[] {
  return loadEntriesFromFile(path).flatMap((entry) =>
    entry.type === "message" && (entry.message.role === "user" || entry.message.role === "assistant")
      ? [collapseSkill(messageText(entry.message.content))]
      : [],
  );
}

/**
 * Returns the `show` summary of a session branch.
 *
 * @param branch The entries from the root to the leaf.
 * @param model The model of the branch, if any.
 * @param cwd The session cwd; edited paths under it are shown relative to it.
 * @returns The summary, see the file header.
 */
function summary(branch: SessionEntry[], model: { provider: string; modelId: string } | null, cwd: string): string {
  const prompts: string[] = [];
  let replies: string[] = [];
  const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
  const failed = new Set<string>();
  for (const entry of branch) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") {
      prompts.push(collapseSkill(messageText(message.content)));
      replies = [];
    } else if (message.role === "assistant") {
      const text = messageText(message.content);
      if (text) replies.push(text);
      for (const block of message.content)
        if (block.type === "toolCall") calls.set(block.id, { name: block.name, args: block.arguments });
    } else if (message.role === "toolResult" && message.isError) failed.add(message.toolCallId);
  }
  const plans = new Set<string>();
  const files = new Set<string>();
  for (const [id, { name, args }] of calls) {
    if (failed.has(id)) continue;
    // A call saved before plan_edit took `ops` has one op's fields at the top.
    if (name === "plan_edit") for (const op of Array.isArray(args.ops) ? args.ops : [args]) if (typeof op?.id === "string") plans.add(op.id);
    if (!EDIT_TOOLS.has(name) || typeof args.path !== "string") continue;
    if (args.path.includes(PLAN_DIR)) plans.add(basename(args.path, ".yaml"));
    else {
      const rel = relative(cwd, args.path);
      files.add(rel.startsWith("..") || rel === "" ? args.path : rel);
    }
  }
  const lines: string[] = [];
  if (model) lines.push(`Model: ${model.provider}/${model.modelId}`);
  lines.push(`Prompts: ${prompts.length}`, `Tool calls: ${calls.size}`);
  const section = (title: string, body: string) => lines.push("", `## ${title}`, "", body);
  const head = (text: string) => {
    const rows = text.trim().split("\n");
    if (rows.length <= PROMPT_LINES) return text;
    return [...rows.slice(0, PROMPT_LINES), `… ${rows.length - PROMPT_LINES} more lines`].join("\n");
  };
  if (plans.size > 0) section("Plans edited", [...plans].map((p) => `- ${p}`).join("\n"));
  if (files.size > 0) section("Files edited", [...files].map((f) => `- ${f}`).join("\n"));
  if (prompts.length > 0) section("First prompt", head(prompts[0]!));
  if (prompts.length > 1) section("Last prompt", prompts.at(-1)!);
  if (replies.length > 0) section("Last reply", replies.join("\n\n"));
  return `${lines.join("\n")}\n`;
}

/**
 * Loads a session read-only: SessionManager.open would rewrite a file that
 * needs a migration, an in-memory manager over its entries does not.
 *
 * @param path The session file.
 */
function loadSession(path: string): SessionManager {
  const entries = loadEntriesFromFile(path);
  const header = entries.find((e): e is SessionHeader => e.type === "session");
  return SessionManager.inMemory(header?.cwd || undefined, undefined, entries);
}

/** Runs the command of `args` (the arguments after the script) and returns its stdout text. */
async function main(args: string[]): Promise<string> {
  const envDir = process.env[ENV_SESSION_DIR];
  const sessionDir = envDir ? expandTildePath(envDir) : undefined;
  const [command, ...rest] = args;
  const sessions = (dir: string | undefined) =>
    dir === undefined ? SessionManager.listAll(sessionDir) : SessionManager.list(dir, sessionDir);
  if (command === "list" && rest.length <= 1) {
    const [cwd] = rest;
    const rows: string[] = [];
    for (const info of await sessions(cwd)) rows.push(`${JSON.stringify(await listRow(info))}\n`);
    return rows.join("");
  }
  const [query, searchCwd] = rest;
  if (command === "search" && query !== undefined && rest.length <= 2) {
    const parsed = parseSearchQuery(query);
    const rows: string[] = [];
    for (const info of filterAndSortSessions(await sessions(searchCwd), query, "relevance")) {
      const line = matchedLine(messageTexts(info.path), parsed);
      rows.push(`${JSON.stringify({ ...(await listRow(info)), line })}\n`);
    }
    return rows.join("");
  }
  const [cwd, id] = rest;
  if ((command === "parent" || command === "show") && cwd !== undefined && id !== undefined && rest.length === 2) {
    const path = SessionManager.findById(cwd, id, sessionDir);
    if (command === "parent") {
      const parent = path === undefined ? undefined : (await readHeader(path))?.parentSession;
      const parentId = parent === undefined ? undefined : (await readHeader(parent))?.id;
      return parentId === undefined ? "" : `${parentId}\n`;
    }
    if (path === undefined) throw new Error(`no session ${id} for ${cwd}`);
    const session = loadSession(path);
    return summary(session.getBranch(), session.buildSessionContext().model, session.getCwd());
  }
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}

try {
  process.stdout.write(await main(process.argv.slice(2)));
} catch (err) {
  process.stderr.write(`session-summary: ${(err as Error).message}\n`);
  process.exit(1);
}
