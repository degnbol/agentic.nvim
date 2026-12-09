// The access ladder: a plain fetch, then Chrome's TLS fingerprint (curl_cffi),
// then headless Chromium (Playwright), then headless Chromium with the
// cookies of the user's browsers, for sites the user listed (logins.ts). The
// first response that is not blocked is the result.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseHTML } from "linkedom";
import { type BrowserContext, type Response as BrowserResponse, chromium } from "playwright-core";
import { errorLine } from "../../lib/error-line.ts";
import { withTimeout } from "../../lib/signals.ts";
import { decodeText } from "../documents/files.ts";
import { responseFileName } from "./filenames.ts";
import { forHost, type Login, loginSite, type StorageState } from "./logins.ts";

const execFileAsync = promisify(execFile);

/** A fetched response. */
export interface Fetched {
  /** The final URL, after redirects. */
  url: string;
  status: number;
  /** The headers of the final response. */
  headers: Headers;
  body: Uint8Array;
}

/** What was requested: the URL, and the title the page should show when it is known. */
export interface Requested {
  url: string;
  /** The title that the page should show, as plain text. Undefined when unknown. */
  title?: string;
}

/** A response and the ladder step that got it. */
export type Page = Omit<Fetched, "headers"> & {
  step: string;
  /** The Content-Type header. Empty when absent. */
  contentType: string;
  /** The file name of the Content-Disposition header, else of the URL (see `responseFileName`). */
  fileName?: string;
};

/** Every ladder step was blocked or failed. */
export class BlockedError extends Error {}

/** The timeout of one request, in milliseconds. */
export const REQUEST_MS = 30_000;
const BLOCK_STATUS = new Set([401, 403, 407, 429, 503]);
/**
 * Markers of block and challenge pages of bot-protection vendors, with the
 * vendor. Tier 1 of crawl4ai (Apache-2.0):
 * https://github.com/unclecode/crawl4ai/blob/main/crawl4ai/antibot_detector.py
 */
const VENDOR_MARKERS: [RegExp, string][] = [
  [/Reference\s*#\s*\d+\.[0-9a-f]+\.\d+\.[0-9a-f]+/i, "Akamai block (Reference #)"],
  [/Pardon\s+Our\s+Interruption/i, "Akamai challenge (Pardon Our Interruption)"],
  [/challenge-form[\s\S]*?__cf_chl_f_tk=/i, "Cloudflare challenge form"],
  [/<span\s+class="cf-error-code">\d{4}<\/span>/i, "Cloudflare firewall block"],
  [/\/cdn-cgi\/challenge-platform\/\S+orchestrate/i, "Cloudflare JS challenge"],
  [/window\._pxAppId\s*=/i, "PerimeterX block"],
  [/captcha\.px-cdn\.net/i, "PerimeterX captcha"],
  [/captcha-delivery\.com/i, "DataDome captcha"],
  [/_Incapsula_Resource/i, "Imperva/Incapsula block"],
  [/Incapsula\s+incident\s+ID/i, "Imperva/Incapsula incident"],
  [/Sucuri\s+WebSite\s+Firewall/i, "Sucuri firewall block"],
  [/KPSDK\.scriptStart\s*=\s*KPSDK\.now\(\)/i, "Kasada challenge"],
  [/<script\b[^>]*>(?:(?!<\/script>)[\s\S])*__identity_pow_cookie_check_/i, "proof-of-work challenge"],
  [/blocked\s+by\s+network\s+security/i, "Network security block"],
];
/** Phrases and widgets of challenge pages that real pages can hold too; only tested on pages with less body text than SHORT_TEXT. */
const CHALLENGE_PHRASES =
  /cf-chl|challenge-platform|cf-turnstile|captcha|verify (that )?you are (a )?human|are you a robot|checking your browser|access to this page has been blocked|blocked by security|request unsuccessful|<title>\s*(just a moment|attention required|access denied|preparing to download)|perimeterx|datadome/i;
const SHORT_TEXT = 3000;
/** The fraction of the distinct words of the expected title that the body text must hold. */
const TITLE_WORDS = 0.8;
/** Returns the User-Agent string of desktop Chrome on macOS, with the major version of `version` (such as "159.0.8154.6"). */
const chromeUserAgent = (version: string) =>
  `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version.split(".")[0]}.0.0.0 Safari/537.36`;
/** The User-Agent of requests without a browser engine. */
const BROWSER_UA = chromeUserAgent("142");
const CHALLENGE_WAIT_MS = 15_000;
/** The first run of impersonate.py installs its dependencies, which can take longer than a request. */
const IMPERSONATE_MS = 90_000;

const HIDDEN = new Set(["head", "title", "script", "style", "noscript", "template"]);
/** Elements whose text runs on with the text around them, as in CO<sub>2</sub>. */
const INLINE = new Set(["a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "font", "i", "kbd", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var"]);

/**
 * Returns the body text of an HTML page. Text in head, title, script,
 * style, noscript and template elements is left out; a page without a
 * `<body>` tag gives its other text too. The text of an inline element (see
 * INLINE) joins the text around it; other elements are separated by a
 * space. Each run of whitespace collapses to one space.
 *
 * @returns The text, trimmed.
 */
function bodyText(html: string): string {
  const texts: string[] = [];
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === child.TEXT_NODE) {
        texts.push(child.textContent ?? "");
        continue;
      }
      const name = (child as Element).localName;
      if (HIDDEN.has(name)) continue;
      const separator = INLINE.has(name) ? "" : " ";
      texts.push(separator);
      walk(child);
      texts.push(separator);
    }
  };
  // linkedom leaves `document.body` empty when the `<body>` tag is absent.
  walk(parseHTML(html).document);
  return texts.join("").replace(/\s+/g, " ").trim();
}

/** Returns the words of a text: runs of letters and digits, lower case, NFKC-normalised. */
const words = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether a response was redirected to a challenge page: its final URL differs from the requested URL and has a path segment `challenge` or `captcha`, in any case, with an optional extension. */
function isChallengeRedirect(finalUrl: string, requestedUrl: string): boolean {
  const final = new URL(finalUrl);
  return final.href !== new URL(requestedUrl).href && final.pathname.split("/").some((segment) => /^(challenge|captcha)(\.[a-z]+)?$/i.test(segment));
}

/**
 * Returns why a response is probably from a bot-protection or rate-limit
 * layer, is a page that needs JavaScript, or is not the page with the
 * expected title.
 * The tests, in order: a vendor challenge header (Cloudflare `cf-mitigated`,
 * AWS WAF `x-amzn-waf-action`); a block status; a redirect to a challenge
 * path; an empty body. Then for HTML only: a vendor marker; the expected
 * title is absent from the body text; a challenge phrase on a page with
 * less body text than SHORT_TEXT; a page with less than 200 characters of
 * body text that needs JavaScript. The test is
 * approximate.
 *
 * @param response The final response.
 * @param request The requested URL, and the expected title. When the title
 *                has words, an HTML page is blocked unless its body text holds at
 *                least the fraction TITLE_WORDS of the distinct words of the title.
 *
 * @returns The reason, or undefined when the response is the page or a real
 *          error such as 404.
 */
export function blockReason(response: Fetched, request: Requested): string | undefined {
  const { status, headers } = response;
  if (headers.get("cf-mitigated")?.toLowerCase() === "challenge") return "Cloudflare challenge (cf-mitigated header)";
  const waf = headers.get("x-amzn-waf-action")?.toLowerCase();
  if (waf === "challenge" || waf === "captcha") return `AWS WAF ${waf} (x-amzn-waf-action header)`;
  if (BLOCK_STATUS.has(status)) return `HTTP ${status}`;
  if (isChallengeRedirect(response.url, request.url)) return "challenge redirect";
  if (status >= 400) return undefined;
  const contentType = headers.get("content-type") ?? "";
  if (!/html/i.test(contentType)) return response.body.length ? undefined : "empty body";
  const html = decodeText({ contentType, body: response.body });
  if (!html.trim()) return "empty body";
  const text = bodyText(html);
  const vendor = VENDOR_MARKERS.find(([marker]) => marker.test(html));
  if (vendor) return `bot challenge (${vendor[1]})`;
  const titleWords = new Set(words(request.title ?? ""));
  if (titleWords.size) {
    const textWords = new Set(words(text));
    if ([...titleWords].filter((word) => textWords.has(word)).length < TITLE_WORDS * titleWords.size) return "expected title absent";
  }
  if (text.length < SHORT_TEXT && CHALLENGE_PHRASES.test(html)) return "bot challenge";
  if (text.length < 200 && /<noscript\b|<div id="?(root|app|__next|__nuxt)"?\s*>\s*<\/div>/i.test(html)) return "page needs JavaScript";
  return undefined;
}

/**
 * Returns headers from name-value pairs. A pair that `Headers` rejects,
 * such as an HTTP/2 pseudo-header, is left out.
 *
 * @param pairs The header names and values, in order; a header that occurs
 *              more than once has one pair for each occurrence.
 */
function toHeaders(pairs: Iterable<{ name: string; value: string }>): Headers {
  const headers = new Headers();
  for (const { name, value } of pairs) {
    try {
      headers.append(name, value);
    } catch {
      // An invalid name or value.
    }
  }
  return headers;
}

/** GETs a URL with a browser User-Agent and Accept headers. */
async function plainFetch({ url }: Requested, signal?: AbortSignal): Promise<Fetched> {
  const response = await fetch(url, {
    signal: withTimeout(signal, REQUEST_MS),
    headers: { "user-agent": BROWSER_UA, accept: "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8", "accept-language": "en" },
  });
  return { url: response.url, status: response.status, headers: response.headers, body: new Uint8Array(await response.arrayBuffer()) };
}

/** GETs a URL with Chrome's TLS fingerprint (impersonate.py). */
async function impersonate({ url }: Requested, signal?: AbortSignal): Promise<Fetched> {
  const script = join(import.meta.dirname, "impersonate.py");
  const { stdout } = await execFileAsync(script, [url], { signal: withTimeout(signal, IMPERSONATE_MS), maxBuffer: 512 * 1024 * 1024 });
  const json = JSON.parse(stdout) as { status: number; url: string; headers: [string, string][]; body: string };
  return { url: json.url, status: json.status, headers: toHeaders(json.headers.map(([name, value]) => ({ name, value }))), body: Buffer.from(json.body, "base64") };
}

/**
 * Returns a page as a new headless Chromium instance loads it.
 * The User-Agent is that of Chrome with the engine's version, not
 * HeadlessChrome.
 *
 * @param request The URL and the expected title.
 * @param signal Aborts the load.
 * @param storageState The cookies and localStorage that the browser
 *                     context starts with. Undefined for none.
 *
 * @returns The page, as `load` returns it.
 */
async function browser(request: Requested, signal?: AbortSignal, storageState?: StorageState): Promise<Fetched> {
  signal?.throwIfAborted();
  const instance = await chromium.launch({ headless: true });
  const close = () => void instance.close().catch(() => {});
  signal?.addEventListener("abort", close, { once: true });
  try {
    const context = await instance.newContext({ locale: "en-US", userAgent: chromeUserAgent(instance.version()), storageState });
    return await load(context, request);
  } finally {
    signal?.removeEventListener("abort", close);
    await instance.close().catch(() => {});
  }
}

/**
 * Loads a URL in a new page of a browser context. While `blockReason` finds
 * the HTML page blocked by its body or its URL, the page gets up to
 * CHALLENGE_WAIT_MS to clear the block. The status and headers are not
 * tested in this wait: they change only with a new main-frame navigation.
 * A URL that Chromium downloads instead of showing (such as a PDF) is
 * fetched again with the cookies of the context.
 *
 * @param context The browser context.
 * @param request The URL and the expected title.
 *
 * @returns The final URL, the status and headers of the last main-frame
 *          navigation response, and the body. For an HTML page, the body is the
 *          DOM serialised as UTF-8.
 */
async function load(context: BrowserContext, request: Requested): Promise<Fetched> {
  const { url } = request;
  const page = await context.newPage();
  let main: BrowserResponse | undefined;
  page.on("response", (response) => {
    if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) main = response;
  });
  let response: BrowserResponse | null;
  try {
    response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: REQUEST_MS });
  } catch (error) {
    if (!/download/i.test((error as Error).message)) throw error;
    const download = await context.request.get(url, { timeout: REQUEST_MS });
    return { url: download.url(), status: download.status(), headers: toHeaders(download.headersArray()), body: await download.body() };
  }
  const mainHeaders = async () => toHeaders(main ? await main.headersArray() : []);
  if (response && main && !/html/i.test((await main.headerValue("content-type")) ?? "html"))
    return { url: page.url(), status: response.status(), headers: await mainHeaders(), body: await response.body() };
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  const deadline = Date.now() + CHALLENGE_WAIT_MS;
  // TextEncoder encodes the page.content() string as UTF-8.
  const html = "text/html; charset=utf-8";
  const snapshot = async (): Promise<Fetched> => {
    const headers = await mainHeaders();
    headers.set("content-type", html);
    return { url: page.url(), status: main?.status() ?? 200, headers, body: new TextEncoder().encode(await page.content()) };
  };
  const bodyReason = (fetched: Fetched) => blockReason({ ...fetched, status: 200, headers: new Headers({ "content-type": html }) }, request);
  let fetched = await snapshot();
  while (Date.now() < deadline && bodyReason(fetched) !== undefined) {
    await page.waitForTimeout(1000);
    fetched = await snapshot();
  }
  return fetched;
}

const STEPS: [string, (request: Requested, signal?: AbortSignal) => Promise<Fetched>][] = [
  ["plain fetch", plainFetch],
  ["browser TLS impersonation (curl_cffi)", impersonate],
  ["headless browser (Playwright)", browser],
];

/**
 * Fetches a URL through the access ladder: a plain fetch, browser TLS
 * impersonation, then a headless browser, until a response is not blocked
 * (see `blockReason`). When every step is blocked or failed, and a login
 * site covers the URL or the final URL of the last blocked response, a
 * headless browser tries again with the cookies of that hostname from each
 * cookie source, one attempt per source.
 *
 * @param url The URL.
 * @param options The expected title and the abort signal.
 * @param options.title The expected title of the page, as plain text.
 * @param options.signal Aborts the fetch.
 * @param options.login The login sites and cookie sources. Undefined for no
 *                      logged-in attempts.
 * @param options.steps The number of anonymous steps tried, from the first.
 *                      Fewer than all skips the logged-in attempts.
 *                      Undefined for all.
 *
 * @returns The response and the step that got it, with its Content-Type and
 *          file name. The status can be an error such as 404.
 *
 * @throws {BlockedError} Every step tried was blocked or failed. The message lists why.
 * @throws The abort reason of `signal`, when it aborts.
 */
export async function climb(url: string, options: { title?: string; signal?: AbortSignal; login?: Login; steps?: number }): Promise<Page> {
  const { title, signal, login } = options;
  const steps = STEPS.slice(0, options.steps);
  const request = { url, title };
  const failures: string[] = [];
  let blockedUrl: string | undefined;
  /** Runs one step and returns its page when not blocked. Otherwise adds why to the failures; `hint` follows a block reason. */
  const attempt = async (step: string, get: () => Promise<Fetched>, hint = ""): Promise<Page | undefined> => {
    signal?.throwIfAborted();
    try {
      const fetched = await get();
      const reason = blockReason(fetched, request);
      if (reason === undefined) {
        const { headers, ...page } = fetched;
        return { ...page, step, contentType: headers.get("content-type") ?? "", fileName: responseFileName(page.url, headers.get("content-disposition")) };
      }
      blockedUrl = fetched.url;
      failures.push(`${step}: ${reason}${hint}`);
    } catch (error) {
      signal?.throwIfAborted();
      failures.push(`${step}: ${errorLine(error)}`);
    }
  };
  for (const [step, get] of steps) {
    const page = await attempt(step, () => get(request, signal));
    if (page) return page;
  }
  if (steps.length < STEPS.length) throw new BlockedError(`The ladder steps up to ${steps.at(-1)?.[0]} were blocked for ${url} (${failures.join("; ")}).`);
  const hosts = new Set<string>();
  for (const u of [url, blockedUrl]) if (u && login && loginSite(u, login.sites)) hosts.add(new URL(u).hostname);
  for (const host of hosts) {
    for (const source of login?.sources ?? []) {
      const step = `logged-in browser (${host}, ${source.name})`;
      const hint = `; log in to ${host} in ${source.name}`;
      const page = await attempt(
        step,
        async () => {
          const state = forHost(await source.read(signal), host);
          if (!state.cookies.length) throw new Error(`no cookies${hint}`);
          return browser(request, signal, state);
        },
        hint,
      );
      if (page) return page;
    }
  }
  throw new BlockedError(`Every step was blocked for ${url} (${failures.join("; ")}). Ask the user to open the page and save it.`);
}
