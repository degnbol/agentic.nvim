/**
 * The facts of an effect's target that a policy rule tests: what the file
 * system and git say about the file or directory, and which scopes hold it.
 */
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix } from "node:path";
import { editableText } from "../lib/edits.ts";
import { type FileRecord, ownedLines } from "../lib/ledger.ts";
import { gitRoot, isIgnored } from "../lib/paths.ts";
import { editParts } from "./grants/edits.ts";
import { type ChangeKind, type EditPart, type FileState, overwrittenHunks, unrecoverableReason } from "./grants/recoverable.ts";
import { changeTarget, isAtOrBelow, isBelowAny, resolvePath, type Scope, scopeContains } from "./grants/scope.ts";
import type { Replacement, WriteMode } from "../call-analysis/index.ts";
import { diffHunks, isTracked } from "./util/git.ts";

/** The target of an effect: a file, or a directory whose files below it are not known. */
export type EffectTarget = ({ path: string } | { dir: string }) & {
  /** How a write changes the target; undefined for a read. */
  mode?: WriteMode;
  /** The replacements of an edit, which locate the lines it changes. */
  replacements?: readonly Replacement[];
};

/** The scopes that a target can be in. `store` comes from the effect, not from the target (`PolicyEffect`). */
export const TARGET_SCOPES = ["granted", "tmp", "project", "home", "store"] as const;
export type TargetScope = (typeof TARGET_SCOPES)[number];

/**
 * The facts of a target. A fact that git or the file system cannot tell is
 * undefined: it matches neither value of a rule.
 */
export type TargetFacts = {
  exists?: boolean;
  directory?: boolean;
  /** Tracked in the index of its git repository; false outside a repository. */
  tracked?: boolean;
  /** Tracked, with unstaged changes. */
  dirty?: boolean;
  /** The write can be undone (`unrecoverableReason`). Undefined for a read and for a directory target. */
  recoverable?: boolean;
  /** Ignored by git; false outside a repository. */
  ignored?: boolean;
  /** An earlier write of the same call wrote the path. */
  written_earlier: boolean;
  /** The scopes that hold the target in every form: as written, resolved, and (for a delete) the link itself. */
  scopes: ReadonlySet<TargetScope>;
};

/** The session values that the facts of a target depend on. */
export type FactsEnv = {
  /** The absolute directory that the call runs in: its git root is the `project` scope. */
  cwd: string;
  /** The grant scopes. */
  scopes: readonly Scope[];
  /** The temp roots, in literal and resolved form. */
  tmpRoots: readonly string[];
  /** The file records of the session, which own lines of earlier edits. */
  records: readonly FileRecord[];
};

/**
 * The kind of change that a write makes.
 *
 * @param mode How the write changes the file.
 * @param replacements The replacements of an edit.
 *
 * @returns `delete` for a delete, `edit` when replacements are given, else `write`.
 */
function changeKind(mode: WriteMode, replacements: readonly Replacement[] | undefined): ChangeKind {
  if (mode === "delete") return "delete";
  return replacements ? "edit" : "write";
}

/**
 * The state of a file as git and the disk give it.
 *
 * @param target The resolved path the change acts on.
 * @param tmp The path is below a temp root in literal and resolved form.
 * @param records The session's file records.
 * @param edits The replacements of an edit, or undefined for another kind of
 *              change. When given, the file's text is read.
 *
 * @returns The state, with the edit's parts.
 *
 * @throws When the file's text cannot be read.
 */
export async function fileState(
  target: string,
  tmp: boolean,
  records: readonly FileRecord[],
  edits: readonly Replacement[] | undefined,
): Promise<{ state: FileState; parts: EditPart[] }> {
  const st = lstatSync(target, { throwIfNoEntry: false });
  const exists = st !== undefined;
  const root = gitRoot(posix.dirname(target));
  const tracked = root ? await isTracked(root, target) : false;
  const hunks = root && tracked && exists ? await diffHunks(root, target) : [];
  let text = "";
  if (edits && exists && !st.isDirectory()) text = editableText(readFileSync(target, "utf8"));
  const parts = editParts(text, edits ?? []);
  const overwrites = parts.some((part) => overwrittenHunks(part, hunks ?? []).some((h) => h.count > 0));
  return {
    state: {
      exists,
      isDirectory: st?.isDirectory() ?? false,
      tracked: tracked === true,
      gitUnknown: exists && (tracked === undefined || hunks === undefined),
      hunks: hunks ?? [],
      tmp,
      // Attribution runs git blame: only when an overwritten hunk has lines on disk. A failure owns nothing.
      owned: root && overwrites ? await ownedLines(records, root, target, text).catch(() => new Set<number>()) : new Set(),
    },
    parts,
  };
}

/** Whether every form is at or below the directory, in its literal or resolved form. */
function allBelow(forms: readonly string[], dir: string): boolean {
  const roots = [posix.normalize(dir), resolvePath(dir)].filter((r) => r !== undefined);
  return forms.every((f) => roots.some((r) => isAtOrBelow(f, r)));
}

/**
 * The facts of an effect's target.
 *
 * @param target The target, with an absolute path or directory.
 * @param written The normalised paths that earlier writes of the same call write.
 * @param env The grants, temp roots, records and cwd.
 *
 * @returns The facts. A path that does not resolve (a `..` segment, a broken
 *          link) has no fact but `written_earlier` and no scope.
 */
export async function targetFacts(target: EffectTarget, written: ReadonlySet<string>, env: FactsEnv): Promise<TargetFacts> {
  const raw = "path" in target ? target.path : target.dir;
  const literal = posix.normalize(raw);
  const written_earlier = written.has(literal);
  // Resolved from the path as written: `..` after a link lands elsewhere than the normalised text says.
  const real = resolvePath(raw);
  const acted = real === undefined ? undefined : changeTarget(target.mode === "delete", literal, real);
  if (real === undefined || acted === undefined) return { written_earlier, scopes: new Set() };
  const forms = [literal, real, acted];
  const scopes = new Set<TargetScope>();
  if (forms.every((p) => env.scopes.some((s) => scopeContains(s, p)))) scopes.add("granted");
  const tmp = forms.every((p) => isBelowAny(p, env.tmpRoots));
  if (tmp) scopes.add("tmp");
  const project = gitRoot(env.cwd);
  if (project !== undefined && allBelow(forms, project)) scopes.add("project");
  if (allBelow(forms, homedir())) scopes.add("home");

  const root = gitRoot(posix.dirname(acted));
  const ignored = root ? await isIgnored(root, acted) : false;
  if ("dir" in target) {
    const st = lstatSync(acted, { throwIfNoEntry: false });
    return { exists: st !== undefined, directory: st?.isDirectory() ?? false, ignored, written_earlier, scopes };
  }
  let checked: Awaited<ReturnType<typeof fileState>>;
  try {
    checked = await fileState(acted, tmp, env.records, target.replacements);
  } catch {
    // The text of an edit's file cannot be read: only the facts of the disk are known.
    const st = lstatSync(acted, { throwIfNoEntry: false });
    return { exists: st !== undefined, directory: st?.isDirectory() ?? false, ignored, written_earlier, scopes };
  }
  const { state, parts } = checked;
  const known = !state.gitUnknown;
  const recoverable =
    known && target.mode !== undefined ? unrecoverableReason(changeKind(target.mode, target.replacements), state, parts) === undefined : undefined;
  return {
    exists: state.exists,
    directory: state.isDirectory,
    ...(known ? { tracked: state.tracked, dirty: state.tracked && state.hunks.length > 0 } : {}),
    ...(recoverable === undefined ? {} : { recoverable }),
    ...(ignored === undefined ? {} : { ignored }),
    written_earlier,
    scopes,
  };
}
