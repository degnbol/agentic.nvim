import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The class of operation of a tool call. `plan`: plan_edit's schema-checked
 * writes of plan stores and the repo registry, and reads of the source files
 * its changes name. `other`: an unknown tool, or
 * input that does not have the fields of the tool.
 */
export type ToolKind = "read" | "search" | "edit" | "write" | "execute" | "plan" | "other";

/** The kind of a tool call and the paths it names. */
export type ToolTarget = {
  kind: ToolKind;
  /** The shell command of an `execute` call. */
  command?: string;
  /** The absolute paths the call names. */
  paths: string[];
};

const OTHER: ToolTarget = { kind: "other", paths: [] };

/** pi's tools that take a path, with their kind and whether the path is optional (the cwd when absent). */
const PATH_TOOLS: Record<string, { kind: ToolKind; optional: boolean }> = {
  read: { kind: "read", optional: false },
  edit: { kind: "edit", optional: false },
  write: { kind: "write", optional: false },
  grep: { kind: "search", optional: true },
  find: { kind: "search", optional: true },
  ls: { kind: "search", optional: true },
};

/** The tools of the plugin's own extensions (files under `pi/`), with their kind. */
const BUNDLED_TOOLS: Record<string, ToolKind> = {
  plan_query: "read",
  plan_edit: "plan",
};

/**
 * The kind of a pi tool call and the paths it names.
 *
 * Args:
 *     toolName: The tool's name.
 *     input: The call's input.
 *     cwd: The absolute directory relative paths resolve against.
 *     bundled: The tool is registered by an extension under the plugin's `pi/`.
 *
 * Returns:
 *     The target. Kind `other` for an unknown tool, or input
 *     that does not have the tool's fields. A tool of `BUNDLED_TOOLS`
 *     with `bundled` has no paths.
 */
export function toolTarget(toolName: string, input: Record<string, unknown>, cwd: string, bundled = false): ToolTarget {
  if (bundled && Object.hasOwn(BUNDLED_TOOLS, toolName)) return { kind: BUNDLED_TOOLS[toolName]!, paths: [] };
  if (toolName === "bash") {
    return typeof input.command === "string" ? { kind: "execute", command: input.command, paths: [] } : OTHER;
  }
  const tool = Object.hasOwn(PATH_TOOLS, toolName) ? PATH_TOOLS[toolName] : undefined;
  if (!tool) return OTHER;
  const path = input.path;
  if (typeof path === "string") return { kind: tool.kind, paths: [resolveToolPath(path, cwd)] };
  return path === undefined && tool.optional ? { kind: tool.kind, paths: [cwd] } : OTHER;
}

/**
 * The part of a tool call's input that its decision approves: the command of
 * a bash call, whose other fields (`timeout`, `description`) the decision
 * does not read, else the whole input.
 *
 * Args:
 *     toolName: The tool's name.
 *     input: The call's input.
 *
 * Returns:
 *     The approved part.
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
 * Args:
 *     path: The path argument as the model wrote it.
 *     cwd: The absolute directory relative paths resolve against.
 *
 * Returns:
 *     The absolute path.
 */
function resolveToolPath(path: string, cwd: string): string {
  let normalized = path.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
  if (normalized.startsWith("@")) normalized = normalized.slice(1);
  if (normalized === "~") normalized = homedir();
  else if (normalized.startsWith("~/")) normalized = join(homedir(), normalized.slice(2));
  else if (normalized.startsWith("file://")) normalized = fileURLToPath(normalized);
  return isAbsolute(normalized) ? resolve(normalized) : resolve(cwd, normalized);
}
