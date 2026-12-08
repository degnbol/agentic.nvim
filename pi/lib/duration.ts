/**
 * Returns a run time in its largest units: "250 ms", "2.8 s", "3m12s" or
 * "1h05m". Each unit is rounded down, so 59999 ms is "59.9 s", never
 * "60.0 s".
 *
 * @param ms The run time in milliseconds, non-negative.
 */
export function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.floor(ms)} ms`;
  if (ms < 60000) return `${(Math.floor(ms / 100) / 10).toFixed(1)} s`;
  const seconds = Math.floor(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m${pad(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h${pad(Math.floor((seconds % 3600) / 60))}m`;
}

