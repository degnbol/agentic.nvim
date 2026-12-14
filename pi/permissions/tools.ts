import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { FETCH_TARGET } from "../lib/target.ts";

/**
 * The class of operation of a tool call. `plan`: plan_edit's schema-checked
 * writes of plan stores and the repo registry, and reads of the source files
 * its changes name. `fetch`: reads public data over GET; the input may
 * choose a public host, as web_fetch of a plain public URL does. It can also
 * read the user's local data, and writes only the tool's caches and the files
 * it names, each mode 0600. Only an extension's declaration gives this kind.
 * `other`: an unknown
 * tool, or input that does not have the fields of the tool.
 */
export type ToolKind = "read" | "search" | "edit" | "write" | "execute" | "plan" | "fetch" | "other";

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
  usage_info: "read",
};

/**
 * The kind of a tool by its name: one of pi's tools that take a path, or a
 * tool of the plugin's own extensions.
 *
 * @param toolName The tool's name.
 * @param bundled The tool is registered by an extension under the plugin's `pi/`.
 *
 * @returns The kind, or undefined for a tool whose kind its name does not give.
 */
export function toolKind(toolName: string, bundled = false): ToolKind | undefined {
  if (bundled && Object.hasOwn(BUNDLED_TOOLS, toolName)) return BUNDLED_TOOLS[toolName]!;
  return Object.hasOwn(PATH_TOOLS, toolName) ? PATH_TOOLS[toolName]!.kind : undefined;
}

/**
 * The kind of a pi tool call and the paths it names.
 *
 * @param toolName The tool's name.
 * @param input The call's input.
 * @param cwd The absolute directory relative paths resolve against.
 * @param bundled The tool is registered by an extension under the plugin's `pi/`.
 * @param declared The targets that the tool's own extension declared for the call.
 *
 * @returns The target. A known tool of the plugin's own extensions has no
 *          paths when `bundled` is true. Another tool that is not pi's gets
 *          `{ kind: "fetch", paths: [] }` when `declared` is not empty and
 *          holds only that value. Else kind `other` for an unknown tool, or input
 *          that does not have the tool's fields.
 */
export function toolTarget(toolName: string, input: Record<string, unknown>, cwd: string, bundled = false, declared: readonly unknown[] = []): ToolTarget {
  const kind = toolKind(toolName, bundled);
  const tool = Object.hasOwn(PATH_TOOLS, toolName) ? PATH_TOOLS[toolName] : undefined;
  if (kind !== undefined && !tool) return { kind, paths: [] };
  if (toolName === "bash") {
    return typeof input.command === "string" ? { kind: "execute", command: input.command, paths: [] } : OTHER;
  }
  if (kind === undefined || !tool) return declared.length > 0 && declared.every((d) => isDeepStrictEqual(d, FETCH_TARGET)) ? { kind: "fetch", paths: [] } : OTHER;
  const path = input.path;
  if (typeof path === "string") return { kind, paths: [resolveToolPath(path, cwd)] };
  return path === undefined && tool.optional ? { kind, paths: [cwd] } : OTHER;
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
