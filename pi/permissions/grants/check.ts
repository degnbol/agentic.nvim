/**
 * The fixed guards of a write: limits that no policy rule and no grant lifts,
 * nor a session allow, as they stop a call from changing a path other than
 * the one it was judged by.
 */
import { posix } from "node:path";
import { type Cause, cause } from "../cause.ts";
import { fileVersion } from "../../lib/file-version.ts";
import { changeTarget, isAtOrBelow, resolvePath } from "./scope.ts";

/** A path that a write effect names, and whether it deletes it. */
export type GuardTarget = { path: string; delete: boolean };

/** What the guards read besides the targets. */
export type GuardEnv = {
  /** Paths that no write may change, with what is below them. */
  protectedPaths: readonly string[];
};

/**
 * Whether a path is a protected path or below one, compared in literal and
 * resolved form.
 *
 * @param path An absolute path.
 * @param protectedPaths Absolute paths.
 *
 * @returns True when the path is protected.
 */
export function isProtectedPath(path: string, protectedPaths: readonly string[]): boolean {
  const roots = protectedPaths.flatMap((r) => [posix.normalize(r), resolvePath(r)]).filter((r) => r !== undefined);
  const forms = [posix.normalize(path), resolvePath(path)].filter((p) => p !== undefined);
  return forms.some((p) => roots.some((r) => isAtOrBelow(p, r)));
}

/** Where a write lands, and the version of the file it acts on, when it was checked. */
export type Snapshot = { delete: boolean; path: string; real: string; target: string; version: string };

/**
 * Checks each write target against the fixed guards: its path is absolute,
 * it resolves, and no form of it (as written, resolved, the link a delete
 * removes) is protected.
 *
 * @param targets The write targets, in the order they are made.
 * @param env The protected paths.
 *
 * @returns The `guard` cause of the first target that fails, or, when all
 *          pass, a snapshot of the paths and file version of each.
 */
export function guardRefusal(targets: readonly GuardTarget[], env: GuardEnv): { refusal: Cause } | { snapshots: Snapshot[] } {
  const snapshots: Snapshot[] = [];
  for (const t of targets) {
    const refuse = (detail: string) => ({ refusal: cause("guard", { subject: t.path, detail }) });
    if (!t.path.startsWith("/")) return refuse("a relative path");
    const path = posix.normalize(t.path);
    const real = resolvePath(t.path);
    const target = real === undefined ? undefined : changeTarget(t.delete, path, real);
    if (real === undefined || target === undefined) return refuse("the path does not resolve");
    if ([path, real, target].some((p) => isProtectedPath(p, env.protectedPaths))) return refuse("a protected path");
    snapshots.push({ delete: t.delete, path, real, target, version: fileVersion(target, { follow: false }) });
  }
  return { snapshots };
}

/**
 * The first snapshot whose path now resolves elsewhere, or whose file
 * changed on disk.
 *
 * @param snapshots The snapshots taken when the targets were checked.
 *
 * @returns The `guard` cause of the first target, or undefined when none changed.
 */
export function changedSnapshot(snapshots: readonly Snapshot[]): Cause | undefined {
  for (const s of snapshots) {
    const real = resolvePath(s.path);
    const target = real === undefined ? undefined : changeTarget(s.delete, s.path, real);
    if (real !== s.real || target !== s.target || fileVersion(s.target, { follow: false }) !== s.version) {
      return cause("guard", { subject: s.path, detail: "the file changed during the check" });
    }
  }
  return undefined;
}
