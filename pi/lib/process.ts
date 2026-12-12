/**
 * Whether process `pid` exists. A process of another user counts.
 *
 * @param pid A process id above 0: 0 and below signal a process group.
 * @returns False when the process is gone.
 */
export function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
