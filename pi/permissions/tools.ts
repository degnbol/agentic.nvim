import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Value from "typebox/value";
import { DeclaredEffect } from "../lib/target.ts";
import type { Replacement } from "./grants/edits.ts";
import type { EffectKind, NetMode, WriteMode } from "./rules/schema.ts";

/** What a tool call does to one target. At most one of `path`, `dir` and `host` names it; with none, the target is not known. */
export type ToolEffect = {
  kind: EffectKind;
  mode?: WriteMode | NetMode;
  /** An absolute file path. */
  path?: string;
  /** An absolute directory whose files below it are not known. */
  dir?: string;
  /** The host of a net effect. */
  host?: string;
  /** The target is a store of the plugin's own tools. */
  store?: true;
  /** The replacements of an edit. */
  replacements?: readonly Replacement[];
};

/** What a tool call does: the shell command of a bash call, whose effects its analysis gives, or the call's effects. */
export type ToolEffects = { command?: string; effects: ToolEffect[] };

/** pi's tools that take a path, with the effect of a call on it and whether the path is optional (the cwd when absent). */
const PATH_TOOLS: Record<string, { effect: (path: string, input: Record<string, unknown>) => ToolEffect; optional: boolean }> = {
  read: { effect: (path) => ({ kind: "read", path }), optional: false },
  edit: { effect: (path, input) => ({ kind: "write", mode: "modify", path, ...replacementsOf(input) }), optional: false },
  write: { effect: (path) => ({ kind: "write", mode: "truncate", path }), optional: false },
  grep: { effect: (dir) => ({ kind: "read", dir }), optional: true },
  find: { effect: (dir) => ({ kind: "read", dir }), optional: true },
  ls: { effect: (dir) => ({ kind: "read", dir }), optional: true },
};

/** The tools of the plugin's own extensions (files under `pi/`) that only read: their reads have no target. */
const BUNDLED_READERS = new Set(["plan_query", "usage_info"]);

/** The replacements of an edit's input, when they are a non-empty list of replacements. */
function replacementsOf(input: Record<string, unknown>): { replacements?: Replacement[] } {
  const edits = input.edits;
  const valid =
    Array.isArray(edits) &&
    edits.length > 0 &&
    edits.every((e) => typeof e === "object" && e !== null && typeof e.oldText === "string" && typeof e.newText === "string");
  return valid ? { replacements: edits as Replacement[] } : {};
}

/** The effects of one declaration, or undefined when it is not a `DeclaredEffect`. `store` stays only for a bundled tool. */
function declaredEffects(declared: unknown, bundled: boolean): ToolEffect[] | undefined {
  if (!Value.Check(DeclaredEffect, declared)) return undefined;
  if (declared.kind === "net") return [{ kind: "net", mode: declared.mode, ...(declared.host ? { host: declared.host } : {}) }];
  if (declared.kind === "read") return [{ kind: "read", path: declared.path }];
  const base: ToolEffect = { kind: "write", mode: declared.mode, ...(declared.store && bundled ? { store: true as const } : {}) };
  const targets = [...(declared.paths ?? []).map((path) => ({ path })), ...(declared.dirs ?? []).map((dir) => ({ dir }))];
  return targets.length > 0 ? targets.map((t) => ({ ...base, ...t })) : [base];
}

/**
 * What a tool call does.
 *
 * @param toolName The tool's name.
 * @param input The call's input.
 * @param cwd The absolute directory relative paths resolve against.
 * @param bundled The tool is registered by an extension under the plugin's `pi/`.
 * @param declared The effects that the tool's own extension declared for the call.
 *
 * @returns The shell command of a bash call. The effects of one of pi's
 *          tools that take a path, of a bundled reader (a read with no
 *          target), or of another tool that is not pi's from its non-empty
 *          declarations. Undefined for an unknown tool, input that does not
 *          have the tool's fields, or a declaration that is not a
 *          `DeclaredEffect`.
 */
export function toolEffects(toolName: string, input: Record<string, unknown>, cwd: string, bundled = false, declared: readonly unknown[] = []): ToolEffects | undefined {
  if (toolName === "bash") return typeof input.command === "string" ? { command: input.command, effects: [] } : undefined;
  const tool = Object.hasOwn(PATH_TOOLS, toolName) ? PATH_TOOLS[toolName]! : undefined;
  if (tool) {
    const path = input.path;
    if (typeof path === "string") return { effects: [tool.effect(resolveToolPath(path, cwd), input)] };
    return path === undefined && tool.optional ? { effects: [tool.effect(cwd, input)] } : undefined;
  }
  if (bundled && BUNDLED_READERS.has(toolName)) return { effects: [{ kind: "read" }] };
  if (declared.length === 0) return undefined;
  const effects = declared.map((d) => declaredEffects(d, bundled));
  return effects.every((e) => e !== undefined) ? { effects: effects.flat() } : undefined;
}

/**
 * The part of a tool call's input that its decision approves: the `command`
 * of a bash call, without its `timeout` and `description`, else the whole
 * input.
 *
 * @param toolName The tool's name.
 * @param input The call's input.
 *
 * @returns The approved part.
 */
export function approvedInput(toolName: string, input: Record<string, unknown>): unknown {
  return toolName === "bash" ? input.command : input;
}

/**
 * Resolves a tool's path argument as pi's tools do (`resolveToCwd` in pi's
 * `src/core/tools/path-utils.ts`, which pi does not export): unicode spaces
 * become spaces, a leading `@` is removed, `~` expands, a `file://` URL becomes its
 * path, and a relative path resolves against `cwd`. pi's `read` then also tries
 * other forms of a missing name (NFD, a macOS screenshot name), which this
 * does not.
 *
 * @param path The path argument as the model wrote it.
 * @param cwd The absolute directory relative paths resolve against.
 *
 * @returns The absolute path.
 */
function resolveToolPath(path: string, cwd: string): string {
  let normalized = path.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
  if (normalized.startsWith("@")) normalized = normalized.slice(1);
  if (normalized === "~") normalized = homedir();
  else if (normalized.startsWith("~/")) normalized = join(homedir(), normalized.slice(2));
  else if (normalized.startsWith("file://")) normalized = fileURLToPath(normalized);
  return isAbsolute(normalized) ? resolve(normalized) : resolve(cwd, normalized);
}
