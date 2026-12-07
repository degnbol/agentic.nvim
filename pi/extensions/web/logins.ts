// The user's browser logins: the sites a fetch may use them for, and the
// cookies of a browser profile, read when needed.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { BrowserContextOptions } from "playwright-core";

const execFileAsync = promisify(execFile);

/** The browsers that cookies can be read from. */
export const BROWSERS = ["chrome", "zen"] as const;
export type Browser = (typeof BROWSERS)[number];

/** Cookies and localStorage of a browser context, as Playwright loads and saves them. */
export type StorageState = Exclude<BrowserContextOptions["storageState"], string | undefined>;

/** A source of login cookies. */
export interface CookieSource {
  /** The name of the source, such as the browser. */
  name: string;
  /** Returns the cookies of the source. */
  read: (signal?: AbortSignal) => Promise<StorageState>;
}

/** The sites that a fetch may log in to, and the sources of their cookies, in order. */
export interface Login {
  /** Hostnames. A site covers its subdomains too. */
  sites: string[];
  sources: CookieSource[];
}

/** The time limit of cookies.py: its first run installs its dependencies, and the keychain prompt waits for the user. */
const COOKIES_MS = 180_000;

/** Returns whether `domain` (a leading dot ignored) is `host` or a parent domain of it. */
function isHostOrParent(domain: string, host: string): boolean {
  const bare = domain.replace(/^\./, "");
  return host === bare || host.endsWith(`.${bare}`);
}

/**
 * Returns the site of a list that covers a URL.
 *
 * @param url The URL.
 * @param sites Hostnames; a site covers its subdomains too.
 *
 * @returns The first site that is the URL's hostname or a parent domain of it; undefined when none is.
 */
export function loginSite(url: string, sites: string[]): string | undefined {
  const host = new URL(url).hostname;
  return sites.find((site) => isHostOrParent(site, host));
}

/**
 * Returns the login of pi's `web` settings: the sites of `loginSites`, and a
 * cookie source for each browser of `loginBrowsers` (default `["zen"]`).
 *
 * @param web The `web` object of pi's settings. Undefined when absent.
 *
 * @returns The login, undefined when no site is listed.
 *
 * @throws {Error} A setting has the wrong shape.
 */
export function loginFromSettings(web: { loginSites?: unknown; loginBrowsers?: unknown } | undefined): Login | undefined {
  const sites = web?.loginSites ?? [];
  const browsers = web?.loginBrowsers ?? ["zen"];
  if (!Array.isArray(sites) || !sites.every((site) => typeof site === "string")) throw new Error("Settings: web.loginSites must be a list of hostnames.");
  if (!Array.isArray(browsers) || !browsers.every((browser) => BROWSERS.includes(browser)))
    throw new Error(`Settings: web.loginBrowsers must be a list of ${BROWSERS.join(", ")}.`);
  if (!sites.length) return undefined;
  return { sites, sources: (browsers as Browser[]).map((browser) => ({ name: browser, read: (signal?: AbortSignal) => browserCookies(browser, signal) })) };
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

/**
 * Reads the cookies of a browser's default profile. For Chrome, macOS shows
 * a keychain prompt unless the user allowed the access always, so the read
 * can wait for the user.
 *
 * @param browser The browser.
 * @param signal Aborts the read.
 *
 * @returns All cookies of the profile.
 *
 * @throws {Error} When the cookies cannot be read, or after COOKIES_MS.
 */
export async function browserCookies(browser: Browser, signal?: AbortSignal): Promise<StorageState> {
  const script = join(import.meta.dirname, "cookies.py");
  const { stdout } = await execFileAsync(script, [browser], { signal, timeout: COOKIES_MS, maxBuffer: 256 * 1024 * 1024 });
  return JSON.parse(stdout) as StorageState;
}
