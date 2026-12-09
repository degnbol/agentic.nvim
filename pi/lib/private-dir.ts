import { chmod, lstat, mkdir } from "node:fs/promises";

/**
 * Creates a directory that only the user can access (mode 0700), or makes an
 * existing one so.
 *
 * @param dir The directory.
 *
 * @throws {Error} `dir` is a symlink or no directory, or another user owns it.
 */
export async function makePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory()) throw new Error(`${dir} is not a directory (a symlink is not followed)`);
  if (stat.uid !== process.getuid?.()) throw new Error(`${dir} is owned by another user`);
  if (stat.mode & 0o077) await chmod(dir, 0o700);
}
