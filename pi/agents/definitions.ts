// Agent definitions: Markdown files in the Claude Code subagent format
// (https://code.claude.com/docs/en/sub-agents), YAML frontmatter then the
// agent's instructions. pi reads `name`, `description`, `skills`, `model`
// and `effort`.
import { parseFrontmatter, type Skill, stripFrontmatter } from "@earendil-works/pi-coding-agent";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitRoot } from "../lib/paths.ts";
import type { ThinkingLevel } from "../lib/thinking.ts";

/** The values of Claude Code's `effort` field, each also a pi thinking level. */
const EFFORTS: readonly ThinkingLevel[] = ["low", "medium", "high", "xhigh", "max"];

/** An agent definition file. */
export type Definition = {
  name: string;
  description: string;
  /** The names of the skills that the agent starts with. */
  skills: string[];
  /** The agent's model, as pi's `--model` takes it. Absent for none or `inherit`. */
  model?: string;
  /** The agent's thinking level, from `effort`. */
  thinking?: ThinkingLevel;
  /** The instructions: the file without its frontmatter. */
  body: string;
  /** The absolute path of the file. */
  path: string;
};

/**
 * Returns the directories that hold agent definitions, lowest precedence
 * first: `<home>/.claude/agents`, then `.claude/agents` in each directory
 * from the git root of `cwd` down to `cwd`. Outside a git work tree, the
 * second and last directory is `<cwd>/.claude/agents`.
 *
 * @param cwd An absolute directory.
 * @param home The home directory.
 */
export function definitionDirs(cwd: string, home: string): string[] {
  const top = gitRoot(cwd) ?? cwd;
  const dirs: string[] = [];
  for (let at = cwd; ; at = dirname(at)) {
    dirs.unshift(join(at, ".claude/agents"));
    if (at === top || dirname(at) === at) break;
  }
  return [join(home, ".claude/agents"), ...dirs];
}

/**
 * Reads the `*.md` files of `dirs` as agent definitions. A directory that
 * cannot be read is skipped.
 *
 * @param dirs Absolute directories, lowest precedence first: a definition
 *             replaces an earlier one of the same name.
 *
 * @returns `definitions`: the definitions by name. `problems`: one line for each
 *          file that is not a valid definition, with its path and the reason.
 */
export function loadDefinitions(dirs: string[]): { definitions: Map<string, Definition>; problems: string[] } {
  const definitions = new Map<string, Definition>();
  const problems: string[] = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".md"));
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      const path = join(dir, name);
      try {
        const definition = parseDefinition(readFileSync(path, "utf8"), path);
        definitions.set(definition.name, definition);
      } catch (error) {
        problems.push(`${path}: ${(error as Error).message}`);
      }
    }
  }
  return { definitions, problems };
}

/**
 * Parses the text of an agent definition file.
 *
 * @param text The file content.
 * @param path The absolute path of the file. Becomes `Definition.path`.
 *
 * @throws {Error} The frontmatter is not YAML, lacks `name` or `description`, has
 *                 a `model` that is not a string, or an `effort` that is not one
 *                 of Claude Code's.
 */
function parseDefinition(text: string, path: string): Definition {
  const { frontmatter, body } = parseFrontmatter<{
    name?: unknown;
    description?: unknown;
    skills?: unknown;
    model?: unknown;
    effort?: unknown;
  }>(text);
  if (typeof frontmatter.name !== "string") throw new Error("no name");
  if (typeof frontmatter.description !== "string") throw new Error("no description");
  const { skills, model, effort } = frontmatter;
  if (model !== undefined && typeof model !== "string") throw new Error(`invalid model ${String(model)}`);
  if (effort !== undefined && !EFFORTS.includes(effort as ThinkingLevel)) {
    throw new Error(`invalid effort ${String(effort)}`);
  }
  return {
    name: frontmatter.name,
    description: frontmatter.description,
    skills: Array.isArray(skills)
      ? skills.map(String)
      : typeof skills === "string"
        ? skills
            .split(",")
            .map((skill) => skill.trim())
            .filter(Boolean)
        : [],
    ...(typeof model === "string" && model !== "inherit" ? { model } : {}),
    ...(effort !== undefined ? { thinking: effort as ThinkingLevel } : {}),
    body,
    path,
  };
}

/**
 * Reads the definition named `name` from the files in `dirs`.
 *
 * @param dirs Absolute directories, lowest precedence first: a definition
 *             replaces an earlier one of the same name.
 * @param name The definition's name.
 *
 * @throws {Error} No definition is named `name`; the message also lists the files
 *                 that are not definitions.
 */
export function findDefinition(dirs: string[], name: string): Definition {
  const { definitions, problems } = loadDefinitions(dirs);
  const definition = definitions.get(name);
  if (definition === undefined) throw new Error([`No agent definition named ${name}.`, ...problems].join("\n"));
  return definition;
}

/**
 * Returns the first prompt of an agent started from `definition`: its body,
 * each of its skills as the block that pi's `/skill:<name>` expands to (pi's
 * `AgentSession._expandSkillCommand`), then `task`.
 *
 * @param definition The agent definition.
 * @param skills The available skills. Each name in `definition.skills`
 *               must be the name of one of them.
 * @param task The agent's task.
 *
 * @throws {Error} A skill of `definition` is not in `skills`.
 */
export function spawnPrompt(definition: Definition, skills: Skill[], task: string): string {
  const blocks = definition.skills.map((name) => {
    const skill = skills.find((candidate) => candidate.name === name);
    if (skill === undefined) throw new Error(`agent ${definition.name}: unknown skill ${name}`);
    const body = stripFrontmatter(readFileSync(skill.filePath, "utf8")).trim();
    return `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
  });
  return [definition.body, ...blocks, task].join("\n\n");
}
