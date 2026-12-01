// pi extension loaded by agentic.nvim (`pi --extension`): the system prompt
// names agentic.nvim as the host in place of pi's base prompt. pi's base
// prompt (`buildSystemPromptSections`) describes pi's TUI and lists the tools
// a second time; a custom prompt replaces its preamble, tool list, rules and
// docs sections. The tools' own guidelines stay, as the rules section. The
// context files, skills, cwd and other extensions' sections are unchanged.
//
// The rules are those of the tools and guidelines when this handler runs.
// pi builds its own rules again per turn, from the tool loadout after all
// `before_agent_start` handlers; these do not follow a tool that is activated
// or hidden later in the run, or a guideline that a later handler adds.
//
// The texts in the prompt that are copies of files go to the client in a
// custom entry, which the model does not get: the client shows each as the
// file's path.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONFIG_DIR_NAME,
  type ExtensionAPI,
  getAgentDir,
  type NormalizedBuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent";

/** The file of the text that names agentic.nvim as the host. */
export const HOST_PATH = join(import.meta.dirname, "SYSTEM.md");

/** The text that names agentic.nvim as the host: the prompt's preamble. */
export const HOST_PROMPT = readFileSync(HOST_PATH, "utf8").trimEnd();

/** The custom entry type that lists the file copies in the prompt. */
const FILE_COPIES_ENTRY = "agentic-file-copies";

/** A text in the system prompt that is a copy of a file. */
export type FileCopy = { path: string; text: string };

/**
 * Returns the first of `paths` whose text, without a byte order mark, is
 * `text`.
 *
 * Args:
 *     text: A text in the prompt.
 *     paths: The files pi reads it from, in the order pi looks for them.
 *
 * Returns:
 *     The path, or undefined when no file has the text.
 */
function fileWithText(text: string, paths: string[]): string | undefined {
  return paths.find((path) => existsSync(path) && readFileSync(path, "utf8").replace(/^\uFEFF/, "") === text);
}

/**
 * Returns the texts in the prompt that are copies of files, in prompt order:
 * the host prompt, the custom prompt and the appended prompt when a
 * `SYSTEM.md` or `APPEND_SYSTEM.md` has their text, then the context files.
 * A prompt from a `--system-prompt` or `--append-system-prompt` file, or
 * joined from several appended prompts, is not found.
 *
 * Args:
 *     options: The system prompt options of a run, before the host prompt is added.
 *     cwd: The session's working directory.
 *     agentDir: pi's agent directory.
 *
 * Returns:
 *     Each copy's file and text.
 */
export function fileCopies(options: NormalizedBuildSystemPromptOptions, cwd: string, agentDir: string): FileCopy[] {
  const copies: FileCopy[] = [{ path: HOST_PATH, text: HOST_PROMPT }];
  const prompts: [string | undefined, string][] = [
    [options.customPrompt, "SYSTEM.md"],
    [options.appendSystemPrompt, "APPEND_SYSTEM.md"],
  ];
  for (const [text, name] of prompts) {
    const path = text && fileWithText(text, [join(cwd, CONFIG_DIR_NAME, name), join(agentDir, name)]);
    if (text && path) copies.push({ path, text });
  }
  return [...copies, ...options.contextFiles.map(({ path, content }) => ({ path, text: content }))];
}

/**
 * Returns pi's rule bullets without its fixed rules: the guidelines of the
 * declared tools in `selectedTools` order, then `promptGuidelines`, each rule
 * once.
 *
 * Args:
 *     options: The system prompt options of a run.
 *
 * Returns:
 *     One `- ` line per rule, or "" when there is none.
 */
export function toolRules(options: NormalizedBuildSystemPromptOptions): string {
  const declaredTools = options.selectedTools.filter((name) => !options.hiddenTools.includes(name));
  const rules = [...declaredTools.flatMap((name) => options.toolGuidelines[name] ?? []), ...options.promptGuidelines]
    .map((rule) => rule.trim())
    .filter((rule) => rule !== "");
  return [...new Set(rules)].map((rule) => `- ${rule}`).join("\n");
}

/**
 * Puts the host prompt before any custom prompt (SYSTEM.md, `--system-prompt`) and the tools' rules in a section.
 * Appends the prompt's file copies as an entry when they differ from the session's last such entry, so a
 * resume with the same files appends none.
 */
export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", (event, ctx) => {
    const options = event.systemPromptOptions;
    const files = fileCopies(options, ctx.cwd, getAgentDir());
    const last = ctx.sessionManager
      .getEntries()
      .findLast((entry) => entry.type === "custom" && entry.customType === FILE_COPIES_ENTRY);
    const data = { files };
    if (JSON.stringify(data) !== JSON.stringify(last?.type === "custom" ? last.data : undefined)) {
      pi.appendEntry(FILE_COPIES_ENTRY, data);
    }
    options.sections.rules = toolRules(options);
    options.customPrompt = options.customPrompt ? `${HOST_PROMPT}\n\n${options.customPrompt}` : HOST_PROMPT;
  });
}
