import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { stubPi } from "../../test/stub-pi.ts";
import claudeSkills, { claudeSkillDirs } from "./index.ts";

const tmp = mkdtempSync(join(tmpdir(), "claude-skills-"));
after(() => rmSync(tmp, { recursive: true }));

/**
 * Makes directories under a new directory of tmp.
 *
 * @param name The name of the new directory.
 * @param paths The directories to make, relative to the new directory.
 *
 * @returns The new directory.
 */
function tree(name: string, paths: string[]): string {
  const root = join(tmp, name);
  for (const path of paths) mkdirSync(join(root, path), { recursive: true });
  return root;
}

test("lists the .claude/skills of the cwd and its ancestors up to the git root", () => {
  const root = tree("repo", [".claude/skills", "repo/.git", "repo/.claude/skills", "repo/sub/.claude/skills", "repo/sub/deep"]);
  const dirs = claudeSkillDirs(join(root, "repo/sub/deep"), "/nonexistent");
  assert.deepEqual(dirs, [join(root, "repo/sub/.claude/skills"), join(root, "repo/.claude/skills")]);
});

test("outside a git repo, walks to the filesystem root and skips the home .claude/skills", () => {
  const root = tree("plain", [".claude/skills", "home/.claude/skills", "home/project/.claude/skills"]);
  const dirs = claudeSkillDirs(join(root, "home/project"), join(root, "home"));
  assert.deepEqual(dirs.slice(0, 2), [join(root, "home/project/.claude/skills"), join(root, ".claude/skills")]);
});

test("resources_discover gives the directories only in a trusted project", async () => {
  const root = tree("trust", [".git", ".claude/skills"]);
  const stub = stubPi(root);
  claudeSkills(stub.pi);
  Object.assign(stub.ctx, { isProjectTrusted: () => true });
  assert.deepEqual(await stub.emit("resources_discover", { cwd: root, reason: "startup" }), { skillPaths: [join(root, ".claude/skills")] });
  Object.assign(stub.ctx, { isProjectTrusted: () => false });
  assert.equal(await stub.emit("resources_discover", { cwd: root, reason: "startup" }), undefined);
});
