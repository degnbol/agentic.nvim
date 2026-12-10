// Adds the project skills in `.claude/skills/`, Claude Code's location, to
// those pi finds itself in `.agents/skills/`. The search is pi's for
// `.agents/skills/` (`collectAncestorAgentsSkillDirs` in
// `dist/core/package-manager.js`), and as there, only a trusted project gives
// skills. pi loads a `SKILL.md` once by its real path, so a `.claude/skills`
// that links to `.agents/skills` lists each skill once.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gitRoot } from "../../lib/paths.ts";

/**
 * Returns the `.claude/skills` directories of `cwd` and of its ancestors, up
 * to the git root, or to the filesystem root outside a work tree. Nearest
 * first.
 *
 * @param cwd A directory.
 * @param home The home directory, whose `.claude/skills` holds user skills, not project skills.
 *
 * @returns The directories that exist.
 */
export function claudeSkillDirs(cwd: string, home: string): string[] {
  const start = resolve(cwd);
  const root = gitRoot(start);
  const userDir = join(resolve(home), ".claude", "skills");
  const dirs: string[] = [];
  for (let at = start; ; at = dirname(at)) {
    const dir = join(at, ".claude", "skills");
    if (dir !== userDir && existsSync(dir)) dirs.push(dir);
    if (at === root || dirname(at) === at) return dirs;
  }
}

export default function (pi: ExtensionAPI) {
  pi.on("resources_discover", (event, ctx) => {
    if (!ctx.isProjectTrusted()) return;
    const skillPaths = claudeSkillDirs(event.cwd, homedir());
    return skillPaths.length > 0 ? { skillPaths } : undefined;
  });
}
