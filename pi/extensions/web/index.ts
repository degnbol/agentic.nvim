// The `web_search` and `web_fetch` tools. Settings: `web.contactEmail`, the
// contact address sent to NCBI, Unpaywall and OpenAlex; `web.zoteroDir`, the
// data directory of the Zotero library, the paper library that web_fetch
// reads papers from first (default ~/Documents/zotero); `web.convertTimeout`,
// the time limit in seconds of each of web_fetch's PDF and tables.py
// conversions to markdown (default 60);
// `web.loginSites`, the hostnames (subdomains included) that web_fetch may
// fetch with the user's browser cookies when every anonymous step is blocked
// (default none); `web.loginBrowsers`, the browsers to read those cookies
// from, in order: `zen`, `chrome` (default ["zen"]; Chrome's cookies need
// the macOS keychain, which can show a prompt). web_fetch sends the token of
// `gh auth token` to GitHub's API, when gh gives one. Both tools declare
// their effects to the permission check: web_search, and web_fetch of a paper
// identifier, a Wikipedia article or a plain public URL, are a net get (of the
// URL's host when the call names it); web_fetch of a local file a read. Other
// extensions add paper libraries to each web_fetch call, after Zotero, with
// `registerLibrary` (see `libraries.ts`).
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import Type from "typebox";
import { expandHome } from "../../lib/paths.ts";
import { installedPackageDir } from "../../lib/packages.ts";
import { removeOldEntries } from "../../lib/prune.ts";
import { hostName, isPublicName } from "../../lib/uri.ts";
import { type DeclaredEffect, registerTarget } from "../../lib/target.ts";
import { resultText, webFetch } from "./fetch.ts";
import { type ConfiguredLibrary, LIBRARY_CHANNEL, type LibraryQuery } from "./libraries.ts";
import { classify } from "./papers.ts";
import { loadQuery, type Query, webSearch } from "./search.ts";
import { type Login, loginFromSettings } from "./logins.ts";
import { zotero } from "./zotero.ts";

/** Returns web_fetch's output directory under the current HOME: outside the default grants, and hidden from a grant of `~`. */
const outputDir = (): string => expandHome("~/.cache/pi-web");

/** The age in milliseconds after which a web_fetch output file is removed. */
const MAX_OUTPUT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Returns the effects of a web_fetch call: a GET of the host of a plain
 * public URL (http or https, with no user name, password or query string,
 * and a public host name, `isPublicName`); a GET with no host for a DOI,
 * PMID, PMCID or Wikipedia article, whose hosts the fetch chooses; a read of
 * a local file.
 *
 * @param input The call's input.
 *
 * @returns Undefined for another URL, or a `url` that is no string.
 *
 * @throws {Error} `url` is no URL, identifier or file.
 */
function fetchEffects(input: Readonly<Record<string, unknown>>): DeclaredEffect[] | undefined {
  if (typeof input.url !== "string") return undefined;
  const target = classify(input.url);
  if (["doi", "pmid", "pmcid", "wikipedia"].includes(target.kind)) return [{ kind: "net", mode: "get" }];
  if (target.kind === "file") return [{ kind: "read", path: target.path }];
  if (target.kind !== "url") return undefined;
  const url = new URL(target.url);
  const plain = ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search;
  const host = hostName(url);
  return plain && isPublicName(host) ? [{ kind: "net", mode: "get", host }] : undefined;
}

const SearchParams = Type.Object({
  query: Type.String({ description: "The search query." }),
  allowed_domains: Type.Optional(Type.Array(Type.String(), { description: "Only results from these domains." })),
  blocked_domains: Type.Optional(Type.Array(Type.String(), { description: "No results from these domains." })),
});

const FetchParams = Type.Object({
  url: Type.String({ description: "A URL; a paper's DOI, PMID or PMCID; or a local file: an absolute or ~/ path, or a file:// URL." }),
});

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: undefined });

/** Returns the `web.contactEmail` setting, undefined when unset. */
function contactEmail(pi: ExtensionAPI): string | undefined {
  const email = (pi.getSettings() as { web?: { contactEmail?: unknown } }).web?.contactEmail;
  if (email !== undefined && (typeof email !== "string" || !email.includes("@"))) throw new Error("Settings: web.contactEmail must be an email address.");
  return email;
}

/** Returns the `web.convertTimeout` setting (seconds, default 60) in milliseconds. Throws when it is not a positive number. */
function convertTimeoutMs(pi: ExtensionAPI): number {
  const seconds = (pi.getSettings() as { web?: { convertTimeout?: unknown } }).web?.convertTimeout ?? 60;
  if (typeof seconds !== "number" || !(seconds > 0)) throw new Error("Settings: web.convertTimeout must be a positive number of seconds.");
  return seconds * 1000;
}

/**
 * Returns the `web.zoteroDir` setting, else ~/Documents/zotero, with `~/`
 * expanded; undefined when it holds no zotero.sqlite. Throws when the
 * setting is not a string.
 */
function zoteroDir(pi: ExtensionAPI): string | undefined {
  const setting = (pi.getSettings() as { web?: { zoteroDir?: unknown } }).web?.zoteroDir ?? "~/Documents/zotero";
  if (typeof setting !== "string") throw new Error("Settings: web.zoteroDir must be a path.");
  const dir = expandHome(setting);
  return existsSync(join(dir, "zotero.sqlite")) ? dir : undefined;
}

/**
 * Returns the paper libraries of a web_fetch call: Zotero first, when its
 * data directory holds zotero.sqlite, then the libraries that listeners of
 * `LIBRARY_CHANNEL` add.
 *
 * @throws {Error} The `web.zoteroDir` setting is not a string.
 */
function libraries(pi: ExtensionAPI): ConfiguredLibrary[] {
  const dir = zoteroDir(pi);
  const query: LibraryQuery = { libraries: [] };
  pi.events.emit(LIBRARY_CHANNEL, query);
  return [...(dir ? [{ library: zotero(dir), position: "first" as const }] : []), ...query.libraries];
}

/** Returns the login of the `web.loginSites` and `web.loginBrowsers` settings (see `loginFromSettings`). */
const login = (pi: ExtensionAPI): Login | undefined => loginFromSettings((pi.getSettings() as { web?: { loginSites?: unknown; loginBrowsers?: unknown } }).web);

/** Returns the token of `gh auth token` (the gh login, or GH_TOKEN). Undefined when gh is missing, logged out or slower than 5 s. */
async function githubToken(): Promise<string | undefined> {
  try {
    const { stdout } = await promisify(execFile)("gh", ["auth", "token"], { timeout: 5000 });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export default async function (pi: ExtensionAPI) {
  registerTarget(pi, import.meta.url, "web_fetch", fetchEffects);
  registerTarget(pi, import.meta.url, "web_search", () => [{ kind: "net", mode: "get" }]);
  const token = githubToken();
  pi.on("session_start", (event) => {
    if (event.reason === "startup") void removeOldEntries(outputDir(), MAX_OUTPUT_AGE_MS).catch(() => {});
  });
  let query: Query | undefined;
  let problem = "it needs pi-claude-bridge among pi's packages (pi install npm:pi-claude-bridge)";
  try {
    const bridge = installedPackageDir("pi-claude-bridge", process.cwd(), getAgentDir());
    if (bridge !== undefined) query = await loadQuery(bridge);
  } catch (error) {
    problem = `the Agent SDK of pi-claude-bridge does not load: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (query === undefined) {
    let notified = false;
    pi.on("session_start", (_event, ctx) => {
      if (notified) return;
      notified = true;
      ctx.ui.notify(`web: web_search is off; ${problem}.`, "warning");
    });
  } else {
    pi.registerTool({
      name: "web_search",
      label: "Web search",
      description: "Search the web (Claude Code's WebSearch). Returns the result links (title and URL) and a short summary of the results.",
      promptSnippet: "Search the web: result links and a short summary",
      parameters: SearchParams,
      async execute(_toolCallId, params, signal, _onUpdate, ctx) {
        return text(await webSearch(query, params, ctx.cwd, signal));
      },
    });
  }

  pi.registerTool({
    name: "web_fetch",
    label: "Web fetch",
    description:
      "Fetch a web page, paper or file into ~/.cache/pi-web/: the original file, and a markdown version when a converter exists. " +
      "Files there are deleted 7 days after their last write. " +
      "Returns both paths and sizes, the file type, the title, an outline with line numbers for long files, and the start. " +
      "Converts HTML, PDF, spreadsheets (one table per sheet), docx and zip entry lists; text is its own markdown; other binary files are saved only. " +
      "A local file (absolute or ~/ path, file:// URL) is converted in place, not copied. " +
      "Blocked pages are retried with browser TLS impersonation, then a headless browser, then (only for sites the user opted in) a headless browser with the user's browser cookies. " +
      "A paper in the user's Zotero library (by DOI, PMID, PMCID or URL) is read from its file there, with the user's annotations at the end. " +
      "Other paper libraries can be read first too, or when no open-access copy holds the full text; each library that has the paper adds its own section at the end. " +
      "For another paper (DOI, PMID, PMCID or a paywalled publisher URL) it reads a legal open-access copy: PMC first (XML with PMID and DOI), else one found by Unpaywall or OpenAlex. " +
      "The result states which copy was read (published version, accepted manuscript or preprint). " +
      "For a paper, the result lists its connections: its supplementary files (library attachments, PMC, figshare, links on the web page), and the code, data, models and database entries that its text mentions or DataCite and Crossref relate to it, with the section or PDF page of the first mention; fetch each one with web_fetch. " +
      "Each connection lists its evidence of being the paper's own, without a verdict: a mention under an availability heading, a registry relation, or a citation of the paper in its CITATION.cff or Hugging Face tags. " +
      "For a paper, the result can also name the same copy in its other format (PDF, or HTML or PMC XML) when that format holds the full text. The PDF replaces a page that holds only the abstract. " +
      "HTML and PMC XML markdown keep links and reading order, and give equations as LaTeX in inline code when the page or XML stores TeX or MathML. " +
      "A GitHub, GitLab or Codeberg repository or directory URL gives its metadata, licence, file tree, README and CITATION.cff, read through the host's API. A file URL in it gives the raw file. " +
      "PDF markdown has a line `<!-- page N -->` before each page, tables, headings, and links to an image file of each figure and display equation, in a directory the result names; read an image file to see an equation. " +
      "Inline math in PDF text, and the text read from an image, can have wrong symbols. Wikipedia URLs work.",
    promptSnippet: "Fetch a web page, paper or file into ~/.cache/pi-web: original file and markdown, deleted after 7 days; read parts of it with read",
    promptGuidelines: ["Use web_fetch, then read on its file, to quote a page or paper verbatim with line locations."],
    parameters: FetchParams,
    async execute(_toolCallId, params, signal) {
      const options = { email: contactEmail(pi), dir: outputDir(), libraries: libraries(pi), convertMs: convertTimeoutMs(pi), login: login(pi), githubToken: await token, signal };
      return text(resultText(await webFetch(params.url, options)));
    },
  });
}
