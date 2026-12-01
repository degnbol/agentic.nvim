import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
// Not in the package's exports: the builder that pi runs on the options.
import { buildSystemPromptSections } from "./node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js";
import register, { HOST_PROMPT, toolRules } from "./prompt.ts";

function options(overrides: Partial<NormalizedBuildSystemPromptOptions> = {}): NormalizedBuildSystemPromptOptions {
  return {
    selectedTools: ["read", "edit"],
    hiddenTools: [],
    toolSnippets: { read: "Read file contents", edit: "Edit a file" },
    toolGuidelines: {
      read: ["Use read to examine files instead of cat or sed."],
      edit: ["Use edit for targeted changes."],
      write: ["Use write only for new files."],
    },
    promptGuidelines: ["Use plan_query before reading code."],
    appendSystemPrompt: "",
    sections: { agent: "You are agent a." },
    cwd: "/repo",
    contextFiles: [{ path: "/repo/AGENTS.md", content: "Be brief." }],
    skills: [],
    ...overrides,
  };
}

/** Runs the extension's `before_agent_start` handler on `prompt`. */
function startAgent(prompt: NormalizedBuildSystemPromptOptions): void {
  let handler: ((event: { systemPromptOptions: NormalizedBuildSystemPromptOptions }) => void) | undefined;
  const pi = {
    on: (event: string, fn: typeof handler) => {
      if (event === "before_agent_start") handler = fn;
    },
  };
  register(pi as unknown as ExtensionAPI);
  assert.ok(handler);
  handler({ systemPromptOptions: prompt });
}

test("pi builds the host prompt, the rules and the kept sections, without its base sections", () => {
  const prompt = options();
  startAgent(prompt);
  const sections = buildSystemPromptSections(prompt) as Record<string, string>;
  assert.deepEqual(Object.keys(sections), ["preamble", "project_context", "cwd", "agent", "rules"]);
  assert.equal(sections.preamble, HOST_PROMPT);
  assert.equal(sections.rules, `<rules>\n${toolRules(options())}\n</rules>`);
});

test("with no guidelines pi builds no rules section", () => {
  const prompt = options({ toolGuidelines: {}, promptGuidelines: [] });
  startAgent(prompt);
  assert.ok(!("rules" in buildSystemPromptSections(prompt)));
});

test("a custom prompt follows the host prompt", () => {
  const prompt = options({ customPrompt: "From SYSTEM.md." });
  startAgent(prompt);
  assert.equal(prompt.customPrompt, `${HOST_PROMPT}\n\nFrom SYSTEM.md.`);
});

test("the rules are the guidelines of the declared tools and the prompt guidelines", () => {
  assert.equal(
    toolRules(options()),
    "- Use read to examine files instead of cat or sed.\n" +
      "- Use edit for targeted changes.\n" +
      "- Use plan_query before reading code.",
  );
});

test("a hidden tool contributes no rule", () => {
  assert.equal(toolRules(options({ hiddenTools: ["edit"], promptGuidelines: [] })), "- Use read to examine files instead of cat or sed.");
});

test("a rule given twice is listed once", () => {
  assert.equal(toolRules(options({ toolGuidelines: { read: ["A."], edit: [" A. "] }, promptGuidelines: [] })), "- A.");
});

