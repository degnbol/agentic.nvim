/** The `/grant` command: adds, toggles and lists the grant scopes of a session. */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { compileScope, resolveScopeInput, type Scope, wideScopeReason } from "./scope.ts";

/** A message for the user. */
export type Notice = { text: string; level: "info" | "warning" | "error" };

/** One item of the grant picker: a scope to toggle on or off. */
export type Toggle = {
  label: string;
  /** The `/grant` argument that adds the scope. */
  input: string;
  /** The scope's key in the session's scopes. */
  key: string;
  active: boolean;
};

/**
 * Adds the scope of a `/grant` argument.
 *
 * @param scopes The session's scopes, by key. Changed in place.
 * @param input The argument: a path or glob, or `root`.
 * @param cwd The absolute directory that relative input resolves against.
 * @param tmpRoots The temp roots, which are never wide.
 *
 * @returns The notices: the scope added or already granted, or why the input
 *          does not resolve. Also a warning for a root that does not exist and
 *          for a wide scope.
 */
export function addGrant(scopes: Map<string, Scope>, input: string, cwd: string, tmpRoots: readonly string[]): Notice[] {
  const resolved = resolveScopeInput(input, cwd);
  if ("error" in resolved) return [{ text: `/grant ${input}: ${resolved.error}`, level: "error" }];
  const scope = compileScope(resolved.pattern, input);
  const notices: Notice[] = [];
  if (!existsSync(scope.root)) notices.push({ text: `/grant: ${scope.root} does not exist yet`, level: "warning" });
  if (scopes.has(scope.key)) return [...notices, { text: `already granted: ${scope.display}`, level: "info" }];
  scopes.set(scope.key, scope);
  notices.push({ text: `granted: ${scope.display}`, level: "info" });
  const wide = wideScopeReason(scope, tmpRoots);
  if (wide) notices.push({ text: `Wide grant (${wide}): ${scope.display} — approves edits, writes and deletes in it`, level: "warning" });
  return notices;
}

/**
 * Adds the scopes of `/grant` arguments with no notices. An argument that
 * does not resolve is skipped.
 *
 * @param scopes The session's scopes, by key. Changed in place.
 * @param inputs The arguments.
 * @param cwd The absolute directory that relative input resolves against.
 */
export function addGrantsQuietly(scopes: Map<string, Scope>, inputs: readonly string[], cwd: string): void {
  for (const input of inputs) {
    const resolved = resolveScopeInput(input, cwd);
    if ("error" in resolved) continue;
    const scope = compileScope(resolved.pattern, input);
    if (!scopes.has(scope.key)) scopes.set(scope.key, scope);
  }
}

/**
 * The items of the grant picker: `.` and `root`, then every active scope,
 * each once.
 *
 * @param scopes The session's scopes, by key.
 * @param cwd The absolute directory that `.` and `root` resolve against.
 *
 * @returns The items. The label of an active scope starts with `✓ `. The
 *          labels of `.` and `root` show the directory they resolve to.
 */
export function grantToggles(scopes: ReadonlyMap<string, Scope>, cwd: string): Toggle[] {
  const toggles: Toggle[] = [];
  const add = (input: string, key: string) => {
    if (toggles.some((t) => t.key === key)) return;
    const active = scopes.has(key);
    const dir = key.startsWith(`${homedir()}/`) ? `~${key.slice(homedir().length)}` : key;
    const shown = input === "." || input === "root" ? `${input} (${dir})` : input;
    toggles.push({ label: `${active ? "✓ " : ""}${shown}`, input, key, active });
  };
  for (const input of [".", "root"]) {
    const resolved = resolveScopeInput(input, cwd);
    if ("pattern" in resolved) add(input, compileScope(resolved.pattern, input).key);
  }
  for (const scope of scopes.values()) add(scope.display, scope.key);
  return toggles;
}
