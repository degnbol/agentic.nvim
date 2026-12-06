// The plan stores: one YAML file per plan, `<id>.yaml`, in the repo store
// `<root>/.agents/plans/` or the global store `$XDG_DATA_HOME/agents/plans/`.
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Document, parseDocument } from "yaml";
import { canonical, gitRoots, isUnder, repoName } from "../lib/paths.ts";
import { writeAtomic } from "../lib/write-atomic.ts";
import { applyValue } from "../lib/yaml-merge.ts";
import { type Issue, planKey } from "./graph.ts";
import { readRegistry, type Registry } from "./repos.ts";
import { PLAN_ID, type Plan } from "./schema.ts";
import { schemaIssues } from "./validate.ts";

/** A plan file as loaded. */
export interface Stored {
  /** The plan key. */
  key: string;
  /** The plan id: the file name without `.yaml`. */
  id: string;
  /** The repo of the store; absent for the global store. */
  repo?: string;
  store: "repo" | "global";
  /** Whether the plan is in a store visible from the cwd. */
  visible: boolean;
  /** The path of the plan file. */
  file: string;
  /** The parsed YAML document, with its comments. */
  doc: Document;
  /** The parsed plan; it matches the type only when `issues` is empty. */
  plan: Plan;
  /** The errors of the file: parse errors, an invalid file name, and schema errors. */
  issues: Issue[];
}

const REPO_STORE = ".agents/plans";

/** Returns the directory of the global store, `$XDG_DATA_HOME/agents/plans`. */
function globalStore(): string {
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "agents/plans");
}

/**
 * Whether a path is in a plan store: under the global store, or with a
 * `.agents/plans` directory segment, which is the repo store of any repo.
 *
 * @param path A canonical absolute path.
 */
export function inPlanStore(path: string): boolean {
  return isUnder(path, canonical(globalStore())) || `${path}/`.includes(`/${REPO_STORE}/`);
}

/**
 * Returns the directories of the stores visible from `cwd`: the store of the
 * git work tree that holds it, if any, and the global store. The directories
 * need not exist.
 */
export async function storeDirs(cwd: string): Promise<{ repo?: string; global: string }> {
  const roots = await gitRoots(cwd);
  return roots === undefined ? { global: globalStore() } : { repo: join(roots.root, REPO_STORE), global: globalStore() };
}

/** Returns the `.yaml` files of `dir`; none for a missing directory. */
async function planFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((name) => name.endsWith(".yaml")).sort().map((name) => join(dir, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * Loads one plan file.
 *
 * @param file The plan file.
 * @param store The store that holds the file.
 *
 */
async function loadFile(file: string, store: Omit<Stored, "key" | "id" | "file" | "doc" | "plan" | "issues">): Promise<Stored> {
  const id = file.slice(file.lastIndexOf("/") + 1, -".yaml".length);
  const key = planKey(id, store.repo);
  const doc = parseDocument(await readFile(file, "utf8"));
  const issues: Issue[] = doc.errors.map((e) => ({ plan: key, pointer: "", severity: "error", message: `${file}: ${e.message}` }));
  if (!PLAN_ID.test(id)) issues.push({ plan: key, pointer: "", severity: "error", message: `${file}: the file name is not a kebab-case id` });
  const value: unknown = doc.errors.length ? {} : doc.toJS();
  if (!doc.errors.length) issues.push(...schemaIssues(value, key));
  const plan = (typeof value === "object" && value !== null && !Array.isArray(value) ? value : {}) as Plan;
  return { key, id, ...store, file, doc, plan, issues };
}

/**
 * Loads the global store, the store of the cwd's work tree, and the store of
 * every registered repo. Reads only.
 *
 * @param cwd The current directory.
 *
 * @returns `plans`: the plans by key, including those that fail the schema.
 *          `issues`: parse and schema errors, an id in both visible stores, and
 *          registered roots that are missing. `repos`: the repos whose store was
 *          loaded. `registry`: the repo registry, with the cwd's repo mapped to
 *          the cwd's work tree (in a linked worktree, not the main one), which is
 *          the root its stored paths resolve against. `repo`: the name of the
 *          cwd's repo; absent outside a work tree.
 */
export async function loadAll(
  cwd: string,
): Promise<{ plans: Map<string, Stored>; issues: Issue[]; repos: Set<string>; registry: Registry; repo?: string }> {
  const roots = await gitRoots(cwd);
  const cwdRepo = roots && (await repoName(roots.main));
  const registry = await readRegistry();
  const issues: Issue[] = [];
  const sources: [string, Omit<Stored, "key" | "id" | "file" | "doc" | "plan" | "issues">][] = [[globalStore(), { store: "global", visible: true }]];
  if (roots && cwdRepo !== undefined) sources.push([join(roots.root, REPO_STORE), { repo: cwdRepo, store: "repo", visible: true }]);
  for (const [name, root] of registry) {
    if (name === cwdRepo) continue;
    if (existsSync(root)) sources.push([join(root, REPO_STORE), { repo: name, store: "repo", visible: false }]);
    else issues.push({ pointer: "", severity: "warning", message: `The registered root of repo ${name}, ${root}, is missing` });
  }
  const plans = new Map<string, Stored>();
  for (const [dir, store] of sources)
    for (const file of await planFiles(dir)) {
      const stored = await loadFile(file, store);
      plans.set(stored.key, stored);
      issues.push(...stored.issues);
    }
  if (cwdRepo !== undefined)
    for (const stored of plans.values())
      if (stored.store === "global" && plans.has(planKey(stored.id, cwdRepo)))
        issues.push({ plan: stored.key, pointer: "", severity: "error", message: `Plan id ${stored.id} is in both the global store and the store of ${cwdRepo}` });
  const repos = new Set(sources.flatMap(([, store]) => store.repo ?? []));
  if (roots && cwdRepo !== undefined) registry.set(cwdRepo, roots.root);
  return { plans, issues, repos, registry, repo: cwdRepo };
}

/**
 * Writes a plan file atomically. With `doc`, the plan is applied to it in
 * place, so the comments and key order of the file survive.
 *
 * @param file The plan file.
 * @param plan The plan to write.
 * @param doc The parsed document of the file. Edited in place.
 */
export async function writePlan(file: string, plan: Plan, doc?: Document): Promise<void> {
  if (doc) applyValue(doc, plan);
  await writeAtomic(file, String(doc ?? new Document(plan)));
}
