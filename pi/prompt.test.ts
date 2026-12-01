import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
// Not in the package's exports: the builder that pi runs on the options.
import { buildSystemPromptSections } from "./node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js";
import register, { type FileCopy, fileCopies, HOST_PATH, HOST_PROMPT, toolRules } from "./prompt.ts";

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

type Entry = { type: string; customType: string; data: unknown };
type Handler = (
  event: { systemPromptOptions: NormalizedBuildSystemPromptOptions },
  ctx: { cwd: string; sessionManager: { getEntries: () => Entry[] } },
) => void;

/**
 * Registers the extension in a session holding `entries`. Returns a function
 * that runs its `before_agent_start` handler in `cwd`, and the session's
 * entries, to which it appends.
 */
function registered(entries: Entry[] = []): {
  start: (prompt: NormalizedBuildSystemPromptOptions, cwd: string) => void;
  entries: Entry[];
} {
  let handler: Handler | undefined;
  const pi = {
    on: (event: string, fn: Handler) => {
      if (event === "before_agent_start") handler = fn;
    },
    appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
  };
  register(pi as unknown as ExtensionAPI);
  const run = handler;
  assert.ok(run);
  return {
    start: (prompt, cwd) => run({ systemPromptOptions: prompt }, { cwd, sessionManager: { getEntries: () => entries } }),
    entries,
  };
}

/** Runs the extension's `before_agent_start` handler on `prompt`. */
function startAgent(prompt: NormalizedBuildSystemPromptOptions): void {
  registered().start(prompt, "/repo");
}

/** A new directory holding `files`, by path relative to it. */
function directory(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "prompt-test-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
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


test("the file copies are the host prompt, the system prompt files and the context files, in prompt order", () => {
  const cwd = directory({ ".pi/APPEND_SYSTEM.md": "Appended." });
  const agentDir = directory({ "SYSTEM.md": "\uFEFFCustom." });
  const prompt = options({ customPrompt: "Custom.", appendSystemPrompt: "Appended." });
  assert.deepEqual(fileCopies(prompt, cwd, agentDir), [
    { path: HOST_PATH, text: HOST_PROMPT },
    { path: join(agentDir, "SYSTEM.md"), text: "Custom." },
    { path: join(cwd, ".pi", "APPEND_SYSTEM.md"), text: "Appended." },
    { path: "/repo/AGENTS.md", text: "Be brief." },
  ]);
});

test("a system prompt that is no file's text is no file copy", () => {
  const empty = directory({});
  const prompt = options({ customPrompt: "From --system-prompt.", appendSystemPrompt: "A\n\nB", contextFiles: [] });
  assert.deepEqual(fileCopies(prompt, empty, empty), [{ path: HOST_PATH, text: HOST_PROMPT }]);
});

test("the file copies are appended as an entry when they differ from the session's last", () => {
  const empty = directory({});
  const prompt = (content: string) => options({ contextFiles: [{ path: "/repo/AGENTS.md", content }] });
  const entry = (content: string): Entry => ({
    type: "custom",
    customType: "agentic-file-copies",
    data: {
      files: [
        { path: HOST_PATH, text: HOST_PROMPT },
        { path: "/repo/AGENTS.md", text: content },
      ] satisfies FileCopy[],
    },
  });
  const other: Entry = { type: "custom", customType: "other", data: {} };
  // A resumed session whose last entry has the same copies.
  const { start, entries } = registered([entry("Be brief."), other]);
  for (const content of ["Be brief.", "Be brief.", "Be terse.", "Be terse."]) {
    start(prompt(content), empty);
  }
  assert.deepEqual(entries, [entry("Be brief."), other, entry("Be terse.")]);
});
