import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/**
 * Removes the regular files and the subdirectories (with their contents)
 * directly in a directory whose mtime is older than an age. A symlink and
 * its target are kept. A missing directory and a directory that is a
 * symlink are left unchanged. An entry that cannot be read or removed is
 * skipped.
 *
 * @param dir The directory.
 * @param maxAgeMs The age in milliseconds. An entry whose mtime is earlier than now minus this is removed.
 *
 * @throws {Error} `dir` cannot be listed.
 */
export async function removeOldEntries(dir: string, maxAgeMs: number): Promise<void> {
  const stats = await lstat(dir).catch(() => undefined);
  if (!stats?.isDirectory()) return;
  const cutoff = Date.now() - maxAgeMs;
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    try {
      const entry = await lstat(path);
      if ((entry.isFile() || entry.isDirectory()) && entry.mtimeMs < cutoff) await rm(path, { recursive: true });
    } catch {}
  }
}
