/**
 * Returns one line that says why an operation failed: the last non-empty
 * line of the error's `stderr` (as `execFile` errors have), else the first
 * line of its message.
 *
 * @param error The thrown value.
 */
export function errorLine(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr;
  const last = typeof stderr === "string" ? stderr.trim().split("\n").at(-1) : undefined;
  return last || String(error instanceof Error ? error.message : error).split("\n")[0];
}
