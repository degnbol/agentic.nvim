// The steer check of shell calls: a command that rewrites an existing file
// (a truncating redirect, tee, an in-place editor, inline python) is
// rejected once and steered to the edit tool, whose diff the user reviews.
import { posix } from "node:path";
import { type Cause, cause } from "./cause.ts";
import { isBelowAny } from "./grants/scope.ts";
import type { Analysis, Effect, FileAccess } from "../call-analysis/index.ts";

/** What the steer check reads besides the analysis. */
export type SteerEnv = {
  /** The name of the active edit tool; undefined when none is active. */
  editTool?: string;
  /** The temp roots, in literal and resolved form. */
  tmpRoots: readonly string[];
  fs: FileAccess;
  /** The keys that earlier steers claimed in the active context. */
  claimed: ReadonlySet<string>;
};

/** The claim key of in-place editors (`sed -i`): one steer per session, as their operands may be a glob with no file to key on. */
const INPLACE_KEY = "inplace";

/** The claim key of inline python that writes a file it does not name. */
const PYTHON_KEY = "python";

/**
 * Whether a write leaves no existing file to edit: a path relative to an
 * unknown directory, a device, a new file, a file that is not regular, or a
 * file below a temp root.
 */
function isExempt(path: string, env: SteerEnv): boolean {
  if (!path.startsWith("/") || posix.normalize(path).startsWith("/dev/")) return true;
  const real = env.fs.realpath(path);
  return real === undefined || !env.fs.isFile(real) || isBelowAny(real, env.tmpRoots);
}

/** The writes that the steer check judges: a redirect's, inline python's, a write of a command's input (`tee`) and an in-place editor's. */
const isJudged = (effect: Effect) => effect.via === "redirect" || effect.via === "python" || effect.inPlace === true || effect.fromInput === true;

/**
 * The claim key of an effect that the steer check rejects, or undefined when
 * it passes. Only a judged write (`isJudged`) of mode truncate or modify
 * that is certain can be rejected: other writes of a command's data (a
 * formatter, an output file) pass. An in-place editor's write gives one key
 * for all its files; any other write gives the canonical path of its file.
 * A target that is not known passes, except for an in-place editor and for
 * inline python.
 */
function steerKey(effect: Effect, env: SteerEnv): string | undefined {
  if (effect.kind !== "write" || (effect.mode !== "truncate" && effect.mode !== "modify") || effect.possible || !isJudged(effect)) return undefined;
  if (effect.path !== undefined && isExempt(effect.path, env)) return undefined;
  if (effect.inPlace) return INPLACE_KEY;
  if (effect.path === undefined) return effect.via === "python" ? PYTHON_KEY : undefined;
  return `file\0${env.fs.realpath(effect.path)}`;
}

/**
 * The steer rejection of a shell command that rewrites an existing file
 * while the edit tool is active. Each key steers once: a key in
 * `env.claimed` passes.
 *
 * @param analysis The command's analysis.
 * @param env The environment of the check.
 *
 * @returns The `steer` cause, with the paths it steers as its subject and the
 *          range of the first write, and the keys to claim. Undefined when no
 *          write is steered or no edit tool is active.
 */
export function steerRejection(analysis: Analysis, env: SteerEnv): { cause: Cause; claims: string[] } | undefined {
  const tool = env.editTool;
  if (tool === undefined) return undefined;
  const claims = new Set<string>();
  const paths = new Set<string>();
  let first: Effect | undefined;
  for (const effect of analysis.effects) {
    const key = steerKey(effect, env);
    if (key === undefined || env.claimed.has(key)) continue;
    claims.add(key);
    if (effect.path !== undefined) paths.add(effect.path);
    first ??= effect;
  }
  if (!first) return undefined;
  const detail = `prefer the ${tool} tool for editing existing files; retry the command if it is one mechanical substitution across many files`;
  const subject = paths.size > 0 ? { subject: [...paths].join(", ") } : {};
  return { cause: cause("steer", { detail, range: first.range, ...subject }), claims: [...claims] };
}
