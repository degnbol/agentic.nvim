/**
 * The fixed guards of a write: limits that no policy rule and no grant
 * lifts, as they stop a call from changing a path other than the one it was
 * judged by.
 */
import { posix } from "node:path";
import { type Cause, cause } from "../cause.ts";
import { fileVersion } from "../../lib/file-version.ts";
import { changeTarget, resolvePath } from "./scope.ts";

/** A path that a write effect names, and whether it deletes it. */
export type GuardTarget = { path: string; delete: boolean };

/** Where a write lands, and the version of the file it acts on, when it was checked. */
export type Snapshot = { delete: boolean; path: string; real: string; target: string; version: string };

/**
 * Checks each write target against the fixed guards: its path is absolute
 * and it resolves.
 *
 * @param targets The write targets, in the order they are made.
 *
 * @returns The `guard` cause of the first target that fails, or, when all
 *          pass, a snapshot of the paths and file version of each.
 */
export function guardRefusal(targets: readonly GuardTarget[]): { refusal: Cause } | { snapshots: Snapshot[] } {
  const snapshots: Snapshot[] = [];
  for (const t of targets) {
    const refuse = (detail: string) => ({ refusal: cause("guard", { subject: t.path, detail }) });
    if (!t.path.startsWith("/")) return refuse("a relative path");
    const path = posix.normalize(t.path);
    const real = resolvePath(t.path);
    const target = real === undefined ? undefined : changeTarget(t.delete, path, real);
    if (real === undefined || target === undefined) return refuse("the path does not resolve");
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
