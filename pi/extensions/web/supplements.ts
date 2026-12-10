// The supplementary files of a paper, from its library attachments, PMC (the
// JATS XML and the PMC Cloud bucket pmc-oa-opendata), figshare (where ACS,
// Taylor & Francis and other publishers deposit them) and the links of a
// fetched web page. They are listed, not read. The PDF of a PMC article is
// found in the same bucket.
import { basename } from "node:path";
import { DOMParser, parseHTML } from "linkedom";
import { withTimeout } from "../../lib/signals.ts";
import { urlFileName } from "./filenames.ts";
import { fetchJson } from "./http.ts";
import { REQUEST_MS } from "./ladder.ts";
import { convertIds, isSupplementUrl, type PaperIds, pmcXml } from "./papers.ts";
import type { LibraryFile } from "./libraries.ts";

/** A supplementary file of a paper. */
export interface Supplement {
  /** The file name. The URL when the URL has no file name. */
  name: string;
  /** The URL or file path of the file. */
  target: string;
  /** The label, caption or link text. */
  label?: string;
  /** The MIME type. */
  type?: string;
  /** The size in bytes. */
  size?: number;
  /** The name of the licence. */
  license?: string;
  /** Where the file was listed: `<library name> attachment` for a file of a paper library. */
  source: `${string} attachment` | "PMC" | "figshare" | "web page";
  /** Set when `target` often gives a bot challenge instead of the file. */
  mayBeBlocked?: boolean;
  /** For a file on figshare: the ID of its figshare item. */
  figshareItem?: number;
}

const FIGSHARE = "https://api.figshare.com/v2";
const PMC_BUCKET = "https://pmc-oa-opendata.s3.amazonaws.com";
const CAPTION_CHARS = 120;

const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/**
 * Returns the supplementary files of a paper on figshare: the files of the
 * figshare items whose `resource_doi` is the DOI, without link-only files,
 * each with the ID of its item as `figshareItem`.
 *
 * @param doi The DOI of the paper.
 * @param signal Aborts the requests.
 *
 * @throws {Error} An HTTP error status other than 404.
 */
export async function figshareSupplements(doi: string, signal?: AbortSignal): Promise<Supplement[]> {
  type Result = { id: number; resource_doi?: string | null };
  type File = { name: string; size?: number; is_link_only?: boolean; download_url: string; mimetype?: string };
  type Article = { files?: File[]; license?: { name?: string } };
  const results = ((await fetchJson(`${FIGSHARE}/articles/search`, { signal, body: { resource_doi: doi, page_size: 100 } })) ?? []) as Result[];
  const ids = results.filter((result) => result.resource_doi?.toLowerCase() === doi.toLowerCase()).map((result) => result.id);
  const articles = (await Promise.all(ids.map((id) => fetchJson(`${FIGSHARE}/articles/${id}`, { signal })))) as (Article | undefined)[];
  return articles.flatMap((article, i) =>
    (article?.files ?? [])
      .filter((file) => !file.is_link_only)
      .map((file) => ({
        name: file.name,
        target: file.download_url,
        ...(file.mimetype ? { type: file.mimetype } : {}),
        ...(file.size !== undefined ? { size: file.size } : {}),
        ...(article?.license?.name ? { license: article.license.name } : {}),
        source: "figshare" as const,
        figshareItem: ids[i],
      })),
  );
}

/**
 * Returns the supplementary material of a JATS article.
 *
 * @param xml The JATS XML.
 *
 * @returns For each `supplementary-material` element with a file: `href`, the
 *          `xlink:href` of its `media` element, else its own; `label`; `caption`,
 *          the caption title, else the caption text, shortened to CAPTION_CHARS
 *          characters at a word boundary with ` …`.
 */
export function jatsSupplements(xml: string): { href: string; label?: string; caption?: string }[] {
  const document = new DOMParser().parseFromString(xml, "text/xml");
  return [...document.querySelectorAll("supplementary-material")].flatMap((element) => {
    const href = element.querySelector("media")?.getAttribute("xlink:href") ?? element.getAttribute("xlink:href");
    if (!href) return [];
    const label = squash(element.querySelector("label")?.textContent);
    const captionElement = element.querySelector("caption");
    const text = squash(captionElement?.querySelector("title")?.textContent) || squash(captionElement?.textContent);
    const caption = text.length > CAPTION_CHARS ? `${text.slice(0, CAPTION_CHARS).replace(/\s+\S*$/, "")} …` : text;
    return [{ href, ...(label ? { label } : {}), ...(caption ? { caption } : {}) }];
  });
}

/**
 * Returns the sizes in bytes of the objects of the PMC Cloud bucket under
 * the versions of a PMC article, by key (`<PMCID>.<version>/<file>`). The listing holds at most
 * 1000 objects.
 *
 * @throws {Error} An HTTP error status.
 */
async function bucketObjects(pmcid: string, signal?: AbortSignal): Promise<Map<string, number>> {
  const response = await fetch(`${PMC_BUCKET}/?list-type=2&prefix=${pmcid}.`, { signal: withTimeout(signal, REQUEST_MS) });
  if (!response.ok) throw new Error(`PMC Cloud bucket: HTTP ${response.status}`);
  const document = new DOMParser().parseFromString(await response.text(), "text/xml");
  return new Map([...document.querySelectorAll("Contents")].map((object) => [squash(object.querySelector("Key")?.textContent), Number(object.querySelector("Size")?.textContent)]));
}

/**
 * Returns the version of a PMC article in the PMC Cloud bucket: the version
 * of its JATS XML (`pmcid-ver`) when the bucket holds it, else the highest
 * version there.
 *
 * @param jats The JATS XML of the article.
 * @param keys The keys of the bucket objects of the article
 *             (`<PMCID>.<version>/<file>`).
 *
 * @returns `<PMCID>.<version>`, or undefined when `keys` is empty.
 */
export function bucketVersion(jats: string, keys: string[]): string | undefined {
  const versioned = squash(new DOMParser().parseFromString(jats, "text/xml").querySelector('article-meta article-id[pub-id-type="pmcid-ver"]')?.textContent);
  const versions = [...new Set(keys.map((key) => key.split("/")[0]))];
  if (versions.includes(versioned)) return versioned;
  return versions.toSorted((a, b) => Number(b.split(".")[1]) - Number(a.split(".")[1]))[0];
}

/**
 * Returns the PDF of a PMC article in the PMC Cloud bucket
 * (`<version>/<version>.pdf`, where the version is that of the JATS XML
 * when the bucket holds it, else the highest in the bucket).
 *
 * @param pmcid The PMCID, `PMC` and digits.
 * @param jats The JATS XML of the article.
 * @param options The abort signal.
 * @param options.signal Aborts the listing.
 *
 * @returns The URL, or undefined when the bucket has no PDF of the version.
 *
 * @throws {Error} An HTTP error status of the listing.
 */
export async function bucketPdf(pmcid: string, jats: string, options: { signal?: AbortSignal }): Promise<string | undefined> {
  const keys = [...(await bucketObjects(pmcid, options.signal)).keys()];
  const version = bucketVersion(jats, keys);
  const key = `${version}/${version}.pdf`;
  return version && keys.includes(key) ? `${PMC_BUCKET}/${key}` : undefined;
}

/**
 * Returns the supplementary files of a PMC article: the supplementary
 * material of its JATS XML, at the PMC Cloud bucket (pmc-oa-opendata) under
 * the version of the XML (`pmcid-ver`), else under the highest version
 * there. A file that is not in the bucket, or all files when the bucket
 * listing fails, gets its URL on the PMC site, which often gives a bot
 * challenge or HTTP 404.
 *
 * @param pmcid The PMCID, `PMC` and digits.
 * @param jats The JATS XML of the article. Undefined fetches it from
 *             E-utilities.
 * @param options The contact address and the abort signal.
 * @param options.email The contact address for NCBI.
 * @param options.signal Aborts the requests.
 *
 * @returns `supplements`, the files; `notes`, the failed bucket listing.
 *
 * @throws {Error} An HTTP error status of E-utilities.
 * @throws The abort reason of `signal`, when it aborts.
 */
export async function pmcSupplements(
  pmcid: string,
  jats: string | undefined,
  options: { email?: string; signal?: AbortSignal },
): Promise<{ supplements: Supplement[]; notes: string[] }> {
  const { email, signal } = options;
  const xml = jats ?? (await pmcXml(pmcid, email, signal));
  const entries = jatsSupplements(xml);
  if (!entries.length) return { supplements: [], notes: [] };
  const notes: string[] = [];
  const objects = await bucketObjects(pmcid, signal).catch((error: Error) => {
    signal?.throwIfAborted();
    notes.push(`PMC Cloud bucket listing failed, so the PMC supplements have their PMC site URLs: ${error.message}`);
    return new Map<string, number>();
  });
  const version = bucketVersion(xml, [...objects.keys()]);
  const supplements = entries.map(({ href, label, caption }) => {
    const key = `${version}/${href}`;
    const size = version ? objects.get(key) : undefined;
    const description = [label, caption].filter(Boolean).join(": ");
    const where = size === undefined ? { target: `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/bin/${href}`, mayBeBlocked: true } : { target: `${PMC_BUCKET}/${key}`, size };
    return { name: basename(href), ...where, ...(description ? { label: description } : {}), source: "PMC" as const };
  });
  return { supplements, notes };
}

/**
 * Returns the file name of a supplement URL: its `file` query parameter
 * (Wiley), else its file name (see `urlFileName`), else the URL.
 */
export function supplementName(url: string): string {
  return new URL(url).searchParams.get("file") || urlFileName(url) || url;
}

/**
 * Returns the supplementary files that a web page links to: the links that
 * `isSupplementUrl` accepts, resolved against the page's `<base>`, else its
 * URL, without duplicates.
 *
 * @param html The page HTML.
 * @param url The URL of the page.
 *
 * @returns The files, with the link text as label, in page order.
 */
export function pageSupplements(html: string, url: string): Supplement[] {
  const { document } = parseHTML(html);
  const baseHref = document.querySelector("base[href]")?.getAttribute("href");
  const base = baseHref && URL.canParse(baseHref, url) ? new URL(baseHref, url).href : url;
  const supplements = new Map<string, Supplement>();
  for (const link of document.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href")!;
    if (!URL.canParse(href, base)) continue;
    const target = new URL(href, base).href.replace(/#.*/, "");
    if (supplements.has(target) || !isSupplementUrl(target)) continue;
    const label = squash(link.textContent);
    supplements.set(target, { name: supplementName(target), target, ...(label ? { label } : {}), source: "web page" });
  }
  return [...supplements.values()];
}

/** Returns an attachment of the paper library named `library` as a supplement. */
const attachmentSupplement = (library: string, file: LibraryFile): Supplement => ({
  name: basename(file.path),
  target: file.path,
  ...(file.title ? { label: file.title } : {}),
  ...(file.contentType ? { type: file.contentType } : {}),
  source: `${library} attachment`,
});

/**
 * Returns the supplementary files of a paper from, in this order, its
 * library attachments, PMC, figshare and the links of a fetched web page.
 * A file name (ignoring case) listed by an
 * earlier source is left out of later ones. Without a PMCID but with a DOI,
 * NCBI's ID converter gives the PMCID.
 *
 * @param ids The identifiers of the paper. PMC needs the PMCID and figshare
 *            the DOI.
 * @param sources The files of the paper that are already read. Without
 *                `jats`, the JATS XML is fetched. Without `html` and
 *                `pageUrl`, no page links are read.
 * @param sources.attachments The attachments of the paper in paper
 *                            libraries, by library name, in order.
 * @param sources.html A web page of the paper.
 * @param sources.pageUrl The URL of `sources.html`.
 * @param sources.jats The JATS XML of the paper's PMC article.
 * @param options The contact address and the abort signal.
 * @param options.email The contact address for NCBI.
 * @param options.signal Aborts the lookups.
 *
 * @returns `supplements`, the files; `notes`, the failed lookups.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
export async function listSupplements(
  ids: PaperIds,
  sources: { attachments?: { library: string; files: LibraryFile[] }[]; html?: string; pageUrl?: string; jats?: string },
  options: { email?: string; signal?: AbortSignal },
): Promise<{ supplements: Supplement[]; notes: string[] }> {
  const { email, signal } = options;
  const notes: string[] = [];
  const { doi } = ids;
  const pmcid =
    ids.pmcid ??
    (doi
      ? (
          await convertIds(doi, email, signal).catch((error: Error) => {
            signal?.throwIfAborted();
            notes.push(`NCBI ID converter failed, so PMC was not searched for supplements: ${error.message}`);
            return {} as PaperIds;
          })
        ).pmcid
      : undefined);
  const { attachments, html, pageUrl, jats } = sources;
  const lookups: [string, () => Supplement[] | Promise<Supplement[]>][] = [
    ["Library", () => (attachments ?? []).flatMap(({ library, files }) => files.map((file) => attachmentSupplement(library, file)))],
    [
      "PMC",
      async () => {
        if (!pmcid) return [];
        const pmc = await pmcSupplements(pmcid, jats, options);
        notes.push(...pmc.notes);
        return pmc.supplements;
      },
    ],
    ["figshare", () => (doi ? figshareSupplements(doi, signal) : [])],
    ["Web page", () => (html && pageUrl ? pageSupplements(html, pageUrl) : [])],
  ];
  const settled = await Promise.allSettled(lookups.map(async ([, list]) => list()));
  signal?.throwIfAborted();
  const names = new Set<string>();
  const supplements: Supplement[] = [];
  for (const [i, result] of settled.entries()) {
    if (result.status === "rejected") {
      notes.push(`${lookups[i][0]} supplement lookup failed: ${(result.reason as Error).message}`);
      continue;
    }
    for (const supplement of result.value) {
      const name = supplement.name.toLowerCase();
      if (names.has(name)) continue;
      names.add(name);
      supplements.push(supplement);
    }
  }
  return { supplements, notes };
}
