import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Writes a file atomically: a reader sees the old or the new content, never
 * a part. Creates the missing parent directories.
 *
 * @param file The path of the file.
 * @param text The new content.
 * @param mode The permission bits of the file, less the umask. Default 0o666.
 */
export async function writeAtomic(file: string, text: string, mode?: number): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  // A rename is atomic only in one file system, so the temporary file is in the same directory.
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(temp, text, { mode });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
