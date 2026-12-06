// Opening a session in pi with the plugin's extensions must not write to its
// file: agentic.nvim forks a session by starting a second process on it while
// the first may still run. Starts the real pi (this package's devDependency)
// in RPC mode, with pi's agent and session directories in a temp dir.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { assistant, user } from "./session-fixture.ts";

const PI_DIR = join(import.meta.dirname, "..");

/**
 * The extensions that agentic.nvim passes with `--extension`: `EXTENSIONS`
 * and `OPTIONAL_EXTENSIONS` in lua/agentic/pi/pi_client.lua; and the
 * extensions of this pi package (package.json `pi.extensions`), which a user
 * installs in pi.
 */
const EXTENSIONS = [
  "dist/permissions.js",
  "agents.ts",
  "bash.ts",
  "compaction.ts",
  "environment.ts",
  "prompt.ts",
  "tool-timings.ts",
  "views.ts",
  "dist/plans.js",
  ...readdirSync(join(PI_DIR, "extensions")).map((name) => `extensions/${name}/index.ts`),
]
  .map((path) => join(PI_DIR, path))
  .filter((path) => existsSync(path));

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "open-no-write-")));
after(() => rmSync(tmp, { recursive: true, force: true }));

/**
 * Starts pi in RPC mode on session `id` in `cwd`, waits for its answer to
 * get_state, then closes its stdin and waits for it to exit.
 *
 * @param cwd The working directory of pi.
 * @param id The session id.
 * @param env The environment of pi.
 * @returns The get_state response.
 */
async function openAndClose(cwd: string, id: string, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  const args = ["--mode", "rpc", ...EXTENSIONS.flatMap((path) => ["--extension", path])];
  args.push("--agentic-editor", "Neovim test", "--agentic-inject", "{}", "--session", id);
  const child = spawn(join(PI_DIR, "node_modules/.bin/pi"), args, { cwd, env, stdio: ["pipe", "pipe", "inherit"] });
  const exited = new Promise((done) => child.on("exit", done));
  child.stdin.write(`${JSON.stringify({ id: "state", type: "get_state" })}\n`);
  let response: Record<string, unknown> | undefined;
  for await (const line of createInterface({ input: child.stdout })) {
    const message = JSON.parse(line) as Record<string, unknown>;
    if (message.type === "response" && message.id === "state") {
      response = message;
      break;
    }
  }
  child.stdin.end();
  const timer = setTimeout(() => child.kill(), 10000);
  await exited;
  clearTimeout(timer);
  assert.ok(response, "pi exited before it answered get_state");
  return response;
}

test("opening a session leaves its file unchanged", { timeout: 60000 }, async () => {
  const cwd = join(tmp, "project");
  const agentDir = join(tmp, "agent");
  const docs = join(tmp, "docs");
  mkdirSync(cwd);
  mkdirSync(agentDir);
  mkdirSync(docs);
  // A doc file that the cwd triggers, so doc-hints has a hint at session start.
  writeFileSync(join(docs, "project.md"), `---\ntriggers:\n  paths: ["${cwd}/**"]\n---\nA doc.\n`);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ docHints: { roots: [docs] } }));
  const sessionDir = join(tmp, "sessions");
  const session = SessionManager.create(cwd, sessionDir);
  // As pi starts a new session. pi appends a thinking level to an opened
  // session without one (sessions of older pi versions).
  session.appendModelChange("test", "model");
  session.appendThinkingLevelChange("off");
  session.appendMessage(user("a prompt"));
  session.appendMessage(assistant({ type: "text", text: "an answer" }));
  const file = session.getSessionFile()!;
  const before = readFileSync(file, "utf8");

  const env = { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: sessionDir };
  const response = await openAndClose(cwd, session.getSessionId(), env);

  assert.equal(response.success, true, JSON.stringify(response));
  assert.equal((response.data as { sessionId?: string }).sessionId, session.getSessionId());
  assert.equal(readFileSync(file, "utf8"), before);
});
