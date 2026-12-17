// Runs each case of `corpus.json` (decisions of the Lua implementation, which
// this extension replaced; the corpus is a fixed record of them) through
// `decide`. A case must give the Lua outcome, or the outcome that
// `corpus-resolved.json` gives it with the reason the two differ: a design
// change (`Change:`), or a gap of the corpus harness (`Harness:`).
//
// CORPUS_RESOLVE=<file> writes every case whose outcome differs from its Lua
// outcome to <file>, with the reason that `corpus-resolved.json` gives, if any.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import type { Verdict } from "../cause.ts";
import { callKey, type DecideContext, decide } from "../decide.ts";
import { compileScope } from "../grants/scope.ts";
import { DEFAULT_POLICY, type PolicyRule } from "../policy.ts";
import { classify } from "../../call-analysis/commands/classify.ts";
import { analyserOf, type Commands, commandsFrom, loadPython, loadZsh, toolEffects } from "../../call-analysis/index.ts";
import { analyse } from "../../call-analysis/shell/walk.ts";
import { SessionState } from "../state.ts";

type Outcome = "allow" | "reject" | "undecided";

type Setup = {
  approved_kinds?: string[];
  classifier?: boolean;
  bundled_rules?: boolean;
  cache?: Record<string, "allow" | "reject">;
  cwd?: string;
  files?: Record<string, string>;
  git?: Record<string, { tracked: string[] }>;
  grants?: string[];
  remembered?: string[];
  rules?: Record<string, unknown>;
  settings_globs?: { allow?: string[]; deny?: string[]; ask?: string[] };
  safeguard?: { outcome: string; citedRule?: string };
  symlinks?: Record<string, string>;
  tier?: "read_only" | "safe_write" | null;
};

type Case = {
  source: string;
  name: string;
  via: string;
  tool: string;
  kind?: string;
  command?: string;
  path?: string;
  input?: Record<string, unknown> | [];
  diff?: { old?: string[]; new?: string[]; all?: boolean };
  expected: Outcome;
  setup: Setup;
};

type Resolution = { id: string; expected: Outcome; reason: string };

/** The path that stands for the Lua tests' temp directory, and its resolved form. */
const PLACEHOLDER = "/tmp/agentic-corpus";
const RESOLVED_PLACEHOLDER = "/private/tmp/agentic-corpus";

/** The Lua tests' tool names that are not pi's. */
const PI_TOOL: Record<string, string> = { execute: "bash", search: "grep" };

/** The Lua gate kind of each list of settings.json globs. */
const GLOB_KINDS = { allow: "read_only", deny: "deny", ask: "ask" } as const;

/**
 * The policy of the corpus: a Lua deny gate becomes a `sys` effect, which
 * this rule rejects, so that a deny in every parse rejects and one in some
 * parse only may ask, as in Lua.
 */
const LUA_DENY: PolicyRule = { effect: "sys", verdict: "deny" };

/** The fields of the Lua cache key per kind (`PermissionManager:_build_cache_key`). */
const LUA_KEY_FIELDS: Record<string, string[]> = {
  edit: ["file_path", "filePath", "path"],
  write: ["file_path", "filePath", "path"],
  move: ["file_path", "filePath", "path"],
  delete: ["file_path", "filePath", "path"],
  execute: ["command"],
  fetch: ["url"],
};

const here = import.meta.dirname;
const corpusText = readFileSync(join(here, "corpus.json"), "utf8");
const resolutions: Resolution[] = JSON.parse(readFileSync(join(here, "corpus-resolved.json"), "utf8"));
const parser = await loadZsh(join(here, "../../dist"));
const python = await loadPython(join(here, "../../dist"));
const bundled = JSON.parse(readFileSync(join(here, "../../call-analysis/commands/commands.json"), "utf8"));
const tmpRoots = ["/tmp", tmpdir()].flatMap((p) => [p, realpathSync(p)]);

const base = mkdtempSync(join(tmpdir(), "corpus-"));
const realBase = realpathSync(base);
after(() => rmSync(base, { recursive: true, force: true }));

/** The case with its placeholder paths moved to this run's directory. */
const relocate = (text: string) => text.replaceAll(RESOLVED_PLACEHOLDER, realBase).replaceAll(PLACEHOLDER, base);

/** A Lua table in the order of `stable_repr`: `k=v` sorted by key. */
function luaRepr(t: Record<string, unknown>): string {
  return Object.keys(t)
    .sort()
    .map((k) => `${k}=${typeof t[k] === "object" ? "{}" : t[k]}`)
    .join("|");
}

/** The key the Lua cache gave the case's call. */
function luaKey(c: Case, raw: Record<string, unknown>): string | undefined {
  const kind = (c.kind ?? (c.command ? "execute" : c.tool)).trim().toLowerCase();
  const fields = LUA_KEY_FIELDS[kind];
  if (fields) {
    const parts = fields.map((f) => raw[f]).filter((v) => v !== undefined && v !== "");
    return parts.length === 0 ? undefined : [kind, ...parts].join(":");
  }
  const data = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== "description" && k !== "timeout"));
  return Object.keys(data).length === 0 ? undefined : `${kind}:${luaRepr(data)}`;
}

/** Empties the run's directory, then creates the case's files, symlinks and git repositories. Returns the cwd. */
function setUpCase(setup: Setup): string {
  rmSync(realBase, { recursive: true, force: true });
  mkdirSync(realBase, { recursive: true });
  for (const [path, text] of Object.entries(setup.files ?? {})) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  for (const [path, to] of Object.entries(setup.symlinks ?? {})) {
    mkdirSync(dirname(path), { recursive: true });
    rmSync(path, { force: true });
    symlinkSync(to, path);
  }
  for (const [root, { tracked }] of Object.entries(setup.git ?? {})) {
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
    git("init", "-q");
    if (tracked.length > 0) {
      git("add", "--", ...tracked);
      git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "x");
    }
  }
  const cwd = setup.cwd ?? join(realBase, "cwd");
  mkdirSync(cwd, { recursive: true });
  return cwd;
}

/** A Lua `writes` item as an effect: its options' values are files that the command truncates. */
function writeEffect({ options, ...globs }: { options: string[]; not_files?: string[]; opaque?: string[] }): unknown {
  return { kind: "write", mode: "truncate", targets: { options }, ...globs };
}

/**
 * Lua rules as command data. Each list field the Lua JSON wrote as `{}` (an
 * empty Lua table) is `[]`. The allow gates (`read_only`, `safe_write`) are
 * `calls`, and a command with none knows no call; a `safe_write` gate is
 * also a format effect, which the default policy allows and a read_only
 * tier asks about (`TIER_READ_ONLY`); an `ask` gate is a run effect,
 * which the policy asks about; a `deny` gate is a sys effect (`LUA_DENY`);
 * `writes` are effects. The `*` entry keeps only its calls.
 */
function luaCommands(rules: Record<string, unknown> = {}): Record<string, unknown> {
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : []);
  const effect = (kind: object) => (when: Record<string, unknown>) => (Object.keys(when).length > 0 ? { when, ...kind } : kind);
  return Object.fromEntries(
    Object.entries(rules).map(([name, entry]) => {
      if (!entry || typeof entry !== "object") return [name, entry];
      const e = entry as Record<string, unknown>;
      const calls = [...list(e.read_only), ...list(e.safe_write)];
      if (name === "*") return [name, { calls }];
      const effects = [
        ...list(e.safe_write).map(effect({ kind: "write", mode: "format" })),
        ...list(e.ask).map(effect({ kind: "run" })),
        ...list(e.deny).map(effect({ kind: "sys" })),
        ...list(e.writes).map((w) => writeEffect(w as Parameters<typeof writeEffect>[0])),
      ];
      const arity = e.arity && typeof e.arity === "object" && Object.keys(e.arity).length > 0 ? { arity: e.arity } : {};
      return [name, { calls, ...(effects.length > 0 ? { effects } : {}), ...arity, ...(Array.isArray(e.runs) ? { runs: e.runs } : {}) }];
    }),
  );
}

/** The policy rule that stands for Lua's read_only tier: a call that writes asks. */
const TIER_READ_ONLY: PolicyRule = { effect: "write", verdict: "ask" };

/**
 * Lua user rules for settings.json `Bash(...)` globs of the forms `name`,
 * `name *`, `name word… *` and `name word… word*`: a gate on the positionals.
 * A settings allow applies at either tier, so it becomes a `read_only` gate
 * (`calls` by `luaCommands`). Other forms are left out.
 */
function globRules(globs: Setup["settings_globs"] = {}): Record<string, Record<string, unknown[]>> {
  const rules: Record<string, Record<string, unknown[]>> = {};
  for (const [list, kind] of Object.entries(GLOB_KINDS)) {
    for (const glob of globs[list as keyof typeof GLOB_KINDS] ?? []) {
      const [name, ...rest] = glob.split(" ");
      if (rest.at(-1) === "*") rest.pop();
      if (rest.some((w) => w.includes("*") && !w.endsWith("*")) || rest.slice(0, -1).some((w) => w.includes("*"))) continue;
      const entry = rules[name!] ?? {};
      rules[name!] = entry;
      entry[kind] = [...(entry[kind] ?? []), rest.length > 0 ? { positionals: rest } : {}];
    }
  }
  return rules;
}

/**
 * The outcome and verdict that `decide` gives a case. None for a shell call
 * under no tier (Lua approved no shell command), which the policy has no
 * equal of.
 */
async function run(c: Case): Promise<{ outcome: Outcome; verdict: Verdict } | undefined> {
  const setup = c.setup;
  if (c.command !== undefined && setup.tier == null) return undefined;
  // The rules a test gave are the whole rule set when the bundled rules are off.
  const own = luaCommands(setup.rules);
  const globs = luaCommands(globRules(setup.settings_globs));
  const layers = setup.bundled_rules ? [bundled, { ...own, ...globs }] : [own, globs];
  // Rules that the Lua schema accepted and this schema rejects fail to load, as in pi.
  let rules: Commands | Error;
  try {
    rules = commandsFrom(layers[0], layers[1]);
  } catch (error) {
    rules = error as Error;
  }
  const cwd = setUpCase(setup);
  const raw = Array.isArray(c.input) ? {} : { ...c.input };
  const tool = c.command !== undefined ? "bash" : (PI_TOOL[c.tool] ?? c.tool);
  const input: Record<string, unknown> = c.command !== undefined ? { command: c.command } : { ...raw };
  // A Lua test that gave no path meant any path.
  const path = raw.file_path ?? raw.filePath ?? (["read", "edit", "write"].includes(tool) ? join(realBase, "any") : undefined);
  if (path !== undefined) input.path = path;
  if (tool === "edit") input.edits = [{ oldText: c.diff?.old?.join("\n") ?? "", newText: c.diff?.new?.join("\n") ?? "" }];
  if (tool === "write") input.content = "";

  const state = new SessionState();
  for (const scope of setup.grants ?? []) state.scopes.set(scope, compileScope(scope, scope));
  for (const text of rules instanceof Error ? [] : (setup.remembered ?? [])) {
    const a = analyse(text, { parser, classify: (leaf) => classify(leaf, rules as Commands), cwd: undefined, fs: { realpath: () => undefined, exists: () => false, readFile: () => undefined, isDirectory: () => false, isFile: () => false } });
    for (const leaf of a.leaves) state.remembered.add(leaf.key);
  }
  const policy = [LUA_DENY, ...(setup.tier === "read_only" ? [TIER_READ_ONLY] : []), ...DEFAULT_POLICY];
  const ctx: DecideContext = {
    cwd,
    options: { policy, classifier: setup.classifier ?? false },
    loadAnalyser: async () => {
      if (rules instanceof Error) throw rules;
      const commands = rules;
      return analyserOf({ zsh: parser, python }, () => ({ commands, userErrors: [] }), { shellPath: "/bin/zsh" });
    },
    tmpRoots,
    protectedPaths: [],
    safeguard: setup.safeguard,
  };
  const cached = setup.cache?.[luaKey(c, c.command !== undefined ? { command: c.command } : raw) ?? ""];
  // Only the Lua key of the case's own call is kept: any other names a different call.
  if (cached) state.cache.set(callKey(tool, toolEffects(tool, input, cwd), input), cached === "allow");
  const { verdict } = await decide(tool, input, state, ctx);
  return { outcome: verdict.allow === true ? "allow" : verdict.allow === false ? "reject" : "undecided", verdict };
}

const caseId = (line: string) => createHash("sha256").update(line).digest("hex").slice(0, 12);

test("decide gives each corpus case its Lua outcome or its resolved outcome", async () => {
  const lines = corpusText.split("\n").filter((l) => l.startsWith("{"));
  const byId = new Map(resolutions.map((r) => [r.id, r]));
  const used = new Set<string>();
  const differences: unknown[] = [];
  const failures: string[] = [];
  for (const line of lines) {
    const id = caseId(line.replace(/,$/, ""));
    const c: Case = JSON.parse(relocate(line.replace(/,$/, "")));
    const result = await run(c);
    const resolution = byId.get(id);
    if (resolution) used.add(id);
    if (!result) continue;
    const { outcome: actual, verdict } = result;
    if (actual !== c.expected) {
      differences.push({ id, source: c.source, name: c.name, call: c.command ?? c.path ?? c.tool, lua: c.expected, ts: actual, causes: verdict.causes.map((k) => [k.code, k.subject, k.detail]), reason: resolution?.reason });
    }
    const expected = resolution?.expected ?? c.expected;
    if (actual !== expected) failures.push(`${id} ${c.source} ${c.name}: ${c.command ?? c.path ?? c.tool}: expected ${expected}, got ${actual}`);
  }
  if (process.env.CORPUS_RESOLVE) writeFileSync(process.env.CORPUS_RESOLVE, `${JSON.stringify(differences, null, 1)}\n`);
  const stale = resolutions.filter((r) => !used.has(r.id)).map((r) => r.id);
  assert.deepEqual(stale, [], "resolutions of no corpus case");
  assert.deepEqual(failures, []);
});
