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
import { readFileSync } from "node:fs";
import type { ExtensionAPI, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";

/** The text that names agentic.nvim as the host: the prompt's preamble. */
export const HOST_PROMPT = readFileSync(new URL("./SYSTEM.md", import.meta.url), "utf8").trimEnd();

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

/** Puts the host prompt before any custom prompt (SYSTEM.md, `--system-prompt`) and the tools' rules in a section. */
export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    options.sections.rules = toolRules(options);
    options.customPrompt = options.customPrompt ? `${HOST_PROMPT}\n\n${options.customPrompt}` : HOST_PROMPT;
  });
}
