import { lstatSync, statSync } from "node:fs";

/**
 * Returns the identity of a file's version: mtime, size and inode. The inode
 * detects a rename over the file (git renames `index.lock` over the index),
 * which can keep mtime and size.
 *
 * @param path The file.
 * @param options.follow Whether a symlink is followed (default: true).
 *
 * @returns `<mtime ns>:<size>:<inode>`, or `missing`.
 */
export function fileVersion(path: string, { follow = true }: { follow?: boolean } = {}): string {
  const stat = (follow ? statSync : lstatSync)(path, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.mtimeNs}:${stat.size}:${stat.ino}` : "missing";
}
