import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Removes a file: moves it to the trash with the `trash` command when one is
 * on PATH (macOS 15+, trash-cli), else deletes it.
 *
 * @param path The file, absolute or relative to the cwd.
 *
 * @returns How the file was removed.
 *
 * @throws {Error} When `trash` exits non-zero, with its exit status as `code`.
 *                 The file stays then. When `rm` fails.
 */
export async function removeFile(path: string): Promise<"trash" | "rm"> {
  try {
    // An absolute path cannot be read as an option.
    await execFileAsync("trash", [resolve(path)]);
    return "trash";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await rm(path);
  return "rm";
}
