import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Skill } from "@earendil-works/pi-coding-agent";
import { definitionDirs, findDefinition, loadDefinitions, spawnPrompt } from "./definitions.ts";

function dir(files: Record<string, string>): string {
  const at = mkdtempSync(join(tmpdir(), "definitions-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(at, name), text);
  return at;
}

function skill(name: string, text: string): Skill {
  const at = dir({ "SKILL.md": text });
  return { name, description: "", filePath: join(at, "SKILL.md"), baseDir: at } as Skill;
}

test("a definition has its frontmatter fields, body and path", () => {
  const at = dir({ "a.md": "---\nname: a\ndescription: Does a.\nskills: implement, lua\n---\n\nBody of a.\n" });
  const { definitions, problems } = loadDefinitions([at]);
  assert.deepEqual(problems, []);
  assert.deepEqual(definitions.get("a"), {
    name: "a",
    description: "Does a.",
    skills: ["implement", "lua"],
    body: "Body of a.",
    path: join(at, "a.md"),
  });
});

test("model and effort are read; `model: inherit` and absent fields are none", () => {
  const at = dir({
    "a.md": "---\nname: a\ndescription: d\nmodel: anthropic/claude-haiku-5-5\neffort: low\n---\nb",
    "b.md": "---\nname: b\ndescription: d\nmodel: inherit\n---\nb",
  });
  const { definitions, problems } = loadDefinitions([at]);
  assert.deepEqual(problems, []);
  assert.equal(definitions.get("a")?.model, "anthropic/claude-haiku-5-5");
  assert.equal(definitions.get("a")?.thinking, "low");
  assert.equal(definitions.get("b")?.model, undefined);
  assert.equal(definitions.get("b")?.thinking, undefined);
});

test("a model that is not a string, or an effort that is not a Claude Code effort level, is a problem", () => {
  const at = dir({
    "a.md": "---\nname: a\ndescription: d\neffort: minimal\n---\nb",
    "b.md": "---\nname: b\ndescription: d\nmodel: 4\n---\nb",
  });
  assert.deepEqual(loadDefinitions([at]).problems, [
    `${join(at, "a.md")}: invalid effort minimal`,
    `${join(at, "b.md")}: invalid model 4`,
  ]);
});

test("skills may be a YAML list or absent", () => {
  const at = dir({
    "a.md": "---\nname: a\ndescription: d\nskills:\n  - x\n  - y\n---\nb",
    "b.md": "---\nname: b\ndescription: d\n---\nb",
  });
  const { definitions } = loadDefinitions([at]);
  assert.deepEqual(definitions.get("a")?.skills, ["x", "y"]);
  assert.deepEqual(definitions.get("b")?.skills, []);
});

test("a later directory overrides by name", () => {
  const far = dir({ "a.md": "---\nname: a\ndescription: far\n---\nfar" });
  const near = dir({ "other-file.md": "---\nname: a\ndescription: near\n---\nnear" });
  assert.equal(loadDefinitions([far, near]).definitions.get("a")?.description, "near");
});

test("a file without name or description is a problem; a missing directory and non-md files are skipped", () => {
  const at = dir({ "a.md": "---\nname: a\n---\nb", "notes.txt": "x" });
  const { definitions, problems } = loadDefinitions([at, join(at, "missing")]);
  assert.equal(definitions.size, 0);
  assert.deepEqual(problems, [`${join(at, "a.md")}: no description`]);
});

test("a file whose frontmatter is not YAML is a problem", () => {
  const at = dir({ "a.md": "---\nname: [a\n---\nb" });
  const { problems } = loadDefinitions([at]);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /a\.md: /);
});

test("the directories are the user's, then each .claude/agents from the git root down to cwd", () => {
  const root = mkdtempSync(join(tmpdir(), "repo-"));
  mkdirSync(join(root, ".git"));
  const cwd = join(root, "x", "y");
  mkdirSync(cwd, { recursive: true });
  assert.deepEqual(definitionDirs(cwd, "/home/u"), [
    "/home/u/.claude/agents",
    join(root, ".claude/agents"),
    join(root, "x", ".claude/agents"),
    join(cwd, ".claude/agents"),
  ]);
});

test("outside a git work tree only cwd's .claude/agents follows the user's", () => {
  const cwd = mkdtempSync(join(tmpdir(), "plain-"));
  assert.deepEqual(definitionDirs(cwd, "/home/u"), ["/home/u/.claude/agents", join(cwd, ".claude/agents")]);
});

test("the spawn prompt is the body, each skill block, then the task", () => {
  const implement = skill("implement", "---\nname: implement\n---\n\nImplement text.\n");
  const definition = { name: "r", description: "d", skills: ["implement"], body: "Review.", path: "/r.md" };
  assert.equal(
    spawnPrompt(definition, [implement], "Review x."),
    `Review.\n\n<skill name="implement" location="${implement.filePath}">\n` +
      `References are relative to ${implement.baseDir}.\n\nImplement text.\n</skill>\n\nReview x.`,
  );
});

test("findDefinition reads the named definition from the files", () => {
  const at = dir({ "a.md": "---\nname: a\ndescription: d\n---\nBody." });
  assert.equal(findDefinition([at], "a").body, "Body.");
});

test("an unknown definition throws, with the files that are not definitions", () => {
  const at = dir({ "a.md": "---\nname: a\n---\nb" });
  assert.throws(
    () => findDefinition([at], "a"),
    (error: Error) => error.message === `No agent definition named a.\n${join(at, "a.md")}: no description`,
  );
});

test("an unknown skill throws", () => {
  const definition = { name: "r", description: "d", skills: ["nope"], body: "b", path: "/r.md" };
  assert.throws(() => spawnPrompt(definition, [], "t"), /^Error: agent r: unknown skill nope$/);
});
