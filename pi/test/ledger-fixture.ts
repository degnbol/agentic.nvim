// Edit, write and bash calls for tests: pi's own tools run in the work
// tree, and the ledger extension (`ledger.ts`) records their results. Bash
// commands are analysed as zsh.
import { createBashTool, createEditTool, createWriteTool, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import ledgerExtension from "../ledger.ts";
import { stubPi } from "./stub-pi.ts";

/** A tool call that ran and whose result the ledger has not seen yet. */
interface Ran {
  /** Gives the result to the ledger. */
  finish: () => Promise<void>;
  id: string;
}

/**
 * Returns helpers that run edit, write and bash calls of a session.
 *
 * @param cwd The directory that relative paths resolve against.
 * @param sessionId The session id that names the snapshot chain.
 * @param append Stores a custom entry of the session.
 *
 * @returns `edit`, `write` and `bash`, which run a call in a turn of its own;
 *          `prepare`, which emits the start of a call and returns its run; `ran`,
 *          which runs a call and leaves its result to `finish`; `start`,
 *          which emits the start of a call of any tool without running it;
 *          `endTurn`, which ends the turn of the calls that `ran` ran.
 */
export function ledgerCalls(cwd: string, sessionId: string, append: (type: string, data: unknown) => void) {
  const stub = stubPi(cwd, { shellPath: "/bin/zsh" });
  stub.pi.appendEntry = append;
  (stub.ctx as { sessionManager: Partial<ExtensionContext["sessionManager"]> }).sessionManager = { getSessionId: () => sessionId };
  ledgerExtension(stub.pi);
  const tools = { edit: createEditTool(cwd), write: createWriteTool(cwd), bash: createBashTool(cwd) };
  let n_calls = 0;

  /** Emits the start of a call, and returns the run of it, as pi starts every call of a parallel batch before it runs them. */
  async function prepare(toolName: keyof typeof tools, input: Record<string, unknown>): Promise<() => Promise<Ran>> {
    const id = `${sessionId}-call${++n_calls}`;
    await stub.emit("tool_call", { toolCallId: id, toolName, input });
    return async () => {
      // pi's bash tool throws for a command that exits non-zero.
      const result = await tools[toolName].execute(id, input as never).then(
        (r) => ({ ...r, isError: false }),
        (error: Error) => ({ content: [{ type: "text", text: error.message }], details: undefined, isError: true }),
      );
      return { id, finish: async () => void (await stub.emit("tool_result", { toolCallId: id, toolName, input, ...result })) };
    };
  }
  const ran = async (toolName: keyof typeof tools, input: Record<string, unknown>) => (await prepare(toolName, input))();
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
    prepare,
    ran,
    start,
    endTurn,
    /** Runs an edit of one replacement and records it; returns the call id. */
    edit: (path: string, oldText: string, newText: string) => done(ran("edit", { path, edits: [{ oldText, newText }] })),
    /** Runs a write and records it; returns the call id. */
    write: (path: string, content: string) => done(ran("write", { path, content })),
    /** Runs a bash command and records it; returns the call id. */
    bash: (command: string) => done(ran("bash", { command })),
  };
}
