import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { BeforeAgentStartEventResult, ExecResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import register, { EDITOR_FLAG, STATE_TYPE } from "./environment.ts";

type Options = { sections: Record<string, string> };
type Handler = (
  event: { systemPromptOptions: Options },
  ctx: { cwd: string },
) => Promise<BeforeAgentStartEventResult | undefined>;

const root = realpathSync(mkdtempSync(join(tmpdir(), "environment-")));
after(() => rmSync(root, { recursive: true }));
// A work tree with a subdirectory, and a directory outside any work tree.
const repo = join(root, "repo");
const sub = join(repo, "sub");
const outside = join(root, "outside");
for (const dir of [join(repo, ".git"), sub, outside]) mkdirSync(dir, { recursive: true });

/** The outputs of the git commands, by their arguments joined with spaces. */
const GIT: Record<string, string> = {
  "rev-parse --abbrev-ref HEAD": "main\n",
  "status --porcelain": " M a.lua\n?? b.lua\n",
  "log -3 --oneline --format=%h (%ar) %an: %s": "abc1234 (2 days ago) T: init\n",
};

/**
 * Loads the extension on a stub pi whose `exec` answers git from `git`, and
 * sets the editor flag after the factory runs, as pi does.
 *
 * @param shellPath The `shellPath` setting.
 * @param git The outputs of the git commands. A command not in it fails.
 * @param cwd The session's working directory.
 *
 * @returns `start`, which runs `before_agent_start` and returns the
 *          `environment_info` section and the handler's message, and
 *          `calls`, the exec calls.
 */
function load(shellPath: string | undefined, git: Record<string, string> = GIT, cwd = sub) {
  const flags = new Map<string, string>();
  const calls: string[][] = [];
  let handler: Handler | undefined;
  const pi = {
    registerFlag: () => {},
    getFlag: (name: string) => flags.get(name),
    getSettings: () => ({ shellPath }),
    on: (event: string, fn: Handler) => {
      if (event === "before_agent_start") handler = fn;
    },
    exec: async (command: string, args: string[]): Promise<ExecResult> => {
      calls.push([command, ...args]);
      const stdout = git[args.join(" ")];
      return { stdout: stdout ?? "", stderr: "", code: stdout === undefined ? 128 : 0, killed: false, truncated: false };
    },
  };
  register(pi as unknown as ExtensionAPI);
  flags.set(EDITOR_FLAG, "Neovim 0.12.0");
  const start = async () => {
    const options: Options = { sections: {} };
    const result = await handler?.({ systemPromptOptions: options }, { cwd });
    return { section: options.sections.environment_info ?? "", message: result?.message };
  };
  return { start, calls };
}

/** Asserts that each of `expected` is a line of `text`. */
function assertLines(text: string, expected: string[]) {
  const lines = text.split("\n");
  for (const line of expected) assert.ok(lines.includes(line), line);
}

describe("environment", () => {
  test("the section holds the facts that stay, the first run's message those that change", async () => {
    const { start } = load("/bin/sh");
    const { section, message } = await start();
    assertLines(section, ["- Shell: sh", "- Editor: Neovim 0.12.0", "- This is a Git repository.", `- Project root: ${repo}`]);
    assert.match(section.split("\n")[0] ?? "", /^- Platform: \S+-\S+-\S+$/);
    assert.doesNotMatch(section, /date|branch|Changed|commits/);
    assert.equal(message?.customType, STATE_TYPE);
    assert.equal(message?.display, false);
    const state = String(message?.content);
    assertLines(state, [
      "- Current branch: main",
      "- Changed files: 2 (`git status` lists them)",
      "- Recent commits:",
      "  - abc1234 (2 days ago) T: init",
    ]);
    assert.match(state, /^- Current date: \d{4}-\d{2}-\d{2}$/m);
  });

  test("a later run sets the same section, with no message and no git call", async () => {
    const { start, calls } = load("/bin/sh");
    const first = await start();
    const n_calls = calls.length;
    const second = await start();
    assert.equal(second.section, first.section);
    assert.equal(second.message, undefined);
    assert.equal(calls.length, n_calls);
  });

  test("a shellPath that names no file omits the Shell line", async () => {
    const { start } = load("/nonexistent/sh");
    assert.doesNotMatch((await start()).section, /Shell:/);
  });

  test("outside a git repository the project root is the cwd", async () => {
    const { start, calls } = load(undefined, GIT, outside);
    const { section, message } = await start();
    assert.doesNotMatch(section + String(message?.content), /Git|branch|commits/);
    assertLines(section, [`- Project root: ${outside}`]);
    assert.deepEqual(calls, []);
  });
});
