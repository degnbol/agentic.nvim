// Paper identifiers and the open-access copies of a paper: PMC through NCBI's
// ID converter and E-utilities, other copies through Unpaywall and OpenAlex.
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";
import { expandHome } from "../../lib/paths.ts";
import { withTimeout } from "../../lib/signals.ts";
import { safeDecode } from "../../lib/uri.ts";
import { fetchJson } from "./http.ts";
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

const PMCID = /\bPMC\d+\b/;
const TOOL = "pi-web";
const VERSION_TEXT = { publishedVersion: "published version", acceptedVersion: "accepted manuscript", submittedVersion: "preprint" };

/**
 * Returns whether text is a DOI whose resolver URL stays below the DOI's
 * prefix: `10.`, 4 to 9 digits, `/`, then a suffix with no whitespace, `?`,
 * `#` or character outside the Basic Multilingual Plane, and no `.` or `..`
 * path segment.
 *
 * @param text The DOI, without a `doi:` or URL prefix.
 */
export function isDoi(text: string): boolean {
  return /^10\.\d{4,9}\/[^\s?#\uD800-\uDFFF]+$/.test(text) && !text.split("/").some((segment) => segment === "." || segment === "..");
}

/**
 * Returns the doi.org URL of a DOI, each `/`-separated part percent-encoded.
 *
 * @param doi The DOI.
 */
export const doiUrl = (doi: string) => `https://doi.org/${doi.split("/").map(encodeURIComponent).join("/")}`;

/** Returns the host name of a URL without a leading `www.`. */
const bareHost = (url: string) => new URL(url).hostname.replace(/^www\./, "");

/**
 * Returns what an input names: a DOI, PMID or PMCID (bare, prefixed or as
 * its doi.org, PubMed, PMC or Europe PMC URL), a Wikipedia article, a local
 * file (an absolute path, a `~/` path or a `file://` URL), or a URL. A
 * supplement URL (see `isSupplementUrl`) is a URL, also at doi.org or PMC.
 * A DOI, also the decoded path of a doi.org URL, must pass `isDoi`; else the
 * input is a URL.
 *
 * @param input An identifier, path or URL. A URL without a scheme gets
 *              `https://`.
 *
 * @returns The target. A Wikipedia title has `_` for spaces, without the
 *          fragment. A file path is absolute.
 *
 * @throws {Error} The input is neither an identifier nor a URL, or is a
 *                 `file://` URL with a host.
 */
export function classify(input: string): Target {
  const text = input.trim();
  if (text.startsWith("/") || text.startsWith("~/")) return { kind: "file", path: expandHome(text) };
  if (/^file:\/\//i.test(text)) return { kind: "file", path: fileURLToPath(text) };
  const bare = text.replace(/^(doi|pmid|pmcid):\s*/i, "");
  if (isDoi(bare)) return { kind: "doi", doi: bare };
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
  const path = safeDecode(url.pathname);
  if ((host === "doi.org" || host === "dx.doi.org") && isDoi(path.slice(1))) return { kind: "doi", doi: path.slice(1) };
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
 * @param record The JSON of `api.unpaywall.org/v2/<doi>`.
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
 * @param work The JSON of `api.openalex.org/works/doi:<doi>`.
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
 * @param host The host type of the location.
 * @param landing The URL of the landing page.
 * @param pdf The URL of the PDF.
 * @param version The version as the index gives it; an unknown value is left out.
 * @param title The title of the paper. Inline HTML tags such as `<i>` and
 *              `<sub>` are removed.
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
 * @param copies The open-access copies of one paper.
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
 * @param url A URL.
 *
 * @returns False also when `url` is not an absolute URL.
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
 * @param url A URL.
 *
 * @returns The DOI, or undefined when there is none or `url` is not an absolute URL.
 */
export function urlDoi(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  const fromPath = safeDecode(parsed.pathname).match(/10\.\d{4,9}\/[^\s?#]+/)?.[0].replace(DOI_URL_SUFFIX, "");
  return fromPath ?? ["doi", "id"].map((name) => parsed.searchParams.get(name)?.trim()).find((value) => value && isDoi(value));
}

/**
 * Returns the DOI of a web page: from its `citation_doi` or `dc.identifier`
 * meta tag, else from its URL (see `urlDoi`).
 *
 * @param html The page HTML, or empty to use only the URL.
 * @param url The URL of the page.
 *
 * @returns The DOI, without a `doi:` or `https://doi.org/` prefix, or undefined
 *          when there is none.
 */
export function pageDoi(html: string, url: string): string | undefined {
  return metaContent(html, /^(citation_doi|dc\.identifier)$/i)?.match(/10\.\d{4,9}\/\S+/)?.[0] ?? urlDoi(url);
}

/** Returns the content of the first `<meta>` tag of an HTML page whose name matches `name`, trimmed; undefined when there is none. */
function metaContent(html: string, name: RegExp): string | undefined {
  const { document } = parseHTML(html || "<html></html>");
  return [...document.querySelectorAll("meta[name][content]")].find((meta) => name.test(meta.getAttribute("name")!))?.getAttribute("content")?.trim();
}

/**
 * Returns the PDF of a paper's web page: its `citation_pdf_url` meta tag
 * (Google Scholar inclusion guidelines), resolved against the page URL.
 *
 * @param html The page HTML.
 * @param url The URL of the page.
 *
 * @returns The URL, or undefined when the page has no such tag or its value
 *          is no URL.
 */
export function pdfLink(html: string, url: string): string | undefined {
  const content = metaContent(html, /^citation_pdf_url$/i);
  return content && URL.canParse(content, url) ? new URL(content, url).href : undefined;
}

/**
 * Returns the arXiv HTML page of an arXiv abstract or PDF URL with a
 * new-style identifier (`YYMM.NNNNN`), with its version when the URL has
 * one. arXiv makes HTML of papers with LaTeX source only, so the page can
 * be missing.
 *
 * @param url A URL.
 *
 * @returns `https://arxiv.org/html/<id>`, or undefined for another URL.
 */
export function arxivHtml(url: string): string | undefined {
  const match = arxivPath(url);
  return match && `https://arxiv.org/html/${match[1]}${match[2] ?? ""}`;
}

/** Returns the match of an arXiv abstract or PDF URL with a new-style identifier: the identifier, then the version or undefined. Undefined for another URL. */
function arxivPath(url: string): RegExpMatchArray | undefined {
  if (!URL.canParse(url) || bareHost(url) !== "arxiv.org") return undefined;
  return new URL(url).pathname.match(/^\/(?:abs|pdf)\/(\d{4}\.\d{4,5})(v\d+)?(?:\.pdf)?$/) ?? undefined;
}

/**
 * Returns the new-style arXiv identifier (`YYMM.NNNNN`) of an arXiv abstract
 * or PDF URL, or of an arXiv DOI (`10.48550/arXiv.<id>`).
 *
 * @param text A URL or DOI.
 *
 * @returns The identifier without version, or undefined for another URL or DOI.
 */
export function arxivId(text: string): string | undefined {
  return text.match(/^10\.48550\/arxiv\.(\d{4}\.\d{4,5})$/i)?.[1] ?? arxivPath(text)?.[1];
}

/**
 * Returns the copy that a fetched page of a paper is: the copy at the host of
 * the page, else a copy at the publisher (the publisher gives the paper open
 * access, so its page has the full text).
 *
 * @param url The final URL of the page.
 * @param copies The open-access copies of the paper.
 *
 * @returns The copy, or undefined when the page is none of them: it is likely
 *          paywalled.
 */
export function pageCopy(url: string, copies: Copy[]): Copy | undefined {
  return copies.find((copy) => bareHost(copy.url) === bareHost(url)) ?? copies.find((copy) => copy.host === "publisher");
}

/**
 * Describes a copy of a paper that was read: its version, its host and the
 * index that listed it.
 *
 * @param copy The copy.
 * @param url The URL that was read, after redirects.
 * @param index The name of the index that listed the copy.
 *
 * @returns For example "accepted manuscript at repo.edu (open access by Unpaywall)".
 */
export function copyLabel(copy: Copy, url: string, index: string): string {
  const version = copy.version ? VERSION_TEXT[copy.version] : "open-access copy";
  return `${version} at ${copy.host === "publisher" ? "the publisher" : new URL(url).hostname} (open access by ${index})`;
}

/**
 * Returns the identifiers NCBI's ID converter knows for one identifier.
 *
 * @param id A DOI, PMID or PMCID.
 * @param email The contact address for NCBI, or undefined.
 * @param signal Aborts the request.
 *
 * @returns The identifiers. Empty when NCBI knows none.
 *
 * @throws {Error} An HTTP error status other than 404.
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
 * @param pmcid The PMCID, `PMC` and digits.
 * @param email The contact address for NCBI, or undefined.
 * @param signal Aborts the request.
 *
 * @throws {Error} An HTTP error status.
 */
export const pmcXml = (pmcid: string, email: string | undefined, signal?: AbortSignal) => efetch("pmc", pmcid.replace(/^PMC/, ""), email, signal);

/**
 * Returns the PubMed record of a PMID from E-utilities, as PubMed XML (a
 * `PubmedArticleSet`, empty when PubMed has no record).
 *
 * @param pmid The PMID.
 * @param email The contact address for NCBI, or undefined.
 * @param signal Aborts the request.
 *
 * @throws {Error} An HTTP error status.
 */
export const pubmedXml = (pmid: string, email: string | undefined, signal?: AbortSignal) => efetch("pubmed", pmid, email, signal);

/**
 * Returns the response body of an E-utilities efetch request for one record.
 *
 * @param db The Entrez database, e.g. `pmc` or `pubmed`.
 * @param id The UID of the record in `db`.
 * @param email The contact address for NCBI, or undefined.
 * @param signal Aborts the request.
 *
 * @throws {Error} An HTTP error status.
 */
async function efetch(db: string, id: string, email: string | undefined, signal?: AbortSignal): Promise<string> {
  const query = new URLSearchParams({ db, id, tool: TOOL, ...(email ? { email } : {}) });
  const response = await fetch(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?${query}`, { signal: withTimeout(signal, REQUEST_MS) });
  if (!response.ok) throw new Error(`E-utilities: HTTP ${response.status}`);
  return response.text();
}

/**
 * Returns the open-access copies of a paper from Unpaywall, or from OpenAlex
 * when there is no email for Unpaywall, or Unpaywall has no record or fails.
 *
 * @param doi The DOI.
 * @param email The contact address Unpaywall needs and OpenAlex asks for, or undefined.
 * @param signal Aborts the requests.
 *
 * @returns `copies`, the copies: none when neither index has a record or both
 *          fail; `index`, the name of the index that listed them; `notes`, the
 *          failed lookups.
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
