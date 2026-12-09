import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Runs a program with data on its stdin.
 *
 * @param file The program.
 * @param args Its arguments.
 * @param stdin The data written to its stdin.
 * @param options `cwd`, its working directory (default: this process's);
 *                `signal`, stops it.
 *
 * @returns Its stdout, as UTF-8.
 *
 * @throws {Error} It exits non-zero (the error has its `stderr`), or `signal`
 *                 aborts.
 */
export async function runWithStdin(file: string, args: string[], stdin: Uint8Array, options: { cwd?: string; signal?: AbortSignal } = {}): Promise<string> {
  const run = execFileAsync(file, args, { ...options, maxBuffer: 1024 ** 3 });
  // The program can exit before it reads all of stdin (EPIPE); its exit status and stderr report why.
  run.child.stdin?.on("error", () => {});
  run.child.stdin?.end(stdin);
  return (await run).stdout;
}
