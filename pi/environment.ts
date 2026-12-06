// pi extension loaded by agentic.nvim (`pi --extension`). It tells the agent
// about its environment in two parts, so a resumed session keeps its prompt
// cache:
// - The `environment_info` system prompt section: the facts that stay the
//   same between processes (platform, shell, editor, project root, whether
//   it is a git work tree). A change of the system prompt makes the provider
//   cache miss for the whole conversation.
// - A hidden message at the first run of each process: the facts that
//   change (date, branch, number of changed files, recent commits). The
//   session keeps the message, so a resume appends a new one after it.
// The changed files are only counted: the message is in the context of
// every session.
import { basename } from "node:path";
import { machine, release, type as osType } from "node:os";
import { type ExtensionAPI, getShellConfig } from "@earendil-works/pi-coding-agent";

/** The flag that names the editor that hosts pi, e.g. `Neovim 0.12.0`. */
export const EDITOR_FLAG = "agentic-editor";

/** The custom message type of the facts that change. */
export const STATE_TYPE = "agentic-environment-state";

/** Returns the local date of `date` as `YYYY-MM-DD`. */
function isoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Returns the name of the shell that pi's bash tool runs.
 *
 * @param shellPath The `shellPath` setting, if any.
 *
 * @returns The basename of the shell, or undefined when `shellPath` names no file.
 */
function shellName(shellPath: string | undefined): string | undefined {
  try {
    return basename(getShellConfig(shellPath).shell);
  } catch {
    return undefined;
  }
}

/**
 * Returns the git facts that change, of the work tree at `root`.
 *
 * @param pi The extension API, whose `exec` runs git.
 * @param root The root of the work tree.
 *
 * @returns One `- ` line per fact; a fact that git does not give is left out.
 */
async function gitState(pi: ExtensionAPI, root: string): Promise<string[]> {
  const [branch, changed, commits] = await Promise.all(
    [
      ["rev-parse", "--abbrev-ref", "HEAD"],
      ["status", "--porcelain"],
      ["log", "-3", "--oneline", "--format=%h (%ar) %an: %s"],
    ].map((args) => pi.exec("git", args, { cwd: root })),
  );
  const rows = (result: { code: number; stdout: string } | undefined) =>
    result?.code === 0 ? result.stdout.split("\n").filter((row) => row !== "") : [];
  const lines: string[] = [];
  const [name] = rows(branch);
  if (name !== undefined) lines.push(`- Current branch: ${name.trim()}`);
  const files = rows(changed);
  if (files.length > 0) lines.push(`- Changed files: ${files.length} (\`git status\` lists them)`);
  const log = rows(commits);
  if (log.length > 0) lines.push("- Recent commits:", ...log.map((commit) => `  - ${commit}`));
  return lines;
}

/**
 * Returns the facts of the environment of the session.
 *
 * @param pi The extension API.
 * @param cwd The session's working directory.
 *
 * @returns `section`, the body of the `environment_info` section; `state`, the text of the hidden message.
 */
async function environment(pi: ExtensionAPI, cwd: string): Promise<{ section: string; state: string }> {
  const shell = shellName(pi.getSettings().shellPath);
  const editor = pi.getFlag(EDITOR_FLAG);
  const top = await pi.exec("git", ["rev-parse", "--show-toplevel"], { cwd });
  const root = top.code === 0 ? top.stdout.trim() : undefined;
  const section = [
    `- Platform: ${osType()}-${release()}-${machine()}`,
    ...(shell ? [`- Shell: ${shell}`] : []),
    ...(typeof editor === "string" ? [`- Editor: ${editor}`] : []),
    ...(root ? ["- This is a Git repository."] : []),
    `- Project root: ${root ?? cwd}`,
  ];
  const state = [`- Current date: ${isoDate(new Date())}`, ...(root ? await gitState(pi, root) : [])];
  return { section: section.join("\n"), state: ["<environment_state>", ...state, "</environment_state>"].join("\n") };
}

export default function (pi: ExtensionAPI) {
  pi.registerFlag(EDITOR_FLAG, { description: "The editor that hosts pi, e.g. `Neovim 0.12.0`.", type: "string" });

  // Flags are unset while the factory runs.
  let facts: Promise<{ section: string; state: string }> | undefined;
  pi.on("before_agent_start", async (event, ctx) => {
    const first = facts === undefined;
    facts ??= environment(pi, ctx.cwd);
    const { section, state } = await facts;
    // pi removes a section that a run does not set, so every run sets it.
    event.systemPromptOptions.sections.environment_info = section;
    if (first) return { message: { customType: STATE_TYPE, content: state, display: false } };
  });
}
