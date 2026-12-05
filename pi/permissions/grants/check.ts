import { lstatSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { type Cause, cause } from "../cause.ts";
import { gitRoot } from "../../lib/paths.ts";
import { diffHunks, isTracked } from "../util/git.ts";
import { type EditRecord, editableText, editParts, ownedRanges, type Replacement } from "./edits.ts";
import { type ChangeKind, type FileState, isScratch, unrecoverableReason } from "./recoverable.ts";
import { isAtOrBelow, isBelowAny, resolvePath, type Scope, scopeContains } from "./scope.ts";

/** A change to one file that a tool call or a shell command makes. */
export type Change = {
  kind: ChangeKind;
  /** The path as the call names it. */
  path: string;
  /** The replacements of an `edit`. */
  edits?: readonly Replacement[];
};

/** The grants and the session facts that a grant check reads. */
export type GrantEnv = {
  scopes: Iterable<Scope>;
  /** The temp roots, in literal and resolved form. */
  tmpRoots: readonly string[];
  /** Paths that no grant covers, with what is below them. */
  protectedPaths: readonly string[];
  /** The edits of the session that applied. */
  edits: Iterable<EditRecord>;
  /** A delete of a scratch file clears when an earlier change of the same list wrote it. */
  tmpCleanup: boolean;
};

/** The identity of a file's version: mtime, size and inode, or `missing`. */
function versionKey(path: string): string {
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return st ? `${st.mtimeNs}:${st.size}:${st.ino}` : "missing";
}

/**
 * Whether a path is a protected path or below one, compared in literal and
 * resolved form.
 *
 * Args:
 *     path: An absolute path.
 *     protectedPaths: Absolute paths.
 *
 * Returns:
 *     True when the path is protected.
 */
export function isProtectedPath(path: string, protectedPaths: readonly string[]): boolean {
  const roots = protectedPaths.flatMap((r) => [posix.normalize(r), resolvePath(r)]).filter((r) => r !== undefined);
  const forms = [posix.normalize(path), resolvePath(path)].filter((p) => p !== undefined);
  return forms.some((p) => roots.some((r) => isAtOrBelow(p, r)));
}

/** Where a change lands, and the version of the file it acts on, when it was checked. */
export type Snapshot = { kind: ChangeKind; path: string; real: string; target: string; version: string };

/** The file a change acts on: a delete acts on a symlink itself, any other change on the file it points to. */
function changeTarget(kind: ChangeKind, path: string, real: string): string | undefined {
  if (kind !== "delete") return real;
  const dir = resolvePath(posix.dirname(path));
  return dir === undefined ? undefined : posix.join(dir, posix.basename(path));
}

/**
 * The state of the file a change acts on, as git and the disk give it.
 *
 * Args:
 *     target: The resolved path the change acts on.
 *     tmp: The path is below a temp root in literal and resolved form.
 *     records: The session's applied edits of `target`, for an edit.
 *     edits: The replacements of an edit, which need the file's text.
 *
 * Returns:
 *     The state, with the edit's parts.
 *
 * Throws:
 *     When the file's text cannot be read.
 */
async function fileState(
  target: string,
  tmp: boolean,
  records: readonly EditRecord[],
  edits: readonly Replacement[] | undefined,
): Promise<{ state: FileState; parts: ReturnType<typeof editParts> }> {
  const st = lstatSync(target, { throwIfNoEntry: false });
  const exists = st !== undefined;
  const root = gitRoot(posix.dirname(target));
  const tracked = root ? await isTracked(root, target) : false;
  const hunks = root && tracked && exists ? await diffHunks(root, target) : [];
  let text = "";
  if (edits && exists && !st.isDirectory()) text = editableText(readFileSync(target, "utf8"));
  const lines = text.split("\n");
  return {
    state: {
      exists,
      isDirectory: st?.isDirectory() ?? false,
      tracked: tracked === true,
      gitUnknown: exists && (tracked === undefined || hunks === undefined),
      hunks: hunks ?? [],
      tmp,
      ownedRanges: ownedRanges(records, lines),
    },
    parts: editParts(text, edits ?? []),
  };
}

/**
 * Checks each change against the grants. A change clears when its path is
 * absolute, a scope contains it in literal and resolved form (and, for a
 * delete, the path it acts on), it is not protected, and the change can be
 * undone. A delete of scratch clears when `tmpCleanup` is on, it is not a
 * directory, and an earlier change of the list wrote it.
 *
 * Each change is checked against the file as it is on disk now, not as the
 * earlier changes of the list leave it. A change that clears can be unsafe
 * after the earlier changes are made.
 *
 * Args:
 *     changes: The changes, in the order they are made.
 *     env: The grants and the session's facts.
 *
 * Returns:
 *     The `grant` cause of the first change that does not clear, or the
 *     snapshots that `changedSnapshot` verifies when all clear.
 */
export async function checkChanges(changes: readonly Change[], env: GrantEnv): Promise<{ refusal: Cause } | { snapshots: Snapshot[] }> {
  const scopes = [...env.scopes];
  const records = [...env.edits];
  const written = new Set<string>();
  const snapshots: Snapshot[] = [];
  for (const change of changes) {
    const refuse = (detail: string) => ({ refusal: cause("grant", { subject: change.path, detail }) });
    if (!change.path.startsWith("/")) return refuse("a relative path");
    const path = posix.normalize(change.path);
    const real = resolvePath(path);
    const target = real === undefined ? undefined : changeTarget(change.kind, path, real);
    if (real === undefined || target === undefined) return refuse("the path does not resolve");
    const version = versionKey(target);
    const forms = [path, real, target];
    if (forms.some((p) => isProtectedPath(p, env.protectedPaths))) return refuse("a protected path");
    if (!forms.every((p) => scopes.some((s) => scopeContains(s, p)))) return refuse("not in a grant scope");
    const tmp = isBelowAny(path, env.tmpRoots) && isBelowAny(real, env.tmpRoots);
    let checked: Awaited<ReturnType<typeof fileState>>;
    try {
      checked = await fileState(
        target,
        tmp,
        records.filter((r) => r.path === target),
        change.kind === "edit" ? (change.edits ?? []) : undefined,
      );
    } catch (error) {
      return refuse(`the file cannot be read: ${(error as Error).message}`);
    }
    if (change.kind === "delete" && isScratch(checked.state)) {
      if (!env.tmpCleanup) return refuse("a delete of a scratch file, with tmpCleanup off");
      if (checked.state.isDirectory) return refuse("a delete of a directory");
      if (!written.has(path)) return refuse("a delete of a scratch file that the command did not write");
    } else {
      const reason = unrecoverableReason(change.kind, checked.state, checked.parts);
      if (reason) return refuse(reason);
    }
    if (change.kind !== "delete") written.add(path);
    snapshots.push({ kind: change.kind, path, real, target, version });
  }
  return { snapshots };
}

/**
 * The first snapshot whose path now resolves elsewhere, or whose file
 * changed on disk.
 *
 * Args:
 *     snapshots: The snapshots of `checkChanges`.
 *
 * Returns:
 *     The `grant` cause of the first change, or undefined when none changed.
 */
export function changedSnapshot(snapshots: readonly Snapshot[]): Cause | undefined {
  for (const s of snapshots) {
    const real = resolvePath(s.path);
    const target = real === undefined ? undefined : changeTarget(s.kind, s.path, real);
    if (real !== s.real || target !== s.target || versionKey(s.target) !== s.version) {
      return cause("grant", { subject: s.path, detail: "the file changed during the check" });
    }
  }
  return undefined;
}

/**
 * The refusal of the first change that the grants do not clear
 * (`checkChanges`), or that changed during the check (`changedSnapshot`).
 *
 * Args:
 *     changes: The changes, in the order they are made.
 *     env: The grants and the session's facts.
 *
 * Returns:
 *     The `grant` cause, or undefined when all changes clear.
 */
export async function grantRefusal(changes: readonly Change[], env: GrantEnv): Promise<Cause | undefined> {
  const checked = await checkChanges(changes, env);
  return "refusal" in checked ? checked.refusal : changedSnapshot(checked.snapshots);
}
