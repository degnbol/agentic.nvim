// Git repositories for tests.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Runs git in `dir` with a placeholder user name and email, and returns its trimmed stdout. Throws when git fails. */
export function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, encoding: "utf8" }).trim();
}

/**
 * Creates a git repository on branch `main` with one commit of `files`.
 *
 * Args:
 *     dir: The root of the new work tree. Created if missing.
 *     files: Relative path to content.
 *     origin: The URL of the `origin` remote, if any.
 */
export function makeRepo(dir: string, files: Record<string, string> = {}, origin?: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  if (origin) git(dir, "remote", "add", "origin", origin);
}
