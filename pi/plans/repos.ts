// The repo registry and the stored form of paths. A plan never stores an
// absolute path: a path in a git repo is stored relative to the repo root,
// with a `<repo>:` prefix unless the repo owns the plan's store, and a path
// outside every repo as `~/…`.
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { parse, stringify } from "yaml";
import { canonical, expandHome, xdgStateHome, type FileIndex, fileIndex, gitRoots, isUnder, repoName, type Resolution, resolvePath } from "../lib/paths.ts";
import { writeAtomic } from "../lib/write-atomic.ts";

/** Repo name to the root that the repo's stored paths resolve against. */
export type Registry = Map<string, string>;

/** The context of a path input: the cwd's repo and the store of the plan. */
export interface PathCtx {
  /** The root of the cwd's work tree. */
  root?: string;
  /** The name of the cwd's repo. */
  repo?: string;
  /** The files of `root`. */
  index?: FileIndex;
  /** The roots that `<repo>:<path>` inputs resolve against. */
  registry: Registry;
  /** The store of the plan. Only in a repo store is a path in the cwd's repo stored without a `<repo>:` prefix. */
  store: "repo" | "global";
}

/** A `<repo>:<path>` stored path or input. */
const REPO_PATH = /^([^\s:/~][^\s:/]*):(.+)$/;

/** Returns the state directory of the plan stores, `$XDG_STATE_HOME/agents`. */
export function stateDir(): string {
  return join(xdgStateHome(), "agents");
}

/** Returns the registry file, `repos.yaml` in the state directory. */
function registryFile(): string {
  return join(stateDir(), "repos.yaml");
}

/** Reads the repo registry: repo name to the root of its main work tree on this machine. */
export async function readRegistry(): Promise<Registry> {
  let text: string;
  try {
    text = await readFile(registryFile(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  const value: unknown = parse(text) ?? {};
  const valid = typeof value === "object" && !Array.isArray(value) && Object.values(value as object).every((v) => typeof v === "string");
  if (!valid) throw new Error(`${registryFile()} is not a map of repo names to roots`);
  return new Map(Object.entries(value as Record<string, string>));
}

/**
 * Registers the repo that holds `dir`, by its main work tree. A registered
 * root that no longer exists, or whose canonical path is the main work tree
 * (a moved repo that left a symlink), is replaced.
 *
 * @param dir A directory in a git work tree.
 *
 * @returns The repo name.
 *
 * @throws {Error} When `dir` is outside a work tree, or the name is registered
 *                 with another root that exists.
 */
export async function registerRepo(dir: string): Promise<string> {
  const roots = await gitRoots(dir);
  if (!roots) throw new Error(`${dir} is not in a git work tree`);
  const name = await repoName(roots.main);
  const registry = await readRegistry();
  const registered = registry.get(name);
  if (registered === roots.main) return name;
  if (registered !== undefined && existsSync(registered) && canonical(registered) !== roots.main)
    throw new Error(`Repo name "${name}" is registered for ${registered}, so ${roots.main} cannot have it`);
  registry.set(name, roots.main);
  await writeAtomic(registryFile(), stringify(Object.fromEntries([...registry].sort())));
  return name;
}

/** The outcome of converting a path input to its stored form. */
export type StoredResolution = Resolution | { ok: false; reason: "outside"; candidates: [] };

/**
 * Returns the stored form of a path input.
 *
 * - A plain input names a file of the cwd's repo by its relative path or by a
 *   unique path suffix.
 * - A `<repo>:<path>` input resolves the same way against the files of that
 *   repo.
 * - An absolute or `~/` input names that path.
 *
 * The stored form follows from the repo that holds the path, a submodule
 * included. That repo is registered.
 *
 * @param input The path as written.
 * @param ctx The cwd's repo and the store of the plan.
 * @param allowNew Whether the input can name a path that does not exist. A
 *                 plain or `<repo>:` input that names no file is then relative to the
 *                 repo root.
 *
 * @returns The stored path. Otherwise the reason: `none` for an input that names
 *          no file (with `allowNew`, only an input outside a repo or with an
 *          unknown repo), `ambiguous` with the candidates, or `outside` for a path
 *          outside the home directory and every repo.
 */
export async function toStored(input: string, ctx: PathCtx, allowNew: boolean): Promise<StoredResolution> {
  const resolved = await absolutePath(input, ctx, allowNew);
  if (!resolved.ok) return resolved;
  const path = resolved.path;
  let dir = path;
  while (!existsSync(dir) || !statSync(dir).isDirectory()) dir = dirname(dir);
  const roots = await gitRoots(dir);
  if (roots) {
    const repo = roots.root === ctx.root && ctx.repo !== undefined ? ctx.repo : await registerRepo(roots.root);
    const inRepo = relative(roots.root, path);
    return { ok: true, path: repo === ctx.repo && ctx.store === "repo" ? inRepo : `${repo}:${inRepo}` };
  }
  const home = canonical(homedir());
  if (isUnder(path, home) && path !== home) return { ok: true, path: `~/${relative(home, path)}` };
  return { ok: false, reason: "outside", candidates: [] };
}

/**
 * Returns the canonical absolute path that a path input names.
 *
 * @param input The path as written: plain, `<repo>:<path>`, absolute or `~/`.
 * @param ctx The cwd's repo, its files, and the registry.
 * @param allowNew Whether the input can name a path that does not exist.
 */
async function absolutePath(input: string, ctx: PathCtx, allowNew: boolean): Promise<Resolution> {
  if (input.startsWith("/") || input.startsWith("~/"))
    return allowNew ? { ok: true, path: canonical(expandHome(input)) } : resolvePath(undefined, input);
  const prefixed = REPO_PATH.exec(input);
  const [root, index, rest] =
    !prefixed || prefixed[1] === ctx.repo ? [ctx.root, ctx.index, prefixed?.[2] ?? input] : [ctx.registry.get(prefixed[1]), undefined, prefixed[2]];
  if (root === undefined || !existsSync(root)) return { ok: false, reason: "none", candidates: [] };
  const resolved = resolvePath(index ?? (await fileIndex(root)), rest);
  if (resolved.ok || resolved.reason === "ambiguous" || !allowNew) return resolved;
  return { ok: true, path: canonical(join(root, rest)) };
}

/**
 * Returns what is wrong with the form of a stored path: an absolute path, a
 * `..` segment, or, in the global store, a path without `<repo>:` or `~/`.
 *
 * @param stored The stored path.
 * @param owner The repo of the store that holds the plan; undefined for the
 *              global store.
 *
 * @returns The problem, or undefined for a valid form.
 */
export function storedFormProblem(stored: string, owner: string | undefined): string | undefined {
  if (stored.startsWith("/")) return `${stored} is absolute. A plan stores repo-relative or ~/ paths`;
  const prefixed = REPO_PATH.exec(stored);
  const path = prefixed ? prefixed[2] : stored.replace(/^~\//, "");
  if (path.split("/").includes("..")) return `${stored} has a .. segment`;
  if (owner === undefined && !prefixed && !stored.startsWith("~/")) return `${stored} needs a <repo>: prefix in a global plan`;
  return undefined;
}

/**
 * Returns the absolute path of a stored path.
 *
 * @param stored The stored path.
 * @param owner The repo of the store that holds the plan. A stored path
 *              without a `<repo>:` prefix is relative to its root.
 * @param registry Repo name to the root its paths resolve against.
 *
 * @returns The path, or undefined for a repo not in `registry`.
 */
export function fromStored(stored: string, owner: string | undefined, registry: Registry): string | undefined {
  if (stored.startsWith("~/")) return expandHome(stored);
  const prefixed = REPO_PATH.exec(stored);
  const [repo, path] = prefixed ? [prefixed[1], prefixed[2]] : [owner, stored];
  const root = repo === undefined ? undefined : registry.get(repo);
  return root === undefined ? undefined : join(root, path);
}
