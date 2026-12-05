// Paper identifiers and the open-access copies of a paper: PMC through NCBI's
// ID converter and E-utilities, other copies through Unpaywall and OpenAlex.
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";
import { expandHome } from "../../lib/paths.ts";
import { withTimeout } from "../../lib/signals.ts";
import { REQUEST_MS } from "./ladder.ts";

/** What an input names: a paper identifier, a Wikipedia article, a local file, or another URL. */
export type Target =
  | { kind: "doi"; doi: string }
  | { kind: "pmid"; pmid: string }
  | { kind: "pmcid"; pmcid: string }
  | { kind: "wikipedia"; lang: string; title: string }
  | { kind: "file"; path: string }
  | { kind: "url"; url: string };

/** A legal open-access copy of a paper. */
export interface Copy {
  /** The URL to read: for a repository copy its PDF when there is one, for a publisher copy its landing page when there is one. */
  url: string;
  /** The PDF of a publisher copy whose `url` is its landing page. */
  pdf?: string;
  /** Where the copy is: at the publisher, or in a repository (PMC, arXiv, an institution). */
  host: "publisher" | "repository";
  /** The version of the paper. Undefined when the index does not state it. */
  version?: "publishedVersion" | "acceptedVersion" | "submittedVersion";
  /** Set when the copy is in PMC or Europe PMC. */
  pmcid?: string;
  /** The title of the paper as the index lists it, as plain text. Undefined when the index has none. */
  title?: string;
}

/** The identifiers of a paper. A missing one is unknown. */
export interface PaperIds {
  doi?: string;
  pmid?: string;
  pmcid?: string;
}

const DOI = /^10\.\d{4,9}\/\S+$/;
const PMCID = /\bPMC\d+\b/;
const TOOL = "pi-web";
const VERSION_TEXT = { publishedVersion: "published version", acceptedVersion: "accepted manuscript", submittedVersion: "preprint" };

/** Returns the decoded path of a URL; the path as it is when it holds a malformed escape. */
function decodedPath(url: URL): string {
  try {
    return decodeURIComponent(url.pathname);
  } catch {
    return url.pathname;
  }
}

/** Returns the host name of a URL without a leading `www.`. */
const bareHost = (url: string) => new URL(url).hostname.replace(/^www\./, "");

/**
 * Returns what an input names: a DOI, PMID or PMCID (bare, prefixed or as
 * its doi.org, PubMed, PMC or Europe PMC URL), a Wikipedia article, a local
 * file (an absolute path, a `~/` path or a `file://` URL), or a URL. A
 * supplement URL (see `isSupplementUrl`) is a URL, also at doi.org or PMC.
 *
 * Args:
 *     input: An identifier, path or URL. A URL without a scheme gets
 *         `https://`.
 *
 * Returns:
 *     The target. A Wikipedia title has `_` for spaces, without the
 *     fragment. A file path is absolute.
 *
 * Raises:
 *     Error: The input is neither an identifier nor a URL, or is a
 *     `file://` URL with a host.
 */
export function classify(input: string): Target {
  const text = input.trim();
  if (text.startsWith("/") || text.startsWith("~/")) return { kind: "file", path: expandHome(text) };
  if (/^file:\/\//i.test(text)) return { kind: "file", path: fileURLToPath(text) };
  const bare = text.replace(/^(doi|pmid|pmcid):\s*/i, "");
  if (DOI.test(bare)) return { kind: "doi", doi: bare };
  if (/^\d{1,9}$/.test(bare)) return { kind: "pmid", pmid: bare };
  if (/^PMC\d+$/i.test(bare)) return { kind: "pmcid", pmcid: bare.toUpperCase() };
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    if (!url.hostname.includes(".")) throw new Error();
  } catch {
    throw new Error(`Not a URL, DOI, PMID or PMCID: ${input}`);
  }
  if (isSupplementUrl(url.href)) return { kind: "url", url: url.href };
  const host = bareHost(url.href);
  const path = decodedPath(url);
  if (host === "doi.org" || host === "dx.doi.org") return { kind: "doi", doi: path.slice(1) };
  const pubmed = host === "pubmed.ncbi.nlm.nih.gov" && path.match(/^\/(\d+)\/?$/);
  if (pubmed) return { kind: "pmid", pmid: pubmed[1] };
  const pmc = ["pmc.ncbi.nlm.nih.gov", "ncbi.nlm.nih.gov", "europepmc.org"].includes(host) && path.match(PMCID);
  if (pmc) return { kind: "pmcid", pmcid: pmc[0] };
  const wiki = host.match(/^([a-z-]+)\.(?:m\.)?wikipedia\.org$/);
  if (wiki && path.startsWith("/wiki/")) return { kind: "wikipedia", lang: wiki[1], title: path.slice(6).replaceAll(" ", "_") };
  return { kind: "url", url: url.href };
}

/**
 * Returns the open-access copies of an Unpaywall record. Each copy has the
 * title of the record, as plain text.
 *
 * Args:
 *     record: The JSON of `api.unpaywall.org/v2/<doi>`.
 */
export function copiesFromUnpaywall(record: unknown): Copy[] {
  const { title, oa_locations: locations = [] } = record as { title?: string | null; oa_locations?: Record<string, string | null>[] };
  return locations.flatMap((location) => {
    const host = location.host_type === "publisher" ? "publisher" : "repository";
    return copy(host, location.url_for_landing_page ?? location.url, location.url_for_pdf, location.version, title);
  });
}

/**
 * Returns the open-access copies of an OpenAlex work. Each copy has the
 * title of the work, as plain text.
 *
 * Args:
 *     work: The JSON of `api.openalex.org/works/doi:<doi>`.
 */
export function copiesFromOpenAlex(work: unknown): Copy[] {
  type Location = { is_oa?: boolean; landing_page_url?: string | null; pdf_url?: string | null; version?: string | null; source?: { type?: string } | null };
  const { title, locations = [] } = work as { title?: string | null; locations?: Location[] };
  return locations.flatMap((location) => {
    if (!location.is_oa) return [];
    const host = location.source?.type === "repository" ? "repository" : "publisher";
    return copy(host, location.landing_page_url, location.pdf_url, location.version, title);
  });
}

/** Returns the text content of an HTML fragment, trimmed, with each run of whitespace collapsed to one space. */
const htmlText = (html: string) => (parseHTML(`<html><body>${html}</body></html>`).document.body.textContent ?? "").replace(/\s+/g, " ").trim();

/**
 * Returns the copy of an index location as a list: empty when the location
 * has no URL.
 *
 * Args:
 *     host: The host type of the location.
 *     landing: The URL of the landing page.
 *     pdf: The URL of the PDF.
 *     version: The version as the index gives it; an unknown value is left out.
 *     title: The title of the paper; it can hold HTML tags such as `<i>` and
 *         `<sub>` (titles from Crossref).
 */
function copy(
  host: Copy["host"],
  landing: string | null | undefined,
  pdf: string | null | undefined,
  version: string | null | undefined,
  title: string | null | undefined,
): Copy[] {
  const url = host === "publisher" ? (landing ?? pdf) : (pdf ?? landing);
  if (!url) return [];
  const pmcid = /(ncbi\.nlm\.nih\.gov|europepmc\.org)\//.test(url) ? url.match(PMCID)?.[0] : undefined;
  const known = version === "publishedVersion" || version === "acceptedVersion" || version === "submittedVersion";
  const otherPdf = host === "publisher" && pdf && pdf !== url ? pdf : undefined;
  const text = title ? htmlText(title) : "";
  return [{ url, host, ...(known ? { version } : {}), ...(pmcid ? { pmcid } : {}), ...(otherPdf ? { pdf: otherPdf } : {}), ...(text ? { title: text } : {}) }];
}

const VERSION_RANK = { publishedVersion: 0, acceptedVersion: 1, submittedVersion: 2 };

/**
 * Returns copies in the order to read them: one in PMC, then publisher
 * copies, then repository copies of the most final version first
 * (published, accepted, submitted).
 *
 * Args:
 *     copies: The open-access copies of one paper.
 */
export function rankCopies(copies: Copy[]): Copy[] {
  const rank = (c: Copy) => (c.pmcid ? 0 : c.host === "publisher" ? 1 : 2 + VERSION_RANK[c.version ?? "submittedVersion"]);
  return copies.toSorted((a, b) => rank(a) - rank(b));
}

/** Path parts after a DOI in publisher and preprint URLs: a version, a format or a supplement. */
const DOI_URL_SUFFIX = /(v\d+)?(\.full)?(\.pdf)?(\/(full|abstract|pdf|epdf|suppl_file|MediaObjects)(\/.*)?)?$/i;

/** URLs of supplementary files and pages at publishers, preprint servers and PMC. */
const SUPPLEMENT_URL = new RegExp(
  [
    String.raw`/doi/suppl/`, // ACS, Science, PNAS, Taylor & Francis
    String.raw`/suppl_file/`, // ACS, Science
    String.raw`/action/downloadSupplement\b`, // Wiley
    String.raw`^https?://static-content\.springer\.com/esm/`, // Springer Nature
    String.raw`_MOESM\d+_ESM\.`, // Springer Nature
    String.raw`-mmc\d+\.[a-z0-9]+(\?|$)`, // Elsevier
    String.raw`/DC\d+/embed/media-\d+\.`, // bioRxiv, medRxiv
    String.raw`[?&]type=supplementary\b`, // PLOS
    String.raw`^https?://(www\.)?(pmc\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov/pmc)/articles/PMC\d+/bin/`,
  ].join("|"),
  "i",
);

/**
 * Returns whether a URL is of a supplementary file of a paper, or of a page
 * of supplementary files, by known URL patterns of publishers, preprint
 * servers and PMC. The fragment is ignored.
 *
 * Args:
 *     url: A URL.
 *
 * Returns:
 *     False also when `url` is not an absolute URL.
 */
export function isSupplementUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { href } = new URL(url);
  return SUPPLEMENT_URL.test(href.replace(/#.*/, ""));
}

/**
 * Returns the DOI in a URL: in its path without a version, format or
 * supplement suffix (`v1`, `.full.pdf`, `/abstract`, `/suppl_file/...`,
 * Springer's `/MediaObjects/...`), else the value of its `doi` or `id`
 * query parameter when that value is a DOI.
 *
 * Args:
 *     url: A URL.
 *
 * Returns:
 *     The DOI, or undefined when there is none or `url` is not an absolute URL.
 */
export function urlDoi(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  const fromPath = decodedPath(parsed).match(/10\.\d{4,9}\/[^\s?#]+/)?.[0].replace(DOI_URL_SUFFIX, "");
  return fromPath ?? ["doi", "id"].map((name) => parsed.searchParams.get(name)?.trim()).find((value) => value && DOI.test(value));
}

/**
 * Returns the DOI of a web page: from its `citation_doi` or `dc.identifier`
 * meta tag, else from its URL (see `urlDoi`).
 *
 * Args:
 *     html: The page HTML, or empty to use only the URL.
 *     url: The URL of the page.
 *
 * Returns:
 *     The DOI, without a `doi:` or `https://doi.org/` prefix, or undefined
 *     when there is none.
 */
export function pageDoi(html: string, url: string): string | undefined {
  const { document } = parseHTML(html || "<html></html>");
  const metas = [...document.querySelectorAll("meta[name][content]")];
  const meta = metas.find((m) => /^(citation_doi|dc\.identifier)$/i.test(m.getAttribute("name") ?? ""));
  const fromMeta = meta?.getAttribute("content")?.match(/10\.\d{4,9}\/\S+/)?.[0];
  return fromMeta ?? urlDoi(url);
}

/**
 * Returns the copy that a fetched page of a paper is: the copy at the host of
 * the page, else a copy at the publisher (the publisher gives the paper open
 * access, so its page has the full text).
 *
 * Args:
 *     url: The final URL of the page.
 *     copies: The open-access copies of the paper.
 *
 * Returns:
 *     The copy, or undefined when the page is none of them: it is likely
 *     paywalled.
 */
export function pageCopy(url: string, copies: Copy[]): Copy | undefined {
  return copies.find((copy) => bareHost(copy.url) === bareHost(url)) ?? copies.find((copy) => copy.host === "publisher");
}

/**
 * Returns which copy of a paper was read, for the reader.
 *
 * Args:
 *     copy: The copy.
 *     url: The URL that was read, after redirects.
 *     index: The name of the index that listed the copy.
 *
 * Returns:
 *     For example "accepted manuscript at repo.edu (open access by Unpaywall)".
 */
export function copyLabel(copy: Copy, url: string, index: string): string {
  const version = copy.version ? VERSION_TEXT[copy.version] : "open-access copy";
  return `${version} at ${copy.host === "publisher" ? "the publisher" : new URL(url).hostname} (open access by ${index})`;
}

/**
 * Returns the JSON response of a URL: a GET, or a POST of `body` as JSON.
 *
 * Args:
 *     url: The URL.
 *     options: `signal`, aborts the request; `body`, the JSON value to
 *         POST.
 *
 * Returns:
 *     The JSON, or undefined on HTTP 404.
 *
 * Raises:
 *     Error: Any other HTTP error status.
 */
export async function fetchJson(url: string, options: { signal?: AbortSignal; body?: unknown } = {}): Promise<unknown | undefined> {
  const { signal, body } = options;
  const post = body === undefined ? {} : { method: "POST", body: JSON.stringify(body) };
  const headers = { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) };
  const response = await fetch(url, { signal: withTimeout(signal, REQUEST_MS), headers, ...post });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${new URL(url).hostname}: HTTP ${response.status}`);
  return response.json();
}

/**
 * Returns the identifiers NCBI's ID converter knows for one identifier.
 *
 * Args:
 *     id: A DOI, PMID or PMCID.
 *     email: The contact address for NCBI, or undefined.
 *     signal: Aborts the request.
 *
 * Returns:
 *     The identifiers. Empty when NCBI knows none.
 *
 * Raises:
 *     Error: An HTTP error status other than 404.
 */
export async function convertIds(id: string, email: string | undefined, signal?: AbortSignal): Promise<PaperIds> {
  const query = new URLSearchParams({ ids: id, format: "json", tool: TOOL, ...(email ? { email } : {}) });
  const json = (await fetchJson(`https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/?${query}`, { signal })) as
    | { records?: { doi?: string; pmid?: number | string; pmcid?: string; status?: string }[] }
    | undefined;
  const record = json?.records?.[0];
  if (!record || record.status === "error") return {};
  return {
    ...(record.doi ? { doi: record.doi } : {}),
    ...(record.pmid ? { pmid: String(record.pmid) } : {}),
    ...(record.pmcid ? { pmcid: record.pmcid } : {}),
  };
}

/**
 * Returns the JATS XML of a PMC article from E-utilities.
 *
 * Args:
 *     pmcid: The PMCID, `PMC` and digits.
 *     email: The contact address for NCBI, or undefined.
 *     signal: Aborts the request.
 *
 * Raises:
 *     Error: An HTTP error status.
 */
export async function pmcXml(pmcid: string, email: string | undefined, signal?: AbortSignal): Promise<string> {
  const query = new URLSearchParams({ db: "pmc", id: pmcid.replace(/^PMC/, ""), tool: TOOL, ...(email ? { email } : {}) });
  const response = await fetch(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?${query}`, { signal: withTimeout(signal, REQUEST_MS) });
  if (!response.ok) throw new Error(`E-utilities: HTTP ${response.status}`);
  return response.text();
}

/**
 * Returns the open-access copies of a paper from Unpaywall, or from OpenAlex
 * when there is no email for Unpaywall, or Unpaywall has no record or fails.
 *
 * Args:
 *     doi: The DOI.
 *     email: The contact address Unpaywall needs and OpenAlex asks for, or undefined.
 *     signal: Aborts the requests.
 *
 * Returns:
 *     `copies`, the copies: none when neither index has a record or both
 *     fail; `index`, the name of the index that listed them; `notes`, the
 *     failed lookups.
 */
export async function openCopies(doi: string, email: string | undefined, signal?: AbortSignal): Promise<{ copies: Copy[]; index: string; notes: string[] }> {
  const notes: string[] = [];
  const lookup = (index: string, url: string) =>
    fetchJson(url, { signal }).catch((error: Error) => {
      signal?.throwIfAborted();
      notes.push(`${index} lookup failed: ${error.message}`);
      return undefined;
    });
  if (email) {
    const record = await lookup("Unpaywall", `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(email)}`);
    if (record) return { copies: copiesFromUnpaywall(record), index: "Unpaywall", notes };
  }
  const mailto = email ? `?mailto=${encodeURIComponent(email)}` : "";
  const work = await lookup("OpenAlex", `https://api.openalex.org/works/doi:${encodeURIComponent(doi)}${mailto}`);
  return { copies: work ? copiesFromOpenAlex(work) : [], index: "OpenAlex", notes };
}
