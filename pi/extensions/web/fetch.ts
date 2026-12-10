// web_fetch: reads a URL, paper identifier or local file, saves the fetched
// file and its markdown version. A paper in a first paper library (such as
// the user's Zotero library) is read from its file there. Another paper
// identifier goes to a legal open-access copy first, then to a fallback
// paper library when no copy holds the full text. Every library that has
// the paper adds its section (see `libraries.ts`). A PMID without PMC copy
// or readable DOI is read as its PubMed record from E-utilities: the
// abstract and metadata. A GitHub, GitLab or Codeberg repository URL is
// read through the host's API: its metadata, licence, file tree, README and
// CITATION.cff, or the file of a file URL. Another URL goes through the
// access ladder, then to an open-access copy or a fallback library when the
// page is of a paywalled paper. For a paper, the result lists its
// connections: its supplementary files, and the code, data, models and database entries that its text
// mentions or registries relate to it, with evidence of which are its own;
// and it adds the other format (PDF, or HTML or JATS) of the same copy when
// it holds the full text. A blocked supplement URL is read from another
// source of the same file.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { decodeText, type FileKind, saveExtension } from "../documents/files.ts";
import { type ImageFile, jatsToMarkdown, pubmedToMarkdown } from "../documents/markdown.ts";
import { fileToMarkdown } from "../documents/convert.ts";
import { landmark, linesOutsideCode } from "../../lib/markdown-lines.ts";
import { makePrivateDir } from "../../lib/private-dir.ts";
import { writeAtomic } from "../../lib/write-atomic.ts";
import { hasLetters, MIN_PROSE, proseParagraphs, sharedSections } from "./compare.ts";
import { HttpError } from "./http.ts";
import { type Connection, type Evidence, listConnections, parseConnection } from "./connections.ts";
import { BlockedError, climb } from "./ladder.ts";
import type { Login } from "./logins.ts";
import { type ConfiguredLibrary, findInLibraries, type LibraryHit, type LibraryKeys, type LibraryPosition, type LibraryResult, type PaperLibrary } from "./libraries.ts";
import { arxivHtml, arxivId, classify, convertIds, type Copy, copyLabel, doiUrl, isDoi, isSupplementUrl, openCopies, type PaperIds, pageCopy, pageDoi, pdfLink, pmcXml, pubmedXml, rankCopies, urlDoi } from "./papers.ts";
import { NoRepositoryError, NotFoundError, parseRepositoryUrl, type RepositoryRead, type RepositoryUrl, readRepository } from "./repositories.ts";
import { bucketPdf, listSupplements, type Supplement, supplementName } from "./supplements.ts";

/** The file a document was read from. */
export interface Original {
  kind: FileKind;
  /** The Content-Type header. Empty when unknown. */
  contentType: string;
  body: Uint8Array;
  /** The file name, from the Content-Disposition header, the URL or the path. */
  name?: string;
  /** The file on disk, for a local file. Undefined for a fetched file. */
  path?: string;
}

/** A document read from the web or disk. */
export interface Doc {
  /** Empty when the document has none. */
  title: string;
  /** Undefined when the file has no converter or its conversion failed. `notes` then says why. */
  markdown?: string;
  /** The image files that `markdown` links as `images/<name>`. Empty or undefined for none. */
  images?: ImageFile[];
  /** The URL the text came from. */
  url: string;
  /** How the text was fetched: a ladder step or an API. */
  step: string;
  /** For a paper: which copy was read. */
  copy?: string;
  /** Remarks for the reader: failed lookups and copies, fallbacks, paywall warnings, failed conversions. */
  notes: string[];
  original: Original;
  /** Set when the document is a paper: its known identifiers. */
  paper?: PaperIds;
  /** For the file of a paper library: the library's name, and the fields of its hit that apply to the file read. */
  library?: { name: string } & Pick<LibraryHit, "pageUrl" | "section" | "fileBound" | "attachments">;
  /** For a paper: its supplementary files. */
  supplements?: Supplement[];
  /** For a paper: its connections, without the deposits of its supplementary files. */
  connections?: Connection[];
  /** For a paper: the evidence of the connections that are the figshare items of its supplementary files, by `Supplement.figshareItem`. */
  depositEvidence?: Record<string, Evidence[]>;
  /** For a paper: the same copy in its other format, the format, and where it was read (see `FormatSource`). */
  other?: { doc: Doc; kind: Format; source: string };
}

/** The formats of a paper that web_fetch pairs: PDF, HTML, and PMC JATS XML. */
type Format = "pdf" | "html" | "jats";

/** A place of a paper's copy in another format. */
interface FormatSource {
  /** The URL or path, or a description of what is looked up. */
  target: string;
  /** The format that `read` should give. */
  kind: Format;
  /** Where the place was found, such as "Zotero attachment" or "citation_pdf_url". */
  source: string;
  /** Reads the document. Throws a `Rejection` when it is not the same copy in full. */
  read: () => Promise<Doc>;
}

/** A document that was read but is not the wanted copy or format. The message is a predicate that says why, such as "is an author manuscript". */
class Rejection extends Error {}

/** The files written for one document: the original, the text file to read, and the images it links. */
interface DocFiles {
  /** The original file: its path, kind and size in bytes. */
  original: { path: string; kind: FileKind; size: number };
  /** The text file to read: the markdown file, or the original when it is UTF-8 text. Undefined without markdown. */
  text?: { path: string; content: string };
  /** The directory of the images that the text file links, and their number. Undefined for none. */
  images?: { dir: string; count: number };
}

/** What web_fetch wrote. */
export interface FetchResult extends DocFiles {
  /** The input of web_fetch. */
  input: string;
  /** How the document was read. */
  doc: Omit<Doc, "markdown" | "images" | "original" | "library" | "other">;
  /** The files of the paper's other format, its format, and where it was read. */
  other?: DocFiles & { kind: Format; source: string };
}

/** How web_fetch reads a document. */
export interface FetchOptions {
  /** The contact address for NCBI, Unpaywall and OpenAlex. Undefined skips Unpaywall. */
  email?: string;
  /** The paper libraries, in order. Undefined for none. */
  libraries?: readonly ConfiguredLibrary[];
  /** The time limit of one conversion to markdown, in milliseconds. */
  convertMs: number;
  /** The sites that the access ladder may log in to, and the sources of their cookies. Undefined for none. */
  login?: Login;
  /** The token sent to GitHub's API. Undefined sends none. */
  githubToken?: string;
  /** Aborts the reads. */
  signal?: AbortSignal;
}

/** How to read a document: the options of web_fetch, with libraries that search once per keys, and the state of the library reads. */
interface ReadOptions extends FetchOptions {
  /** The notes of the library searches and reads of one web_fetch call, each once, in order, and the number that `takeLibraryNotes` took. */
  libraryNotes: { all: Set<string>; taken: number };
  /** The reads of library files of one web_fetch call, by library name and file. */
  libraryReads: Map<string, Promise<Doc>>;
}

const HEAD_LINES = 40;
const HEAD_CHARS = 4000;
const OUTLINE_ENTRIES = 40;

/** The step of a PMC article read as JATS XML. */
const JATS_STEP = "E-utilities (PMC XML)";
/** The minimum number of body-section headings that the PDF and the HTML or JATS of one copy of a paper share when both hold its full text. */
const MIN_SHARED = 2;

const message = (error: unknown) => (error as Error).message;

/**
 * Reads a URL through the access ladder and converts the response by its type.
 *
 * @param url The URL.
 * @param options How to read, and `steps`, the number of ladder steps tried
 *                from the first (undefined for all).
 * @param title The expected title of the page, as plain text. An HTML page
 *              whose text holds too few of its words counts as blocked.
 *              Undefined when unknown.
 *
 * @returns The converted document, with the final URL and the ladder step that
 *          got it.
 *
 * @throws {BlockedError} Every ladder step tried was blocked.
 * @throws {Error} An HTTP error status.
 */
async function readUrl(url: string, options: ReadOptions & { steps?: number }, title?: string): Promise<Doc> {
  const page = await climb(url, { title, signal: options.signal, login: options.login, steps: options.steps });
  if (page.status >= 400) throw new Error(`HTTP ${page.status} for ${page.url} (${page.step})`);
  const read = await convertOriginal({ contentType: page.contentType, body: page.body, name: page.fileName }, page.url, options);
  return { ...read, url: page.url, step: page.step };
}

/** Returns `fileToMarkdown` of a file, with the file and its kind as `original`, and the setting of the time limit in the notes when it stopped the conversion. */
async function convertOriginal(file: Omit<Original, "kind">, url: string, options: Pick<ReadOptions, "convertMs" | "signal">): Promise<Pick<Doc, "title" | "markdown" | "images" | "notes" | "original">> {
  const { kind, timedOut, notes, ...read } = await fileToMarkdown({ ...file, url }, options);
  const setting = timedOut ? ["The time limit is the setting web.convertTimeout."] : [];
  return { ...read, notes: [...notes, ...setting], original: { ...file, kind } };
}

/**
 * Returns a PMC article as a document read from its JATS XML.
 *
 * @param pmcid The PMCID, `PMC` and digits.
 * @param xml The JATS XML of the article.
 *
 * @returns `doc`, the document, with the URL of the article's PMC page;
 *          `manuscript`, whether it is an author manuscript; `hasBody`, whether
 *          the XML holds the full text.
 */
function pmcDoc(pmcid: string, xml: string): { doc: Doc; manuscript: boolean; hasBody: boolean } {
  const { title, markdown, manuscript, hasBody } = jatsToMarkdown(xml);
  const url = `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`;
  const copy = `${manuscript ? "author manuscript" : "published version"} in PMC`;
  const original: Original = { kind: "text", contentType: "application/xml", body: new TextEncoder().encode(xml), name: `${pmcid}.xml` };
  return { doc: { title, markdown, url, step: JATS_STEP, copy, notes: [], original, paper: { pmcid } }, manuscript, hasBody };
}

/**
 * Returns a PubMed record as a document read from its PubMed XML, with the
 * URL of its PubMed page.
 *
 * @param pmid The PMID.
 * @param xml The PubMed XML of the record.
 *
 * @returns The document; its `paper` holds the PMID, and the PMCID and DOI
 *          of the record when it has them.
 *
 * @throws {Error} The XML holds no record.
 */
function pubmedDoc(pmid: string, xml: string): Doc {
  const record = pubmedToMarkdown(xml);
  if (!record) throw new Error(`PubMed has no record of PMID ${pmid}`);
  const { title, markdown, ids } = record;
  const original: Original = { kind: "text", contentType: "application/xml", body: new TextEncoder().encode(xml), name: `${pmid}.xml` };
  const url = `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
  return { title, markdown, url, step: "E-utilities (PubMed XML)", copy: "PubMed record (abstract only)", notes: [], original, paper: { ...ids, pmid } };
}

/** Reads a PMC article from E-utilities, or its PMC page when E-utilities has no full text. */
async function readPmc(pmcid: string, options: ReadOptions): Promise<Doc> {
  const { doc, hasBody } = pmcDoc(pmcid, await pmcXml(pmcid, options.email, options.signal));
  if (hasBody) return doc;
  const page = await readUrl(doc.url, options);
  return withNotes({ ...page, copy: doc.copy, paper: { pmcid } }, ["E-utilities has no full text for this article (publisher restriction); read the PMC page."]);
}

/**
 * Reads the open-access copies, in the order of `rankCopies`, until one holds
 * full text (MIN_PROSE prose paragraphs). A publisher landing page that holds no
 * full text, or fails, is replaced by its PDF. The title of a copy is the expected title of its pages.
 *
 * @param copies The copies of one paper.
 * @param index The name of the index that listed the copies.
 * @param options How to read.
 *
 * @returns `doc`, the first full-text document, undefined when none;
 *          `partial`, the first other document, when there is no `doc`;
 *          `notes`, the failed copies and those without full text.
 */
async function readCopies(copies: Copy[], index: string, options: ReadOptions): Promise<{ doc?: Doc; partial?: Doc; notes: string[] }> {
  const { signal } = options;
  const notes: string[] = [];
  let withoutFullText: Doc | undefined;
  for (const copy of rankCopies(copies)) {
    try {
      if (copy.pmcid) return { doc: await readPmc(copy.pmcid, options), notes };
      const landing = await readUrl(copy.url, options, copy.title).catch((error: unknown) => {
        signal?.throwIfAborted();
        if (!copy.pdf) throw error;
        notes.push(`Copy ${copy.url} failed: ${message(error)}`);
        return undefined;
      });
      const pdf =
        copy.pdf && proseParagraphs(landing?.markdown ?? "") < MIN_PROSE
          ? await readUrl(copy.pdf, options, copy.title).catch((error: unknown) => {
              signal?.throwIfAborted();
              notes.push(`PDF ${copy.pdf} failed: ${message(error)}`);
              return undefined;
            })
          : undefined;
      if (pdf && pdf.markdown === undefined) notes.push(`PDF ${copy.pdf} failed: ${pdf.notes.join(" ")}`);
      const doc = pdf?.markdown === undefined ? landing : pdf;
      if (!doc) continue;
      const read = { ...doc, copy: copyLabel(copy, doc.url, index) };
      const markdown = doc.markdown ?? "";
      const prose = proseParagraphs(markdown);
      if (prose >= MIN_PROSE) return { doc: read, notes };
      notes.push(`Copy ${doc.url} ${hasLetters(markdown) ? noFullText(prose) : "has no text"}.`);
      withoutFullText ??= read;
    } catch (error) {
      signal?.throwIfAborted();
      notes.push(`Copy ${copy.url} failed: ${message(error)}`);
    }
  }
  return { partial: withoutFullText, notes };
}

/** Returns markdown with the non-empty `sections` appended, each after a blank line. Undefined markdown stays undefined. */
const withSections = (markdown: string | undefined, sections: (string | undefined)[]) => (markdown === undefined ? undefined : [markdown, ...sections.filter((section) => section)].join("\n\n"));

/** Returns `doc` with `notes` before its own notes. */
const withNotes = (doc: Doc, notes: string[]): Doc => ({ ...doc, notes: [...notes, ...doc.notes] });

/** Returns `doc` as a paper, with the defined identifiers of `ids` added, replacing its own. */
const withPaper = (doc: Doc, ids: PaperIds): Doc => ({ ...doc, paper: { ...doc.paper, ...Object.fromEntries(Object.entries(ids).filter(([, id]) => id)) } });

/** Returns the library keys of a paper: its identifiers, the arXiv identifier of its DOI or URL, and its URL when given. */
function paperKeys(ids: PaperIds, url?: string): LibraryKeys {
  const arxiv = (ids.doi && arxivId(ids.doi)) || (url && arxivId(url));
  return { ...ids, ...(arxiv ? { arxiv } : {}), ...(url ? { url } : {}) };
}

/**
 * Returns a library whose `find` gives the same promise for the same keys,
 * a DOI in any case.
 *
 * @param library The library.
 */
function searchOnce(library: PaperLibrary): PaperLibrary {
  const searches = new Map<string, ReturnType<PaperLibrary["find"]>>();
  return {
    name: library.name,
    find(keys, signal) {
      const id = JSON.stringify(Object.entries({ ...keys, doi: keys.doi?.toLowerCase() }).filter(([, value]) => value !== undefined).toSorted());
      let search = searches.get(id);
      if (!search) {
        search = library.find(keys, signal);
        searches.set(id, search);
      }
      return search;
    },
  };
}

/** Returns `options` with the fallback libraries only. */
const fallbackOnly = (options: ReadOptions): ReadOptions => ({ ...options, libraries: options.libraries?.filter(({ position }) => position === "fallback") });

/** Returns the library notes that no earlier call took (see `ReadOptions.libraryNotes`). */
function takeLibraryNotes({ libraryNotes }: ReadOptions): string[] {
  const notes = [...libraryNotes.all].slice(libraryNotes.taken);
  libraryNotes.taken = libraryNotes.all.size;
  return notes;
}

/**
 * Searches the paper libraries and adds the notes of the results to
 * `libraryNotes`.
 *
 * @param keys The keys of the paper.
 * @param options How to read.
 *
 * @returns The results of the libraries, in order.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
async function searchLibraries(keys: LibraryKeys, options: ReadOptions): Promise<LibraryResult[]> {
  const results = await findInLibraries(options.libraries ?? [], keys, options.signal);
  for (const { note } of results) if (note !== undefined) options.libraryNotes.all.add(note);
  return results;
}

/** Returns the attachments of the hits of library results, by library name; a hit without attachments is left out. */
const libraryAttachments = (results: LibraryResult[]) => results.flatMap(({ name, hit }) => (hit?.attachments?.length ? [{ library: name, files: hit.attachments }] : []));

/**
 * Reads a paper from the first library of a position whose hit has a file
 * that can be read. Each file is read once per web_fetch call. The notes of
 * the search, and why files were not read, go to `libraryNotes`.
 *
 * @param keys The keys of the paper.
 * @param position The position of the libraries to read from.
 * @param options How to read.
 *
 * @returns The document, undefined when no file was read.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
async function readFromLibraries(keys: LibraryKeys, position: LibraryPosition, options: ReadOptions): Promise<Doc | undefined> {
  const { signal, libraryReads } = options;
  for (const { name, hit, ...result } of await searchLibraries(keys, options)) {
    const file = hit?.file;
    if (result.position !== position || !hit || !file) continue;
    const id = JSON.stringify([name, file.target]);
    let reading = libraryReads.get(id);
    if (!reading) {
      reading = readLibraryHit(name, { ...hit, file }, options);
      libraryReads.set(id, reading);
    }
    try {
      const doc = await reading;
      signal?.throwIfAborted();
      return doc;
    } catch (error) {
      signal?.throwIfAborted();
      options.libraryNotes.all.add(`${hit.copy} was not read: ${message(error)}`);
    }
  }
  return undefined;
}

/**
 * Reads the file of a library hit: a local file, or a URL with the first
 * ladder step only. The document is a paper with the identifiers of the
 * hit, and the hit's copy and title. Its URL is the hit's page, else the
 * doi.org URL of its DOI, else the file's URL. The step of a local file is
 * `<library name> library`.
 *
 * @param name The name of the library.
 * @param hit The hit, with a file.
 * @param options How to read.
 *
 * @throws {BlockedError} The first ladder step was blocked.
 * @throws {Error} The file cannot be read or gives no markdown.
 */
async function readLibraryHit(name: string, hit: LibraryHit & Required<Pick<LibraryHit, "file">>, options: ReadOptions): Promise<Doc> {
  const { target, contentType } = hit.file;
  const { doi } = hit.ids;
  const page = hit.pageUrl ?? (doi ? doiUrl(doi) : undefined);
  const readLocal = async () => {
    const url = page ?? pathToFileURL(target).href;
    const converted = await convertOriginal({ contentType, body: await readFile(target), name: basename(target), path: target }, url, options);
    return { ...converted, url, step: `${name} library` };
  };
  const read = /^https?:\/\//i.test(target) ? await readUrl(target, { ...options, steps: 1 }, hit.title || undefined) : await readLocal();
  if (read.markdown === undefined) throw new Error(read.notes.join(" "));
  const { pageUrl, section, fileBound, attachments } = hit;
  return { ...read, title: hit.title || read.title, url: page ?? read.url, copy: hit.copy, paper: hit.ids, library: { name, pageUrl, section, fileBound, attachments } };
}

/** Reads a PMC article: from a first library, else from PMC. */
async function readPmcArticle(ids: PaperIds & { pmcid: string }, options: ReadOptions): Promise<Doc> {
  const library = await readFromLibraries(paperKeys(ids), "first", options);
  return withPaper(library ?? (await readPmc(ids.pmcid, options)), ids);
}

/**
 * Reads a paper by DOI: from a first library, else its PMC copy, else
 * another open-access copy with full text, else from a fallback library,
 * else an open-access copy without full text, else the publisher page.
 *
 * @param ids The identifiers of the paper. The libraries are searched by
 *            all of them.
 * @param options How to read.
 *
 * @throws {Error} The DOI fails `isDoi`.
 */
async function readDoi(ids: PaperIds & { doi: string }, options: ReadOptions): Promise<Doc> {
  const { doi } = ids;
  if (!isDoi(doi)) throw new Error(`Not a DOI that web_fetch reads: ${doi}`);
  const { email, signal } = options;
  const keys = paperKeys(ids);
  const library = await readFromLibraries(keys, "first", options);
  if (library) return withPaper(library, ids);
  const notes: string[] = [];
  const { pmcid } = await convertIds(doi, email, signal).catch((error) => {
    notes.push(`NCBI ID converter failed, so PMC was not tried by ID: ${message(error)}`);
    return { pmcid: undefined };
  });
  const found = await openCopies(doi, email, signal);
  notes.push(...found.notes);
  const pmc: Copy[] = pmcid && !found.copies.some((copy) => copy.pmcid === pmcid) ? [{ url: `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`, host: "repository", pmcid }] : [];
  const { doc, partial, notes: copyNotes } = await readCopies([...pmc, ...found.copies], found.index, options);
  notes.push(...copyNotes);
  const read = doc ?? (await readFromLibraries(keys, "fallback", options)) ?? partial;
  if (read) return withPaper(withNotes(read, notes), { ...ids, pmcid });
  const page = await readUrl(doiUrl(doi), options);
  const none = found.copies.length || pmc.length ? "No open-access copy could be read" : "No open-access copy found";
  return { ...withPaper(page, { ...ids, pmcid }), copy: "publisher page", notes: [...notes, `${none} (${found.index}); the publisher page can hold only the abstract.`] };
}

/**
 * Reads a web page: from a first library, by its URL or the DOI in its
 * URL, else from the web. A supplement URL (see `isSupplementUrl`) is
 * searched by its URL only: the DOI in it is of the paper.
 */
async function readPage(url: string, options: ReadOptions): Promise<Doc> {
  const library = await readFromLibraries(isSupplementUrl(url) ? { url } : paperKeys({ doi: urlDoi(url) }, url), "first", options);
  return library ?? (await readOnlinePage(url, options));
}

/**
 * Reads a web page from the web. A page of a paper (it has a DOI) is read
 * from a first library when one has the paper. Else a page of a paper that
 * is none of the paper's open-access copies is taken as paywalled: an
 * open-access copy with full text is read instead, else the file of a
 * fallback library, else a copy without full text. A page whose read fails
 * (blocked or an HTTP error status) is read through its DOI when its URL
 * holds one. A
 * supplement URL (see `isSupplementUrl`) gives the supplement, never the
 * paper: it is read as it is, or when its read fails (blocked or an HTTP
 * error status) and its URL holds a DOI or is a PMC `/bin/` URL, from
 * another source of the same file.
 *
 * @throws {BlockedError} Every ladder step was blocked, and the read through
 *                        the DOI was blocked too or there is no DOI. For a
 *                        blocked supplement URL, no other source has the
 *                        file.
 * @throws {Error} Else, when the page and the read through the DOI fail.
 */
async function readOnlinePage(url: string, options: ReadOptions): Promise<Doc> {
  const { email, signal } = options;
  const supplement = isSupplementUrl(url);
  let page: Doc;
  try {
    page = await readUrl(url, options);
  } catch (error) {
    signal?.throwIfAborted();
    const doi = urlDoi(url);
    const pmcid = supplement ? url.match(/\/articles\/(PMC\d+)\/bin\//i)?.[1].toUpperCase() : undefined;
    if (supplement && (doi || pmcid)) return readFailedSupplement(url, { ...(doi ? { doi } : {}), ...(pmcid ? { pmcid } : {}) }, error as Error, options);
    if (!doi) throw error;
    // readPage searched the first libraries for this DOI.
    const doc = await readDoi({ doi }, fallbackOnly(options)).catch((doiError) => {
      const Failure = doiError instanceof BlockedError ? BlockedError : Error;
      throw new Failure(`${message(error)}\nReading it through DOI ${doi} failed too: ${message(doiError)}`);
    });
    return withNotes(doc, [`${url} failed (${message(error).split("\n")[0]}); read through DOI ${doi}.`]);
  }
  if (supplement) return page;
  const doi = page.original.kind === "html" ? pageDoi(decodeText(page.original), page.url) : undefined;
  if (!doi) return page;
  // When the page's DOI is the DOI in its URL, readPage searched and read these keys: neither is repeated.
  const keys = paperKeys({ doi }, url);
  const library = await readFromLibraries(keys, "first", options);
  if (library) return library;
  const notes: string[] = [];
  const found = await openCopies(doi, email, signal);
  notes.push(...found.notes);
  const own = pageCopy(page.url, found.copies);
  if (own) return { ...page, copy: copyLabel(own, page.url, found.index), notes, paper: { doi } };
  const { doc, partial, notes: copyNotes } = await readCopies(found.copies, found.index, options);
  const read = doc ?? (await readFromLibraries(keys, "fallback", options)) ?? partial;
  if (read) return withNotes(withPaper(read, { doi }), [...notes, `${found.index} lists no open-access copy at ${page.url}, so it is likely paywalled; read this copy instead.`, ...copyNotes]);
  const none = found.copies.length ? "no open-access copy could be read" : "no open-access copy found";
  return { ...page, paper: { doi }, notes: [...notes, ...copyNotes, `DOI ${doi}: ${none} (${found.index}); the page can hold only the abstract.`] };
}

/**
 * Reads a supplementary file whose read failed from another of the paper's
 * supplements, including its attachments in the paper libraries: the first one
 * that can be read of those with the same file name (ignoring case),
 * another target and no `mayBeBlocked`.
 *
 * @param url The supplement URL.
 * @param paper The DOI or PMCID of its paper, or both.
 * @param error The error of the failed read.
 * @param options How to read.
 *
 * @throws {BlockedError | Error} No other source gives the file: the class
 *                                of `error`, with its message, the failed
 *                                sources and the supplements of the paper.
 * @throws The abort reason of `signal`, when it aborts.
 */
async function readFailedSupplement(url: string, paper: PaperIds, error: Error, options: ReadOptions): Promise<Doc> {
  const { doi } = paper;
  const results = await searchLibraries(paperKeys(paper), options);
  const listed = await listSupplements(paper, { attachments: libraryAttachments(results) }, options);
  const { supplements } = listed;
  const notes = [...listed.notes];
  const name = supplementName(url).toLowerCase();
  const copies = supplements.filter((supplement) => supplement.name.toLowerCase() === name && !supplement.mayBeBlocked && supplement.target !== url);
  for (const copy of copies) {
    try {
      const doc = await read(copy.target, options);
      return withNotes(doc, [`${url} failed (${error.message.split("\n")[0]}); read the same file from ${copy.source}.`, ...notes]);
    } catch (copyError) {
      options.signal?.throwIfAborted();
      notes.push(`The same file from ${copy.source} failed too: ${message(copyError).split("\n")[0]}`);
    }
  }
  const Failure = error instanceof BlockedError ? BlockedError : Error;
  const list = connectionsText({ supplements }, doi ?? paper.pmcid);
  throw new Failure([error.message, ...(list ? [list] : []), ...notes.map((note) => `Note: ${note}`)].join("\n"));
}

/**
 * Returns a paper's supplementary files and connections. A connection
 * that is the figshare item of a supplementary file is left out: its
 * evidence goes to `depositEvidence`.
 *
 * @param paper The identifiers of the paper.
 * @param sources The files of the paper that are already read.
 * @param markdown The markdown of the paper. Undefined for none.
 * @param options How to read.
 *
 * @returns The lists, and the notes of both.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
async function paperConnections(
  paper: PaperIds,
  sources: Parameters<typeof listSupplements>[1],
  markdown: string | undefined,
  options: ReadOptions,
): Promise<Required<Pick<Doc, "supplements" | "connections" | "depositEvidence">> & { notes: string[] }> {
  const [listed, connected] = await Promise.all([listSupplements(paper, sources, options), listConnections(markdown, paper, options)]);
  const items = listed.supplements.map((supplement) => supplement.figshareItem).filter((item) => item !== undefined);
  const itemsByKey = new Map(items.map((item) => [parseConnection(`10.6084/m9.figshare.${item}`)?.key, item]));
  const deposits = connected.connections.map((connection) => ({ connection, item: itemsByKey.get(connection.key) }));
  const depositEvidence = Object.fromEntries(deposits.filter(({ connection, item }) => item !== undefined && connection.evidence.length).map(({ connection, item }) => [String(item), connection.evidence]));
  const connections = deposits.filter(({ item }) => item === undefined).map(({ connection }) => connection);
  return { supplements: listed.supplements, connections, depositEvidence, notes: [...listed.notes, ...connected.notes] };
}

/**
 * Returns the identifiers of the paper that an input names: its DOI or
 * PMCID. For a PMID, the DOI and PMCID of its PubMed record. For a URL
 * that is not a supplement URL, the DOI in it.
 *
 * @returns `paper`, the identifiers, undefined when the input names no paper or
 *          the PubMed lookup fails; `notes`, the failed lookup.
 *
 * @throws {Error} The input is no URL, identifier or file.
 */
async function inputPaper(input: string, { email, signal }: ReadOptions): Promise<{ paper?: PaperIds; notes: string[] }> {
  const target = classify(input);
  switch (target.kind) {
    case "doi":
      return { paper: { doi: target.doi }, notes: [] };
    case "pmcid":
      return { paper: { pmcid: target.pmcid }, notes: [] };
    case "pmid":
      return pubmedXml(target.pmid, email, signal).then(
        (xml) => ({ paper: pubmedToMarkdown(xml)?.ids, notes: [] }),
        (error) => ({ notes: [`PubMed lookup failed, so no supplementary files were searched: ${message(error)}`] }),
      );
    case "url": {
      const doi = isSupplementUrl(target.url) ? undefined : urlDoi(target.url);
      return { ...(doi ? { paper: { doi } } : {}), notes: [] };
    }
    default:
      return { notes: [] };
  }
}

/** Returns the format of a document that web_fetch pairs with another format: PMC JATS by its step, else a PDF or HTML file. Undefined for another file. */
function docFormat(doc: Doc): Format | undefined {
  if (doc.step === JATS_STEP) return "jats";
  const { kind } = doc.original;
  return kind === "pdf" || kind === "html" ? kind : undefined;
}

/**
 * Returns the places of the same copy of a paper in the other format, in
 * the order to read them, each once. Only cheap reads: local files, PMC's
 * APIs and bucket, and the first ladder step for a URL. A PDF pairs with
 * HTML or JATS, HTML and JATS with a PDF. The places, from the fields of
 * the document:
 * - its library attachments of the other format;
 * - for a library PDF, the PMC JATS of its PMCID, or of the PMCID of its
 *   DOI by NCBI's ID converter (accepted as the publisher's copy unless it
 *   is an author manuscript);
 * - for PMC JATS, the PDF of the PMC Cloud bucket;
 * - for HTML, its `citation_pdf_url`;
 * - for a PDF at arXiv, its arXiv HTML;
 * - for a library PDF, the web page of the paper (the hit's page, else
 *   the doi.org URL of its DOI).
 *
 * @param doc The document.
 * @param options How to read.
 *
 * @returns The places. Empty for a document of no paired format.
 */
function formatSources(doc: Doc, options: ReadOptions): FormatSource[] {
  const format = docFormat(doc);
  if (!format) return [];
  const { email, signal } = options;
  const wanted: Format = format === "pdf" ? "html" : "pdf";
  const { library } = doc;
  const libraryPdf = library !== undefined && format === "pdf";
  const { pmcid, doi } = doc.paper ?? {};
  const sources: FormatSource[] = [];
  const add = (target: string, kind: Format, source: string, read: () => Promise<Doc>) => {
    if (!sources.some((other) => other.target === target)) sources.push({ target, kind, source, read });
  };
  const addUrl = (url: string, kind: Format, source: string) => add(url, kind, source, () => readUrl(url, { ...options, steps: 1 }));
  for (const file of library?.attachments ?? []) {
    const kind = file.contentType === "application/pdf" ? "pdf" : file.contentType === "text/html" ? "html" : undefined;
    if (library && kind === wanted) add(file.path, kind, `${library.name} attachment`, () => readLocalFile(file.path, file.contentType, options));
  }
  if (libraryPdf && (pmcid || doi))
    add(`PMC XML of ${pmcid ?? `DOI ${doi}`}`, "jats", "PMC", async () => {
      const id = pmcid ?? (await convertIds(doi!, email, signal)).pmcid;
      if (!id) throw new Error(`NCBI knows no PMC article of DOI ${doi}`);
      const { doc: article, manuscript, hasBody } = pmcDoc(id, await pmcXml(id, email, signal));
      if (manuscript) throw new Rejection("is an author manuscript, not the copy read");
      if (!hasBody) throw new Rejection("has no full text in E-utilities (publisher restriction)");
      return article;
    });
  if (format === "jats" && pmcid)
    add(`PDF of ${pmcid}`, "pdf", "PMC Cloud bucket", async () => {
      const url = await bucketPdf(pmcid, decodeText(doc.original), { signal });
      if (!url) throw new Error("the bucket has no PDF of the article");
      return readUrl(url, { ...options, steps: 1 });
    });
  const pdf = format === "html" ? pdfLink(decodeText(doc.original), doc.url) : undefined;
  if (pdf) addUrl(pdf, "pdf", "citation_pdf_url");
  const arxiv = format === "pdf" ? arxivHtml(doc.url) : undefined;
  if (arxiv) addUrl(arxiv, "html", "arXiv HTML");
  if (libraryPdf) {
    const page = library.pageUrl ?? (doi ? doiUrl(doi) : undefined);
    if (page && /^https?:\/\//.test(page)) addUrl(page, "html", new URL(page).hostname === "doi.org" ? "doi.org page" : `${library.name} item URL`);
  }
  return sources;
}

/** Returns the note phrase of a document with `prose` prose paragraphs, fewer than MIN_PROSE. */
const noFullText = (prose: number) => `holds no full text (prose paragraphs: ${prose})`;

/** Reads a local file as a document of its `file://` URL. `contentType` is the Content-Type of the file, empty when unknown (the kind is then found from the file). */
async function readLocalFile(path: string, contentType: string, options: ReadOptions): Promise<Doc> {
  const url = pathToFileURL(path).href;
  const read = await convertOriginal({ contentType, body: await readFile(path), name: basename(path), path }, url, options);
  return { ...read, url, step: "local file" };
}

/**
 * Pairs a paper's document with its other format, from the first place
 * that gives the same copy in full: both hold a full text (MIN_PROSE prose
 * paragraphs) and share MIN_SHARED body-section headings. A PDF without
 * letters (no text layer) skips both checks: it cannot be measured. Else
 * the place is rejected with a note, and the next place is tried; but when
 * `main` is HTML without full text (an abstract page) and the place gives
 * a PDF with full text, the PDF becomes the main document, with the title,
 * copy, identifiers and library of `main`, and a note. A
 * PDF or JATS `main` without full text is paired with nothing, as no other
 * format replaces it.
 *
 * @param sources The places to try, in order.
 * @param main The document, with markdown.
 * @param signal Aborts the reads.
 *
 * @returns `main`, the main document; `other`, the other format and its
 *          place, undefined when none was read; `notes`, why each place
 *          tried gave no other format (failed, blocked, wrong file type, no
 *          full text, too few shared sections), the conversion notes of the
 *          other format, the change of main document, or why no place was
 *          tried.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
async function pairFormats(sources: FormatSource[], main: Doc, signal?: AbortSignal): Promise<{ main: Doc; other?: Doc["other"]; notes: string[] }> {
  const notes: string[] = [];
  const mainMarkdown = main.markdown ?? "";
  const mainFormat = docFormat(main);
  const mainProse = proseParagraphs(mainMarkdown);
  const mainFull = mainProse >= MIN_PROSE || (mainFormat === "pdf" && !hasLetters(mainMarkdown));
  if (!mainFull && mainFormat !== "html") return { main, notes: [`Other format: not looked for, as the main document ${noFullText(mainProse)}.`] };
  for (const source of sources) {
    try {
      const doc = await source.read();
      signal?.throwIfAborted();
      const format = docFormat(doc) ?? doc.original.kind;
      if (format !== source.kind) throw new Rejection(`is ${format}, not ${source.kind}`);
      if (doc.markdown === undefined) throw new Error(doc.notes.join(" ") || "no markdown");
      const [pdf, structured] = source.kind === "pdf" ? [doc.markdown, mainMarkdown] : [mainMarkdown, doc.markdown];
      if (hasLetters(pdf)) {
        const prose = proseParagraphs(doc.markdown);
        if (prose < MIN_PROSE) throw new Rejection(noFullText(prose));
        if (!mainFull) {
          const { markdown, images, original, url, step } = doc;
          notes.push(...doc.notes, `${main.url} ${noFullText(mainProse)}; the main document is its PDF, ${url} (${source.source}).`);
          return { main: { ...main, markdown, images, original, url, step }, notes };
        }
        if (sharedSections(structured, pdf).length < MIN_SHARED) throw new Rejection(`shares fewer than ${MIN_SHARED} body-section headings with the main document`);
      }
      return { main, other: { doc, kind: source.kind, source: source.source }, notes: [...notes, ...doc.notes.map((note) => `Other format: ${note}`)] };
    } catch (error) {
      signal?.throwIfAborted();
      const why = error instanceof Rejection ? error.message : `failed: ${message(error).split("\n")[0].replace(/\.$/, "")}`;
      const more = error instanceof BlockedError ? "; web_fetch on this URL tries every ladder step" : "";
      notes.push(`Other format: ${source.target} (${source.source}) ${why}${more}.`);
    }
  }
  return { main, notes };
}

/**
 * Reads a URL, paper identifier or local file. For a paper, lists its
 * supplementary files and connections and adds the failed lookups to
 * `notes`.
 * For a paper with markdown, reads the same copy in its other format (PDF,
 * or HTML or JATS) into `other` when both hold the full text. A PDF with
 * a full text replaces an HTML main document that holds only the abstract.
 * A library attachment read as `other` is not listed as a
 * supplement. The paper libraries are searched once more with the final
 * identifiers and the input URL. The attachments of each library that has
 * the paper are listed as supplements. Its section is appended to the
 * markdown, unless it is bound to a file that was not read. Only a section
 * bound to the file read is searched for connections.
 * When the input names a paper, the message of either error lists its
 * supplements, its registry connections and the failed lookups.
 *
 * @param input A URL, DOI, PMID, PMCID, absolute or `~/` path, or `file://`
 *              URL.
 * @param options How to read.
 *
 * @throws {BlockedError} Every ladder step was blocked.
 * @throws {Error} The input is no URL, identifier or file; a page has an HTTP
 *                 error status; a local file is missing or a directory.
 */
async function read(input: string, options: ReadOptions): Promise<Doc> {
  let doc: Doc;
  try {
    doc = await readTarget(input, options);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (!(error instanceof Error)) throw error;
    const { paper, notes: idNotes } = await inputPaper(input, options).catch(() => ({ paper: undefined, notes: [] }));
    const { notes, ...lists } = paper ? await paperConnections(paper, {}, undefined, options) : { notes: [] };
    const list = connectionsText(lists, paper?.doi ?? paper?.pmcid);
    const lines = [...(list ? [list] : []), ...[...takeLibraryNotes(options), ...idNotes, ...notes].map((note) => `Note: ${note}`)];
    if (!lines.length) throw error;
    const Failure = error instanceof BlockedError ? BlockedError : Error;
    throw new Failure([error.message, ...lines].join("\n"));
  }
  if (!doc.paper) return withNotes(doc, takeLibraryNotes(options));
  const { original, paper, library } = doc;
  const paired = doc.markdown === undefined || !docFormat(doc) ? { main: doc, notes: [] } : await pairFormats(formatSources(doc, options), doc, options.signal);
  const { main, other } = paired;
  const target = classify(input);
  const results = await searchLibraries(paperKeys(paper, target.kind === "url" ? target.url : undefined), options);
  const others = results.filter(({ name }) => name !== library?.name);
  const ownAttachments = library?.attachments ? [{ library: library.name, files: library.attachments }] : [];
  const attachments = [...ownAttachments, ...libraryAttachments(others)].map(({ library, files }) => ({ library, files: files.filter((file) => file.path !== other?.doc.original.path) }));
  const sections = [library?.fileBound ? undefined : library?.section, ...others.filter(({ hit }) => !hit?.fileBound).map(({ hit }) => hit?.section)];
  const sources = {
    attachments,
    ...(original.kind === "html" ? { html: decodeText(original), pageUrl: doc.url } : {}),
    ...(doc.step === JATS_STEP ? { jats: decodeText(original) } : {}),
  };
  const markdown = withSections(main.markdown, [library?.fileBound ? library.section : undefined]);
  const { notes, ...lists } = await paperConnections(paper, sources, markdown, options);
  return { ...main, markdown: withSections(markdown, sections), ...lists, ...(other ? { other } : {}), notes: [...takeLibraryNotes(options), ...main.notes, ...paired.notes, ...notes] };
}

/** Reads a URL, paper identifier or local file by what it names (see `classify`). See `read`. */
async function readTarget(input: string, options: ReadOptions): Promise<Doc> {
  const { email, signal } = options;
  const target = classify(input);
  switch (target.kind) {
    case "pmcid": {
      // The libraries are searched by the DOI and PMID of the article too, which only NCBI's ID converter gives.
      if (!options.libraries?.some((library) => library.position === "first")) return readPmc(target.pmcid, options);
      const notes: string[] = [];
      const ids = await convertIds(target.pmcid, email, signal).catch((error): PaperIds => {
        notes.push(`NCBI ID converter failed, so the libraries were not searched by DOI: ${message(error)}`);
        return {};
      });
      return withNotes(await readPmcArticle({ ...ids, pmcid: target.pmcid }, options), notes);
    }
    case "doi":
      return readDoi({ doi: target.doi }, options);
    case "pmid": {
      // The PubMed record gives the PMCID and DOI; NCBI's ID converter knows only PMC articles.
      const record = pubmedDoc(target.pmid, await pubmedXml(target.pmid, email, signal));
      const ids = record.paper ?? { pmid: target.pmid };
      const { pmcid, doi } = ids;
      if (pmcid) return readPmcArticle({ ...ids, pmcid }, options);
      if (!doi) {
        const keys = paperKeys(ids);
        const doc = (await readFromLibraries(keys, "first", options)) ?? (await readFromLibraries(keys, "fallback", options));
        return doc ? withPaper(doc, ids) : record;
      }
      return readDoi({ ...ids, doi }, options).catch((error: unknown) => {
        signal?.throwIfAborted();
        return withNotes(record, [`Reading DOI ${doi} failed, so the document is the PubMed record: ${message(error)}`]);
      });
    }
    case "wikipedia": {
      const doc = await readUrl(`https://${target.lang}.wikipedia.org/api/rest_v1/page/html/${encodeURIComponent(target.title)}`, options);
      return { ...doc, url: `https://${target.lang}.wikipedia.org/wiki/${target.title}`, step: `Wikipedia REST API, ${doc.step}` };
    }
    case "file":
      return readLocalFile(target.path, "", options);
    case "url": {
      const repository = parseRepositoryUrl(target.url);
      return repository ? readRepositoryUrl(target.url, repository, options) : readPage(target.url, options);
    }
  }
}

/**
 * Reads a repository URL through its host's API (see `readRepository`).
 * When the API fails other than by a missing ref, directory or file (a
 * missing repository, which can be a page of the host that is not one, a
 * rate limit, another HTTP error, a network error), the URL is read as a web
 * page, without the first libraries and without the GitHub token, with a
 * note.
 *
 * @param url The URL.
 * @param repository What the URL names.
 * @param options How to read.
 *
 * @throws {NotFoundError} The host has no such ref, directory or file.
 * @throws {BlockedError | Error} The API failed and so did the web page. For
 *                                a missing repository, the message says so
 *                                and whether a GitHub token was sent.
 */
async function readRepositoryUrl(url: string, repository: RepositoryUrl, options: ReadOptions): Promise<Doc> {
  let read: RepositoryRead;
  try {
    read = await readRepository(repository, options);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof NotFoundError) throw error;
    const missing = error instanceof NoRepositoryError;
    // A repository URL is not the URL of a paper, so the first libraries are skipped.
    const page = await readOnlinePage(url, fallbackOnly(options)).catch((pageError) => {
      options.signal?.throwIfAborted();
      if (!missing) throw pageError;
      const Failure = pageError instanceof BlockedError ? BlockedError : Error;
      throw new Failure(`${message(error)}\nThe web page failed too: ${message(pageError)}`);
    });
    const why = missing ? message(error).replace(/\.$/, "") : `The repository API failed (${message(error)})`;
    const login = error instanceof HttpError && error.rateLimited && repository.host === "github" && !options.githubToken ? " Without a token, GitHub's API allows 60 requests an hour; `gh auth login` gives web_fetch a token." : "";
    return withNotes(page, [`${why}; read the web page instead.${login}`]);
  }
  const converted = await convertOriginal(read.file, read.url, options);
  return { ...converted, title: read.title, url: read.url, step: read.step, notes: [...read.notes, ...converted.notes] };
}

/**
 * Returns text as a file name slug: lower case ASCII words (accents removed)
 * joined by `-`, at most 60 characters.
 */
export const slug = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");

/**
 * Reads a URL, paper identifier or local file, and writes to `dir` the
 * original file, unless it is a local file, its markdown and the images
 * the markdown links (see `writeDoc`), and the same files of a paper's
 * other format,
 * named with `-<format>` after the name of the document. The files are
 * named by the title, else the file name, else the host name, and a hash
 * of the input. `dir` gets mode 0700.
 *
 * @param input A URL, DOI, PMID, PMCID, absolute or `~/` path, or `file://`
 *              URL.
 * @param options How to read, and the output directory.
 * @param options.dir The output directory.
 *
 * @returns The input, the original file, the text file to read (undefined when
 *          there is no markdown), the image directory (undefined for no
 *          images), how the document was read, and the files of the other
 *          format.
 *
 * @throws {Error} The input is no URL, identifier or file, every ladder step was
 *                 blocked, the page has an HTTP error status, or `dir` is a
 *                 symlink, no directory, or owned by another user.
 */
export async function webFetch(input: string, options: FetchOptions & { dir: string }): Promise<FetchResult> {
  const { dir, ...readOptions } = options;
  const libraries = readOptions.libraries?.map((configured) => ({ ...configured, library: searchOnce(configured.library) }));
  const libraryState = { libraryNotes: { all: new Set<string>(), taken: 0 }, libraryReads: new Map() };
  const { markdown, images, original, other, library, ...doc } = await read(input, { ...readOptions, libraries, ...libraryState });
  const stem = original.name?.replace(/\.[^.]*$/, "") ?? "";
  const name = `${slug(doc.title) || slug(stem) || slug(new URL(doc.url).hostname) || "page"}-${createHash("sha256").update(input).digest("hex").slice(0, 8)}`;
  await makePrivateDir(dir);
  const files = await writeDoc(dir, name, { markdown, images, original, url: doc.url });
  if (!other) return { input, ...files, doc };
  const { kind, source } = other;
  return { input, ...files, doc, other: { ...(await writeDoc(dir, `${name}-${kind}`, other.doc)), kind, source } };
}

/**
 * Writes the files of a document to a directory: the original file, unless
 * it is a local file, and its markdown, which starts with a `Source:` line,
 * and the images that the markdown links, in `<markdown stem>-images/`.
 * UTF-8 text is its own markdown: no second file is written. Each file
 * gets mode 0600 and replaces a file, symlink or hard link of its name,
 * never writing through one.
 *
 * @param dir The directory, which exists.
 * @param name The file name without extension. The markdown of a `.md`
 *             original gets `-markdown` after it.
 * @param doc The document.
 *
 * @returns The files written.
 */
async function writeDoc(dir: string, name: string, doc: Pick<Doc, "markdown" | "images" | "original" | "url">): Promise<DocFiles> {
  const { markdown, images = [], original } = doc;
  const base = join(dir, name);
  const originalPath = original.path ?? `${base}${saveExtension(original.kind, original)}`;
  if (!original.path) await writeAtomic(originalPath, original.body, 0o600);
  const files = { original: { path: originalPath, kind: original.kind, size: original.body.length } };
  if (markdown === undefined) return files;
  if (Buffer.from(markdown).equals(original.body)) return { ...files, text: { path: originalPath, content: markdown } };
  const textName = originalPath === `${base}.md` ? `${name}-markdown` : name;
  const path = join(dir, `${textName}.md`);
  const imageDir = join(dir, `${textName}-images`);
  const content = `Source: ${doc.url}\n\n${await writeImages(imageDir, markdown, images)}\n`;
  await writeAtomic(path, content, 0o600);
  const imageInfo = images.length ? { images: { dir: imageDir, count: images.length } } : {};
  return { ...files, text: { path, content }, ...imageInfo };
}

/**
 * Writes images to a directory, which is removed first, so that it holds
 * these images only, and is not created for none. The directory gets mode
 * 0700, each file 0600.
 *
 * @param imageDir The directory, next to the markdown file.
 * @param markdown The markdown that links the images as `images/<name>`.
 * @param images The image files.
 *
 * @returns `markdown` with each link target `images/<name>` of an image
 *          rewritten to `<directory name>/<name>`, relative to the markdown
 *          file.
 */
export async function writeImages(imageDir: string, markdown: string, images: ImageFile[]): Promise<string> {
  await rm(imageDir, { recursive: true, force: true });
  if (!images.length) return markdown;
  await mkdir(imageDir, { mode: 0o700 });
  await Promise.all(images.map((image) => writeAtomic(join(imageDir, image.name), image.body, 0o600)));
  const prefix = basename(imageDir);
  return images.reduce((text, { name }) => text.replaceAll(`](images/${name})`, `](${prefix}/${name})`), markdown);
}

/** Returns a size in bytes as whole kB, rounded up. */
const kB = (bytes: number) => `${Math.ceil(bytes / 1024)} kB`;

/** Returns the size of a text file's content as "<lines> lines, <size> kB". A final newline ends the last line. */
const textSize = (content: string) => `${content.split("\n").length - (content.endsWith("\n") ? 1 : 0)} lines, ${kB(Buffer.byteLength(content))}`;

/** Returns evidence in words. */
function evidenceText(evidence: Evidence): string {
  switch (evidence.kind) {
    case "section":
      return `under heading "${evidence.heading}"`;
    case "registry":
      return evidence.source === "DataCite" ? `DataCite: ${evidence.record} IsSupplementTo the paper` : `Crossref: the paper is-supplemented-by ${evidence.record}`;
    case "citation":
      return `${evidence.source} cites the paper`;
  }
}

/**
 * Returns supplementary files as lines: one line per file with its name,
 * label, MIME type, size, licence, source, "can be blocked" for
 * `mayBeBlocked`, and URL or path; after the last file of a deposit with
 * evidence, an indented line with the evidence.
 *
 * @param supplements The files.
 * @param depositEvidence The evidence of figshare items, by `Supplement.figshareItem`.
 */
function supplementLines(supplements: Supplement[], depositEvidence: Record<string, Evidence[]>): string[] {
  return supplements.flatMap((supplement, i) => {
    const { name, label, type, size, license, source, mayBeBlocked, target, figshareItem } = supplement;
    const facts = [type, size === undefined ? undefined : kB(size), license, source, mayBeBlocked && "can be blocked"].filter(Boolean).join(", ");
    const line = `- ${name}${label ? ` (${label})` : ""} [${facts}]: ${target}`;
    const evidence = figshareItem !== undefined && supplements[i + 1]?.figshareItem !== figshareItem ? depositEvidence[String(figshareItem)] : undefined;
    return evidence ? [line, `  Evidence of this deposit: ${evidence.map(evidenceText).join(", ")}`] : [line];
  });
}

/**
 * Returns a connection as a line: its URL, the paths in it, where it is
 * first mentioned, the number of mentions, and the evidence, each when
 * present. Database entries give the database, the URL of an entry with
 * `<ID>` for its ID, and the IDs.
 */
function connectionLine(connection: Connection): string {
  const { kind, host, url, paths, entries, where, mentions, evidence } = connection;
  const facts = [
    paths.length && `paths: ${paths.join(", ")}`,
    where && `first in: ${where}`,
    mentions && `mentions: ${mentions}`,
    evidence.length && `evidence: ${evidence.map(evidenceText).join(", ")}`,
  ].filter(Boolean);
  const name = kind === "entry" ? `${host} (${url}): ${entries.join(", ")}` : url;
  return `- ${name}${facts.length ? ` [${facts.join("; ")}]` : ""}`;
}

/** The sub-list headings of the connections of each kind, in order. */
const KIND_HEADINGS = { code: "Code", data: "Data", model: "Models", entry: "Database entries" } as const;

/**
 * Returns the connections of a paper as lines: a heading, then a sub-list
 * of the supplementary files, then one sub-list of the connections of each
 * kind. Empty sub-lists are left out.
 *
 * @param lists The supplementary files, the connections, and the evidence of
 *              the deposits of the files.
 * @param paper The identifier of the paper, for the heading. Undefined omits it.
 *
 * @returns The lines, or undefined when every sub-list is empty.
 */
function connectionsText(lists: Pick<Doc, "supplements" | "connections" | "depositEvidence">, paper?: string): string | undefined {
  const { supplements = [], connections = [], depositEvidence = {} } = lists;
  const groups = [
    { heading: "Supplementary files", lines: supplementLines(supplements, depositEvidence) },
    ...Object.entries(KIND_HEADINGS).map(([kind, heading]) => ({ heading, lines: connections.filter((connection) => connection.kind === kind).map(connectionLine) })),
  ].filter((group) => group.lines.length);
  if (!groups.length) return undefined;
  const of = paper ? ` ${paper}` : "";
  return [`Connections of the paper${of} (web_fetch reads each one by its URL or path):`, ...groups.flatMap(({ heading, lines }) => [`${heading}:`, ...lines])].join("\n");
}

/**
 * Returns the headings and PDF page markers of markdown outside fenced code,
 * each as `<line>: <text>` with its 1-based line number.
 *
 * @param lines The lines of the markdown.
 * @param limit The most entries returned; a last line counts the rest.
 */
function outline(lines: string[], limit: number): string[] {
  const entries = linesOutsideCode(lines)
    .filter(({ text }) => landmark(text))
    .map(({ text, number }) => `${number}: ${text}`);
  return entries.length > limit ? [...entries.slice(0, limit), `(${entries.length - limit} more)`] : entries;
}

/**
 * Returns the web_fetch result text: the input; the original file with its
 * kind and size; the text file with its line count and size; the image
 * directory with its number of files; the text file of the other format
 * with its format, line count, size and place, its original file, and its
 * image directory; the title, URL, copy, step and notes; the connections
 * of a paper; for a long text file, its outline; then the first lines of
 * the text file.
 */
export function resultText(result: FetchResult): string {
  const { doc, original, text, other } = result;
  const meta = [
    `Input: ${result.input}`,
    `Original: ${original.path} (${original.kind}, ${kB(original.size)})`,
    text && `File: ${text.path} (${textSize(text.content)})`,
    result.images && `Images: ${result.images.dir} (${result.images.count} files)`,
    other?.text && `Other format: ${other.text.path} (${other.kind}, ${textSize(other.text.content)}, ${other.source})`,
    other && `Other format original: ${other.original.path} (${other.original.kind}, ${kB(other.original.size)})`,
    other?.images && `Other format images: ${other.images.dir} (${other.images.count} files)`,
    doc.title && `Title: ${doc.title}`,
    `URL: ${doc.url}`,
    doc.copy && `Copy: ${doc.copy}`,
    `Step: ${doc.step}`,
    ...doc.notes.map((note) => `Note: ${note}`),
    connectionsText(doc),
  ].filter(Boolean);
  if (!text) return [...meta, "No markdown file: see the notes."].join("\n");
  const lines = text.content.split("\n");
  const entries = lines.length > HEAD_LINES ? outline(lines, OUTLINE_ENTRIES) : [];
  const head = lines.slice(0, HEAD_LINES).join("\n").slice(0, HEAD_CHARS);
  return [...meta, ...(entries.length ? ["", "Outline (line: heading):", ...entries] : []), "", "Start of the file:", head].join("\n");
}
