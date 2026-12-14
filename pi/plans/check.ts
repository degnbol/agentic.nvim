#!/usr/bin/env node
// Usage: check.ts [cwd]. Registers the repo of cwd (default: the current
// directory), prints the issues of the plans visible from it, and exits 1 if
// any is an error.
import { resolve } from "node:path";
import { gitRoots } from "../lib/paths.ts";
import { doneChanges } from "./done.ts";
import { buildGraph, graphIssues, type Issue } from "./graph.ts";
import { registerRepo } from "./repos.ts";
import { loadAll } from "./store.ts";
import { definitionsByPath } from "./symbols.ts";
import { checkStale, symbolFiles, validateWrite } from "./validate.ts";

/**
 * Returns the issues of the plans visible from `cwd`: load, schema, rule,
 * stale path and graph issues, and the issues of the stores.
 *
 * @param cwd The current directory.
 */
export async function checkAll(cwd: string): Promise<Issue[]> {
  const { plans, issues, repos, registry } = await loadAll(cwd);
  const graph = buildGraph(new Map([...plans].map(([key, stored]) => [key, stored.plan])), repos);
  const shown = (issue: Issue) => issue.plan === undefined || [issue.plan, ...(issue.related ?? [])].some((key) => plans.get(key)?.visible);
  const checked = [...plans.values()].filter((stored) => stored.visible && !stored.issues.length);
  const definitions = await definitionsByPath(checked.flatMap((stored) => symbolFiles(stored.plan, stored.repo, registry)));
  const done = await doneChanges([...registry.values()]);
  const planIssues = checked.flatMap((stored) => {
    const ctx = { key: stored.key, owner: stored.repo, registry, changed: new Set<string>(), graph, definitions, done };
    return [...validateWrite(stored.plan, ctx), ...checkStale(stored.plan, ctx)];
  });
  return [...issues.filter(shown), ...planIssues, ...graphIssues(graph).filter(shown)];
}

/** Returns an issue as one line: severity, plan key and pointer, message, candidates. */
export function formatIssue(issue: Issue): string {
  const candidates = issue.candidates ? ` (${issue.candidates.join(", ")})` : "";
  return `${issue.severity} ${issue.plan ?? "-"}${issue.pointer}: ${issue.message}${candidates}`;
}

if (import.meta.main) {
  const cwd = resolve(process.argv[2] ?? ".");
  if (await gitRoots(cwd)) await registerRepo(cwd);
  const issues = await checkAll(cwd);
  for (const issue of issues) console.log(formatIssue(issue));
  process.exitCode = issues.some((i) => i.severity === "error") ? 1 : 0;
}
