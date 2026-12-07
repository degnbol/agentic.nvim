// Saved browser sessions of sites: the cookies of a site from a browser
// profile, as a Playwright storage state file. One file per site and
// browser. A file that exists is the user's consent to use that session for
// that site.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { BrowserContextOptions } from "playwright-core";
import { writeAtomic } from "../../lib/write-atomic.ts";

const execFileAsync = promisify(execFile);

/** The browsers that sessions are imported from, in order of preference. */
export const BROWSERS = ["chrome", "zen"] as const;
export type Browser = (typeof BROWSERS)[number];

/** Cookies and localStorage of a browser context, as Playwright loads and saves them. */
export type StorageState = Exclude<BrowserContextOptions["storageState"], string | undefined>;

/** A session file, with the site and browser that its name gives. */
export interface Session {
  file: string;
  host: string;
  browser: Browser;
}

/** The time limit of cookies.py: its first run installs its dependencies, and the keychain prompt waits for the user. */
const IMPORT_MS = 180_000;

/** Returns the directory of the session files, `$XDG_STATE_HOME/pi/web/sessions`. */
export function sessionDir(): string {
  return join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "pi/web/sessions");
}

/** Returns the path of the session file of a host and browser. */
export function sessionFile(host: string, browser: Browser): string {
  return join(sessionDir(), `${host}.${browser}.json`);
}

/** Returns whether `domain` (a leading dot ignored) is `host` or a parent domain of it. */
function isHostOrParent(domain: string, host: string): boolean {
  const bare = domain.replace(/^\./, "");
  return host === bare || host.endsWith(`.${bare}`);
}

/**
 * Returns the session files for a URL: those of its hostname, else those of
 * the nearest parent domain that has any.
 *
 * @param url The URL.
 *
 * @returns The sessions in BROWSERS order. Empty when no domain has a file.
 */
export function sessionFiles(url: string): Session[] {
  const labels = new URL(url).hostname.split(".");
  for (let i = 0; i < labels.length; i++) {
    const host = labels.slice(i).join(".");
    const sessions = BROWSERS.map((browser) => ({ file: sessionFile(host, browser), host, browser })).filter(({ file }) => existsSync(file));
    if (sessions.length) return sessions;
  }
  return [];
}

/**
 * Returns the part of a storage state that belongs to a host: the cookies
 * whose domain is the host or a parent domain of it, and the localStorage of
 * origins with such a hostname.
 *
 * @param state The storage state.
 * @param host The hostname.
 */
export function forHost(state: StorageState, host: string): StorageState {
  return {
    cookies: state.cookies.filter((cookie) => isHostOrParent(cookie.domain, host)),
    origins: state.origins.filter((origin) => isHostOrParent(new URL(origin.origin).hostname, host)),
  };
}

/** Writes a session file atomically, readable by its owner only (mode 0600) because it holds credentials. */
export async function writeSession(file: string, state: StorageState): Promise<void> {
  await writeAtomic(file, JSON.stringify(state), 0o600);
}

/**
 * Copies a host's cookies from a browser profile into the session file of
 * that host and browser. For Chrome, macOS can show a keychain prompt, so
 * the import can wait for the user.
 *
 * @param host The hostname. Cookies of it and of its parent domains are copied.
 * @param browser The browser.
 * @param profile The profile directory name; undefined for the browser's default profile.
 * @param signal Aborts the import.
 *
 * @returns The session file and the number of cookies copied. With no cookies, no file is written.
 *
 * @throws {Error} When the cookies cannot be read, or after IMPORT_MS.
 */
export async function importSession(host: string, browser: Browser, profile?: string, signal?: AbortSignal): Promise<{ file: string; count: number }> {
  const script = join(import.meta.dirname, "cookies.py");
  const spec = profile ? `${browser}:${profile}` : browser;
  const { stdout } = await execFileAsync(script, [spec], { signal, timeout: IMPORT_MS, maxBuffer: 256 * 1024 * 1024 });
  const state = forHost(JSON.parse(stdout) as StorageState, host);
  const file = sessionFile(host, browser);
  if (state.cookies.length) await writeSession(file, state);
  return { file, count: state.cookies.length };
}
