// The last-seen usage limits of each source, shared by all pi processes
// through one file per source, so that a write of one source cannot lose a
// concurrent write of another.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { UnifiedRateLimit } from "./anthropic-ratelimit.ts";
import type { LitellmLimits } from "./litellm-limits.ts";
import { xdgStateHome } from "./paths.ts";
import { writeAtomic } from "./write-atomic.ts";

/** The values of each source. */
export type LimitSources = { anthropic: UnifiedRateLimit; litellm: LitellmLimits };
export type LimitSource = keyof LimitSources;

/** The values of a source as last seen. */
export type SeenLimits<T> = {
  values: T;
  /** When the values were written, in ms since the Unix epoch. */
  seenAtMs: number;
  /** The id of the session whose response gave the values. */
  sessionId: string;
};

/** Returns the state file of a source, `$XDG_STATE_HOME/pi/usage-limits/<source>.json`. */
function limitsFile(source: LimitSource): string {
  return join(xdgStateHome(), "pi/usage-limits", `${source}.json`);
}

/**
 * Reads the last-seen values of a source.
 *
 * @param source The source.
 *
 * @returns The values with their time and session, or undefined when the file
 *          is missing, is not JSON, or does not hold them.
 *
 * @throws {Error} Other errors of reading the file, such as EACCES.
 */
export function readLimits<S extends LimitSource>(source: S): SeenLimits<LimitSources[S]> | undefined {
  let seen: Partial<SeenLimits<LimitSources[S]>> | undefined;
  try {
    seen = JSON.parse(readFileSync(limitsFile(source), "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const valid = typeof seen?.values === "object" && seen.values !== null && typeof seen.seenAtMs === "number" && typeof seen.sessionId === "string";
  return valid ? (seen as SeenLimits<LimitSources[S]>) : undefined;
}

/**
 * Replaces the values of a source, with the current time.
 *
 * @param source The source.
 * @param values The values.
 * @param sessionId The id of the session whose response gave the values.
 */
export async function writeLimits<S extends LimitSource>(source: S, values: LimitSources[S], sessionId: string): Promise<void> {
  const seen: SeenLimits<LimitSources[S]> = { values, seenAtMs: Date.now(), sessionId };
  await writeAtomic(limitsFile(source), JSON.stringify(seen));
}
