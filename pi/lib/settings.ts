import { isAbsolute } from "node:path";
import type { ExpandOptions } from "./expand.ts";
import { canonical, expandHome } from "./paths.ts";

/** The injection size limits, in characters, when the settings set none or an invalid value. */
export const DEFAULT_LIMITS = { fileLimit: 5000, totalLimit: 8000 };

/**
 * Returns the canonical paths of a settings value that lists absolute or `~/`
 * paths.
 *
 * @param value The settings value. Undefined is an empty list.
 *
 * @returns The canonical paths, `~/` expanded, or undefined when `value` is not
 *          a list of absolute or `~/` paths.
 */
export function settingPaths(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && isAbsolute(expandHome(v)))) return undefined;
  return value.map((path) => canonical(expandHome(path)));
}

/**
 * Returns the expansion options of pi's settings: `injection.trustedDirs`,
 * `injection.fileLimit` and `injection.totalLimit` (in characters).
 *
 * @param settings pi's merged settings.
 *
 * @returns The options, and `problem` when a value is invalid. An invalid
 *          `trustedDirs` becomes no trusted directories. An invalid limit, or
 *          a `fileLimit` more than `totalLimit`, sets both default limits.
 *          When `injection` is not an object, all options are defaults.
 */
export function expandOptions(settings: object): ExpandOptions & { problem?: string } {
  const injection = (settings as { injection?: unknown }).injection ?? {};
  if (typeof injection !== "object" || Array.isArray(injection))
    return { trustedDirs: [], ...DEFAULT_LIMITS, problem: "Settings: injection must be an object; using the defaults." };
  const { trustedDirs: dirs, fileLimit = DEFAULT_LIMITS.fileLimit, totalLimit = DEFAULT_LIMITS.totalLimit } = injection as Record<string, unknown>;
  const problems: string[] = [];
  const paths = settingPaths(dirs);
  if (paths === undefined) problems.push("injection.trustedDirs must be a list of absolute or ~/ paths; using none.");
  const valid = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;
  const defaults = `using fileLimit ${DEFAULT_LIMITS.fileLimit} and totalLimit ${DEFAULT_LIMITS.totalLimit}`;
  let limits = { fileLimit, totalLimit } as typeof DEFAULT_LIMITS;
  if (!valid(fileLimit) || !valid(totalLimit)) {
    problems.push(`injection.fileLimit and injection.totalLimit must be positive integers; ${defaults}.`);
    limits = DEFAULT_LIMITS;
  } else if (fileLimit > totalLimit) {
    problems.push(`injection.fileLimit (${fileLimit}) is more than injection.totalLimit (${totalLimit}); ${defaults}.`);
    limits = DEFAULT_LIMITS;
  }
  const options = { trustedDirs: paths ?? [], ...limits };
  return problems.length ? { ...options, problem: `Settings: ${problems.join(" ")}` } : options;
}
