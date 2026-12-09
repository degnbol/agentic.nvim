import { constants } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Writes a file atomically: a reader sees the old or the new content, never
 * a part. Creates the missing parent directories. A symlink or hard link at
 * `file` is replaced, not written through.
 *
 * @param file The path of the file.
 * @param data The new content.
 * @param mode The permission bits of the new file, before the umask.
 */
export async function writeAtomic(file: string, data: string | Uint8Array, mode = 0o666): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  // A rename is atomic only in one file system, so the temporary file is in the same directory.
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
    try {
      await handle.writeFile(data);
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
