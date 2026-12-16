// Edit, write and bash calls for tests: pi's own edit and write tools run in
// the work tree, a function stands for a bash command, and the ledger
// extension (`ledger.ts`) records their results.
import { createEditTool, createWriteTool, type ExtensionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import ledgerExtension from "../ledger.ts";
import { stubPi } from "./stub-pi.ts";

/** A tool call that ran and whose result the ledger has not seen yet. */
interface Ran {
  /** Gives the result to the ledger. */
  finish: () => Promise<void>;
  id: string;
}

/**
 * Returns helpers that run edit and write calls of a session.
 *
 * @param cwd The directory that relative paths resolve against.
 * @param sessionId The session id that names the snapshot chain.
 * @param append Stores a custom entry of the session.
 *
 * @returns `edit`, `write` and `bash`, which run a call in a turn of its
 *          own; `ran` and `ranBash`, which run a call and leave its result to
 *          `finish`; `start`, which emits the start of a call of any tool
 *          without running it; `endTurn`, which ends the turn of the calls
 *          that `ran` ran.
 */
export function ledgerCalls(cwd: string, sessionId: string, append: (type: string, data: unknown) => void) {
  const stub = stubPi(cwd);
  const entries: SessionEntry[] = [];
  stub.pi.appendEntry = (type: string, data: unknown) => {
    entries.push({ type: "custom", customType: type, data } as SessionEntry);
    append(type, data);
  };
  (stub.ctx as { sessionManager: Partial<ExtensionContext["sessionManager"]> }).sessionManager = { getSessionId: () => sessionId, getBranch: () => entries };
  ledgerExtension(stub.pi);
  const tools = { edit: createEditTool(cwd), write: createWriteTool(cwd) };
  let n_calls = 0;
  /** Emits a call's result and then the end of its execution, as pi does. */
  const finish = async (result: { toolCallId: string; toolName: string } & Record<string, unknown>) => {
    await stub.emit("tool_result", result);
    await stub.emit("tool_execution_end", { toolCallId: result.toolCallId, toolName: result.toolName, result, isError: false });
  };

  async function ran(toolName: "edit" | "write", input: Record<string, unknown>): Promise<Ran> {
    const id = `${sessionId}-call${++n_calls}`;
    await stub.emit("tool_call", { toolCallId: id, toolName, input });
    const result = await tools[toolName].execute(id, input as never);
    return { id, finish: () => finish({ toolCallId: id, toolName, input, ...result, isError: false }) };
  }
  /** Emits the start of a bash call, runs `command` in its place, and leaves its result to `finish`. */
  async function ranBash(command: () => void): Promise<Ran> {
    const id = `${sessionId}-call${++n_calls}`;
    const input = { command: "test" };
    await stub.emit("tool_call", { toolCallId: id, toolName: "bash", input });
    command();
    return { id, finish: () => finish({ toolCallId: id, toolName: "bash", input, content: [], isError: false }) };
  }
  const start = async (toolName: string, input: Record<string, unknown>, parentToolCallId?: string) =>
    void (await stub.emit("tool_call", { toolCallId: `${sessionId}-call${++n_calls}`, toolName, input, parentToolCallId }));
  const endTurn = async () => void (await stub.emit("turn_end", { toolResults: [] }));
  const done = async (call: Promise<Ran>) => {
    const { id, finish } = await call;
    await finish();
    await endTurn();
    return id;
  };
  return {
    ran,
    ranBash,
    start,
    endTurn,
    /** Runs an edit of one replacement and records it; returns the call id. */
    edit: (path: string, oldText: string, newText: string) => done(ran("edit", { path, edits: [{ oldText, newText }] })),
    /** Runs a write and records it; returns the call id. */
    write: (path: string, content: string) => done(ran("write", { path, content })),
    /** Runs `command` as a bash call and records it; returns the call id. */
    bash: (command: () => void) => done(ranBash(command)),
  };
}
