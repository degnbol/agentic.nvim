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

/** Milliseconds per unit of a Go duration. */
const GO_UNIT_MS: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1, us: 1e-3, "µs": 1e-3, "μs": 1e-3, ns: 1e-6 };

/**
 * Parses a duration in Go's `time.Duration` text form, such as `6m0s`,
 * `1h2m3.5s` or `500ms`: one or more decimal numbers, each with a unit (h, m,
 * s, ms, us, µs or μs, ns). See https://pkg.go.dev/time#ParseDuration.
 *
 * @param text The duration text.
 *
 * @returns The duration in ms, or undefined when `text` is not in that form.
 */
export function parseGoDuration(text: string): number | undefined {
  if (!/^(?:\d+(?:\.\d+)?(?:h|ms|us|µs|μs|ns|m|s))+$/.test(text)) return undefined;
  let ms = 0;
  for (const [, number, unit] of text.matchAll(/(\d+(?:\.\d+)?)(h|ms|us|µs|μs|ns|m|s)/g)) ms += Number(number) * GO_UNIT_MS[unit!]!;
  return ms;
}
