// The live agents of this user: each pi process in TUI or RPC mode that loads
// this extension joins a directory of agents (./directory.ts) and takes notes
// from the others on its own socket. Tools: list_agents and send_message. The
// command `/agent-message <JSON of a Note>` takes a note from the host. On
// pi.events, it emits `agents:self` {id, parent} at each session start, and
// adds the fields emitted on `agents:entry` to this agent's entry.
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Server } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { Type } from "typebox";
import { formatMs } from "../../lib/duration.ts";
import { makePrivateDir } from "../../lib/private-dir.ts";
import { probe, ReplyError, send, serve } from "../../lib/socket.ts";
import { Delivery, type Note, peerNote } from "./delivery.ts";
import { agentsDir, type Entry, gitFacts, liveEntries, removeEntry, socketPath, writeEntry } from "./directory.ts";

/** The custom message type of the list of agents in the repository at the first prompt. */
const PEERS_TYPE = "agent-peers";

/** What this extension emits on `agents:self` at each session start. */
export type Self = { id: string; parent?: string };

/** How long a send waits for the receiver's acknowledgement. */
const ACK_MS = 5000;

/** How long a send retries while the receiving process lives but does not answer, as between two of its sessions. */
const RETRY_MS = 10000;

/** The reply of an agent whose pi is between two sessions. */
const BETWEEN_SESSIONS = "Between two sessions.";

/** The pause between two tries of a send. */
const RETRY_PAUSE_MS = 250;

const LIST_DESCRIPTION =
  "List the live agents other than you: pi sessions of this user in Neovim chats and pi TUIs, grouped by git repository, yours first. " +
  "Call it before send_message, to find the recipient, and before work on files that another agent may be editing.";

const SEND_DESCRIPTION =
  "Send `text` to the live agent with id `to` (list_agents lists them). It starts a turn in that agent when it is idle. " +
  "To a busy agent, `deliver_as` follow_up (the default) gives it when its run ends; steer gives it after its current tool calls. " +
  "Does not wait for a reply.";

/**
 * Returns one line about `entry`.
 * @param entry A live agent.
 * @param now The time, in ms since the epoch.
 * @returns The line.
 */
function row(entry: Entry, now: number): string {
  const facts = [
    entry.state,
    entry.branch && `branch ${entry.branch}`,
    `cwd ${entry.cwd}`,
    entry.parent && `spawned by ${entry.parent}`,
    `host ${entry.host}`,
    `active ${formatMs(Math.max(0, now - entry.active))} ago`,
  ];
  const title = entry.title ? ` "${entry.title}"` : "";
  return `- ${entry.id}${title}: ${facts.filter(Boolean).join(", ")}`;
}

/**
 * Returns `entries` sorted by main work tree: `main` first, other
 * repositories by path, agents outside a repository last. The sort is stable.
 * @param entries Live agents.
 * @param main The main work tree to put first, if any.
 * @returns The sorted entries.
 */
function byRepo(entries: readonly Entry[], main: string | undefined): Entry[] {
  const rank = (key: string | undefined) => (key === main ? 0 : key === undefined ? 2 : 1);
  return entries.toSorted((a, b) => rank(a.main) - rank(b.main) || (a.main ?? "").localeCompare(b.main ?? ""));
}

/**
 * Returns `entries` as lines under a heading for each main work tree, in
 * the order of their first entries.
 * @param entries Live agents.
 * @param now The time, in ms since the epoch.
 * @returns The text.
 */
function listing(entries: readonly Entry[], now: number): string {
  return [...Map.groupBy(entries, (e) => e.main)]
    .map(([main, group]) => `${main ?? "Outside a git repository"}:\n${group.map((e) => row(e, now)).join("\n")}`)
    .join("\n\n");
}

/** Whether `branch` holds a user prompt or an agent-peers message. */
function pastFirstPrompt(branch: readonly SessionEntry[]): boolean {
  return branch.some(
    (e) => (e.type === "message" && e.message.role === "user") || (e.type === "custom_message" && e.customType === PEERS_TYPE),
  );
}

export default function (pi: ExtensionAPI) {
  pi.registerFlag("agent-parent", {
    description: "The id of the agent that spawned this one.",
    type: "string",
  });
  pi.registerFlag("agentic-nvim-server", {
    description: "The server address of the Neovim that hosts pi.",
    type: "string",
  });
  const flag = (name: string) => {
    const value = pi.getFlag(name);
    return typeof value === "string" ? value : undefined;
  };

  const dir = agentsDir();
  /** The context of the current session. Set at its start. */
  let ctx: ExtensionContext | undefined;
  const delivery = new Delivery(pi, () => ctx?.isIdle() ?? true);
  let server: Server | undefined;
  /** This agent's entry, while it has joined. */
  let entry: Entry | undefined;
  /** Fields from other extensions. The entry's own fields take precedence. */
  const fields: Record<string, unknown> = {};
  /** The last write, so writes land in order. */
  let writing: Promise<void> = Promise.resolve();

  /**
   * Updates this agent's entry with `changes` and writes it. No-op when the
   * agent has not joined.
   * @param changes The fields to replace.
   */
  const update = (changes: Partial<Entry>) => {
    if (entry === undefined) return;
    entry = { ...entry, ...changes };
    const written: Entry = { ...fields, ...entry };
    writing = writing
      .then(() => writeEntry(dir, written))
      .catch((error: Error) => ctx?.ui.notify(`Could not update the live agent entry: ${error.message}`, "warning"));
  };

  pi.events.on("agents:entry", (data) => {
    if (typeof data !== "object" || data === null) return;
    Object.assign(fields, data);
    update({});
  });

  pi.on("session_start", async (_event, c) => {
    const id = c.sessionManager.getSessionId();
    const parent = flag("agent-parent");
    pi.events.emit("agents:self", { id, parent } satisfies Self);
    if (c.mode === "print" || c.mode === "json") return;
    ctx = c;
    try {
      await makePrivateDir(dir);
      server = await serve(socketPath(dir, process.pid), (message) => {
        // The sender retries: the next session takes it.
        if (entry === undefined) throw new Error(BETWEEN_SESSIONS);
        delivery.deliver(peerNote(message));
      });
    } catch (error) {
      c.ui.notify(`Not listed as a live agent: ${(error as Error).message}`, "warning");
      return;
    }
    const now = Date.now();
    entry = {
      id,
      title: pi.getSessionName(),
      cwd: c.cwd,
      ...(await gitFacts(c.cwd)),
      state: c.isIdle() ? "idle" : "busy",
      parent,
      host: flag("agentic-nvim-server") ?? c.mode,
      pid: process.pid,
      started: now,
      active: now,
    };
    update({});
    await writing;
  });

  // Only a quit removes the entry. On a session replacement the entry stays
  // while the socket refuses, so a sender retries until the next session
  // binds and rewrites it.
  pi.on("session_shutdown", async (event) => {
    entry = undefined;
    ctx = undefined;
    const closed = new Promise((done) => (server ? server.close(done) : done(undefined)));
    server = undefined;
    await writing;
    await closed;
    if (event.reason === "quit") await removeEntry(dir, process.pid);
  });

  pi.on("session_info_changed", (event) => update({ title: event.name }));

  pi.on("agent_start", () => {
    delivery.startRun();
    update({ state: "busy", active: Date.now() });
  });

  pi.on("agent_settled", async (_event, c) => {
    delivery.settle();
    update({ state: "idle", active: Date.now(), ...(await gitFacts(c.cwd)) });
  });

  pi.on("before_agent_start", async (_event, c) => {
    if (entry?.main === undefined || entry.parent !== undefined || pastFirstPrompt(c.sessionManager.getBranch())) return;
    const main = entry.main;
    const peers = (await liveEntries(dir, probe)).filter((e) => e.pid !== process.pid && e.main === main);
    if (peers.length === 0) return;
    const text =
      "Other agents work in this repository now. Coordinate with them through send_message before you edit files they may hold.\n\n" +
      listing(peers, Date.now());
    return { message: { customType: PEERS_TYPE, content: text, display: true, details: { text } } };
  });

  pi.registerCommand("agent-message", {
    description: "Deliver a note from another agent (JSON {customType, text, from, title?, cwd?, deliverAs?}).",
    handler: async (args) => delivery.deliver(JSON.parse(args) as Note),
  });

  pi.registerTool({
    name: "list_agents",
    label: "List agents",
    description: LIST_DESCRIPTION,
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, c) {
      const main = entry?.main ?? (await gitFacts(c.cwd)).main;
      const others = byRepo(
        (await liveEntries(dir, probe)).filter((e) => e.pid !== process.pid),
        main,
      );
      const text = others.length === 0 ? "No other live agents." : listing(others, Date.now());
      return { content: [{ type: "text", text }], details: others };
    },
  });

  pi.registerTool({
    name: "send_message",
    label: "Send message",
    description: SEND_DESCRIPTION,
    parameters: Type.Object({
      to: Type.String({ description: "The receiving agent's id." }),
      text: Type.String(),
      deliver_as: Type.Optional(Type.Enum(["steer", "follow_up"], { description: "When a busy agent gets it. Default follow_up." })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, c) {
      if (params.to === c.sessionManager.getSessionId()) throw new Error("That is your own id.");
      const message = {
        text: params.text,
        from: c.sessionManager.getSessionId(),
        title: pi.getSessionName(),
        cwd: c.cwd,
        deliverAs: params.deliver_as === "steer" ? "steer" : "followUp",
      };
      const deadline = Date.now() + RETRY_MS;
      for (;;) {
        if (signal?.aborted) throw new Error("Sending was aborted.");
        // No probe: a process between two sessions refuses for a moment.
        const target = (await liveEntries(dir, async () => true)).find((e) => e.id === params.to);
        if (target === undefined) throw new Error(`No live agent with id ${params.to}. list_agents lists the live agents.`);
        try {
          await send(socketPath(dir, target.pid), message, ACK_MS);
          break;
        } catch (error) {
          const reason = (error as Error).message;
          if (error instanceof ReplyError && reason !== BETWEEN_SESSIONS) throw new Error(`Agent ${params.to} refused the message: ${reason}`);
          if (Date.now() >= deadline || signal?.aborted) throw new Error(`Agent ${params.to} did not take the message: ${reason}`);
          await sleep(RETRY_PAUSE_MS, undefined, { signal }).catch(() => {});
        }
      }
      return { content: [{ type: "text", text: `Sent to agent ${params.to}.` }], details: {} };
    },
  });
}
