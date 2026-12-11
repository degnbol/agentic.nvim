// A stub of pi's extension API and handler context for tests: records the
// handlers, the tools, the commands, the sent messages, the notifications and
// the aborts, and keeps the session entries in one array that
// `buildContextEntries` and `getBranch` return. `getFlag` reads `flags`. `exec` runs the command; it is not a stub.
// `events` is an event bus that, as pi's, does not await its listeners.
import type { ExecResult, ExtensionAPI, ExtensionContext, RegisteredCommand, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

/**
 * Returns a stub extension API and context.
 *
 * @param cwd The context's working directory.
 * @param settings What `pi.getSettings()` returns.
 * @param skills The `SKILL.md` paths of the skill commands that `pi.getCommands()` returns.
 *
 * @returns `pi` and `ctx`; `flags`, the flag values by name, mutable;
 *          `handlers`, the registered handlers by event;
 *          `entries`, the active context entries, mutable; `sent`
 *          and `notes`, the `sendMessage` messages and `notify` texts; `tools`,
 *          the registered tools by name; `commands`, the registered commands by
 *          name; `aborts`, which returns the number of `ctx.abort` calls; `emit`,
 *          which runs the handlers of an event and returns the last defined result;
 *          `assistantMessage`, which appends an assistant message with tool calls
 *          of the given ids; `readCall`, which appends a read call of a path
 *          and its result.
 */
export function stubPi(cwd: string, settings: object = {}, skills: string[] = []) {
  const handlers = new Map<string, Handler[]>();
  const entries: unknown[] = [];
  const sent: { customType: string; content: string; details?: unknown }[] = [];
  const notes: string[] = [];
  const tools = new Map<string, ToolDefinition>();
  const commands = new Map<string, Omit<RegisteredCommand, "name" | "sourceInfo">>();
  let n_aborts = 0;
  const flags = new Map<string, boolean | string>();
  const bus = new EventEmitter();
  const pi = {
    on: (event: string, handler: Handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    events: {
      emit: (channel: string, data: unknown) => void bus.emit(channel, data),
      // pi's wrapper (`event-bus.js`): a listener runs synchronously up to its first `await`.
      on: (channel: string, listener: (data: unknown) => unknown) => {
        const safe = async (data: unknown) => {
          try {
            await listener(data);
          } catch {}
        };
        bus.on(channel, safe);
        return () => bus.off(channel, safe);
      },
    },
    appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
    sendMessage: (message: (typeof sent)[number]) => sent.push(message),
    getSettings: () => settings,
    registerFlag: () => {},
    getFlag: (name: string) => flags.get(name),
    getSessionName: () => undefined,
    getCommands: () => skills.map((path) => ({ name: `skill:${path}`, source: "skill", sourceInfo: { path, source: "local", scope: "user", origin: "top-level" } })),
    registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: Omit<RegisteredCommand, "name" | "sourceInfo">) => commands.set(name, command),
    exec,
  } as unknown as ExtensionAPI;
  const ctx = {
    cwd,
    mode: "rpc",
    isIdle: () => true,
    sessionManager: { buildContextEntries: () => entries, getBranch: () => entries, getSessionId: () => "stub-session" },
    ui: { notify: (text: string) => notes.push(text) },
    abort: () => n_aborts++,
  } as unknown as ExtensionContext;
  async function emit(event: string, payload: object): Promise<unknown> {
    let result: unknown;
    for (const handler of handlers.get(event) ?? []) result = (await handler({ type: event, ...payload }, ctx)) ?? result;
    return result;
  }
  function assistantMessage(...ids: string[]) {
    const content = ids.map((id) => ({ type: "toolCall", id, name: "edit", arguments: {} }));
    entries.push({ type: "message", message: { role: "assistant", content } });
  }
  function readCall(id: string, path: string, isError = false) {
    entries.push({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id, name: "read", arguments: { path } }] } });
    entries.push({ type: "message", message: { role: "toolResult", toolCallId: id, toolName: "read", isError } });
  }
  return { pi, ctx, flags, handlers, entries, sent, notes, tools, commands, aborts: () => n_aborts, emit, assistantMessage, readCall };
}

/** Runs `command` with `args` without a shell, as `pi.exec` does. */
function exec(command: string, args: string[], options: { cwd?: string } = {}): Promise<ExecResult> {
  return new Promise((done) => {
    execFile(command, args, { cwd: options.cwd, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
      done({ stdout, stderr, code, killed: false, truncated: false });
    });
  });
}
