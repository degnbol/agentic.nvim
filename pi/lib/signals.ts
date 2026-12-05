/**
 * Returns an abort signal that fires when `signal` aborts or after `ms`.
 *
 * Args:
 *     signal: The signal to follow, or undefined for the timeout only.
 *     ms: The timeout in milliseconds.
 */
export function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
