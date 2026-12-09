// web_fetch: reads a URL, paper identifier or local file, saves the fetched
// file and its markdown version. A paper in the user's Zotero library is read
// from its file there, with its annotations. Another paper identifier goes to
// a legal open-access copy first. A GitHub, GitLab or Codeberg repository URL
// is read through the host's API: its metadata, licence, file tree, README and
// CITATION.cff, or the file of a file URL. Another URL goes through the
// access ladder, then to an open-access copy when the page is of a paywalled
// paper. For a paper, the result lists its supplementary files and the code
// repositories its text mentions. A blocked supplement URL is read from
// another source of the same file.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { decodeText, type FileKind, saveExtension } from "../documents/files.ts";
import { type ImageFile, jatsToMarkdown } from "../documents/markdown.ts";
import { fileToMarkdown } from "../documents/convert.ts";
import { landmark, linesOutsideCode } from "../../lib/markdown-lines.ts";
import { makePrivateDir } from "../../lib/private-dir.ts";
import { writeAtomic } from "../../lib/write-atomic.ts";
import { HttpError } from "./http.ts";
import { BlockedError, climb } from "./ladder.ts";
import type { Login } from "./logins.ts";
import { classify, convertIds, type Copy, copyLabel, doiUrl, isDoi, isSupplementUrl, openCopies, type PaperIds, pageCopy, pageDoi, pmcXml, rankCopies, urlDoi } from "./papers.ts";
import { NoRepositoryError, NotFoundError, parseRepositoryUrl, type RepositoryMention, type RepositoryRead, type RepositoryUrl, readRepository, repositoryMentions } from "./repositories.ts";
import { listSupplements, type Supplement, supplementName } from "./supplements.ts";
import { annotationsMarkdown, findItem, type LibraryFile, type LibraryItem } from "./zotero.ts";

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
  /** For a Zotero library item: its other stored attachment files. */
  attachments?: LibraryFile[];
  /** For a paper: its supplementary files. */
  supplements?: Supplement[];
  /** For a paper with markdown: the code repositories its text mentions. */
  repositories?: RepositoryMention[];
}

/** What web_fetch wrote. */
export interface FetchResult {
  /** The input of web_fetch. */
  input: string;
  /** The original file: its path, kind and size in bytes. */
  original: { path: string; kind: FileKind; size: number };
  /** The text file to read: the markdown file, or the original when it is UTF-8 text. Undefined without markdown. */
  text?: { path: string; content: string };
  /** The directory of the images that the text file links, and their number. Undefined for none. */
  images?: { dir: string; count: number };
  /** How the document was read. */
  doc: Omit<Doc, "markdown" | "images" | "original">;
}

/** How to read a document. */
interface ReadOptions {
  /** The contact address for NCBI, Unpaywall and OpenAlex. Undefined skips Unpaywall. */
  email?: string;
  /** The Zotero data directory. Undefined skips the library. */
  zoteroDir?: string;
  /** The time limit of one conversion to markdown, in milliseconds. */
  convertMs: number;
  /** The sites that the access ladder may log in to, and the sources of their cookies. Undefined for none. */
  login?: Login;
  /** The token sent to GitHub's API. Undefined sends none. */
  githubToken?: string;
  /** Aborts the reads. */
  signal?: AbortSignal;
}

/** Documents with less markdown than this many characters are taken to hold no full text (a landing page or an abstract). */
const SHORT_PAGE = 5000;
const HEAD_LINES = 40;
const HEAD_CHARS = 4000;
const OUTLINE_ENTRIES = 40;

/** The step of a PMC article read as JATS XML. */
const JATS_STEP = "E-utilities (PMC XML)";

const message = (error: unknown) => (error as Error).message;

/**
 * Reads a URL through the access ladder and converts the response by its type.
 *
 * @param url The URL.
 * @param options How to read.
 * @param title The expected title of the page, as plain text. An HTML page
 *              whose text holds too few of its words counts as blocked.
 *              Undefined when unknown.
 *
 * @returns The converted document, with the final URL and the ladder step that
 *          got it.
 *
 * @throws {BlockedError} Every ladder step was blocked.
 * @throws {Error} An HTTP error status.
 */
async function readUrl(url: string, options: ReadOptions, title?: string): Promise<Doc> {
  const page = await climb(url, { title, signal: options.signal, login: options.login });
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

/** Reads a PMC article from E-utilities, or its PMC page when E-utilities has no full text. */
async function readPmc(pmcid: string, options: ReadOptions): Promise<Doc> {
  const xml = await pmcXml(pmcid, options.email, options.signal);
  const article = jatsToMarkdown(xml);
  const url = `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`;
  const copy = `${article.manuscript ? "author manuscript" : "published version"} in PMC`;
  const original: Original = { kind: "text", contentType: "application/xml", body: new TextEncoder().encode(xml), name: `${pmcid}.xml` };
  if (article.hasBody) return { title: article.title, markdown: article.markdown, url, step: JATS_STEP, copy, notes: [], original, paper: { pmcid } };
  const doc = await readUrl(url, options);
  return withNotes({ ...doc, copy, paper: { pmcid } }, ["E-utilities has no full text for this article (publisher restriction); read the PMC page."]);
}

/**
 * Reads the open-access copies, in the order of `rankCopies`, until one holds
 * full text (see SHORT_PAGE). A short or failed publisher landing page is
 * replaced by its PDF. The title of a copy is the expected title of its pages.
 *
 * @param copies The copies of one paper.
 * @param index The name of the index that listed the copies.
 * @param options How to read.
 *
 * @returns `doc`, the first full-text document, else the first short one, else
 *          undefined; `notes`, the failed and short copies.
 */
async function readCopies(copies: Copy[], index: string, options: ReadOptions): Promise<{ doc?: Doc; notes: string[] }> {
  const { signal } = options;
  const notes: string[] = [];
  let short: Doc | undefined;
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
        copy.pdf && (landing?.markdown ?? "").length < SHORT_PAGE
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
      const length = (doc.markdown ?? "").length;
      if (length >= SHORT_PAGE) return { doc: read, notes };
      notes.push(`Copy ${doc.url} holds no full text (${length} characters).`);
      short ??= read;
    } catch (error) {
      signal?.throwIfAborted();
      notes.push(`Copy ${copy.url} failed: ${message(error)}`);
    }
  }
  return { doc: short, notes };
}

/** Returns `doc` with `notes` before its own notes. */
const withNotes = (doc: Doc, notes: string[]): Doc => ({ ...doc, notes: [...notes, ...doc.notes] });

/** Returns `doc` as a paper, with the defined identifiers of `ids` added, replacing its own. */
const withPaper = (doc: Doc, ids: PaperIds): Doc => ({ ...doc, paper: { ...doc.paper, ...Object.fromEntries(Object.entries(ids).filter(([, id]) => id)) } });

/**
 * Reads the Zotero library item of a paper.
 *
 * @param keys The DOI and the URL of the paper; an item matches either.
 * @param options How to read; only `zoteroDir`, `convertMs` and `signal` are
 *                used.
 *
 * @returns `doc`, the item, undefined when there is no library or no match or
 *          the item cannot be read; `notes`, other matches and why the library or
 *          the item could not be read.
 */
async function readFromLibrary(keys: { doi?: string; url?: string }, options: ReadOptions): Promise<{ doc?: Doc; notes: string[] }> {
  const { zoteroDir, signal } = options;
  if (zoteroDir === undefined) return { notes: [] };
  const { item, note } = await findItem(zoteroDir, keys);
  signal?.throwIfAborted();
  const notes = note ? [note] : [];
  if (!item) return { notes };
  try {
    const doc = await readLibraryItem(item, options);
    signal?.throwIfAborted();
    return { doc, notes };
  } catch (error) {
    signal?.throwIfAborted();
    return { notes: [...notes, `Zotero item ${item.key} was not read: ${message(error)}`] };
  }
}

/**
 * Reads the file of a Zotero library item, then appends its annotations.
 * The document is a paper, with the DOI of the item when it has one, and the
 * item's other attachments.
 *
 * @throws {Error} The item has no file, or the file cannot be read or gives no
 *                 markdown.
 */
async function readLibraryItem(item: LibraryItem, options: ReadOptions): Promise<Doc> {
  if (!item.file) throw new Error("it has no PDF or HTML file on disk");
  const { path, contentType } = item.file;
  const url = item.url ?? (item.doi ? doiUrl(item.doi) : pathToFileURL(path).href);
  const read = await convertOriginal({ contentType, body: await readFile(path), name: basename(path), path }, url, options);
  if (read.markdown === undefined) throw new Error(read.notes.join(" "));
  const markdown = [read.markdown, annotationsMarkdown(item.annotations)].filter(Boolean).join("\n\n");
  const paper = item.doi ? { doi: item.doi } : {};
  return { ...read, title: item.title || read.title, markdown, url, step: "Zotero library", copy: `Zotero library (item ${item.key})`, paper, attachments: item.attachments };
}

/** Reads a PMC article: its Zotero library item when `doi` matches one, else from PMC. */
async function readPmcArticle(pmcid: string, doi: string | undefined, options: ReadOptions): Promise<Doc> {
  const library = doi ? await readFromLibrary({ doi }, options) : { notes: [] };
  return withPaper(withNotes(library.doc ?? (await readPmc(pmcid, options)), library.notes), { pmcid, doi });
}

/**
 * Reads a paper by DOI: its Zotero library item, else its PMC copy, else another open-access copy, else the publisher page.
 *
 * @throws {Error} The DOI fails `isDoi`.
 */
async function readDoi(doi: string, options: ReadOptions): Promise<Doc> {
  if (!isDoi(doi)) throw new Error(`Not a DOI that web_fetch reads: ${doi}`);
  const { email, signal } = options;
  const library = await readFromLibrary({ doi }, options);
  if (library.doc) return withPaper(withNotes(library.doc, library.notes), { doi });
  const notes = library.notes;
  const { pmcid } = await convertIds(doi, email, signal).catch((error) => {
    notes.push(`NCBI ID converter failed, so PMC was not tried by ID: ${message(error)}`);
    return { pmcid: undefined };
  });
  const found = await openCopies(doi, email, signal);
  notes.push(...found.notes);
  const pmc: Copy[] = pmcid && !found.copies.some((copy) => copy.pmcid === pmcid) ? [{ url: `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`, host: "repository", pmcid }] : [];
  const { doc, notes: copyNotes } = await readCopies([...pmc, ...found.copies], found.index, options);
  notes.push(...copyNotes);
  if (doc) return withPaper(withNotes(doc, notes), { doi, pmcid });
  const page = await readUrl(doiUrl(doi), options);
  const none = found.copies.length || pmc.length ? "No open-access copy could be read" : "No open-access copy found";
  return { ...page, copy: "publisher page", paper: { doi, ...(pmcid ? { pmcid } : {}) }, notes: [...notes, `${none} (${found.index}); the publisher page can hold only the abstract.`] };
}

/**
 * Reads a web page: the Zotero library item of its URL or the DOI in its
 * URL, else the page from the web. A supplement URL (see `isSupplementUrl`)
 * matches by its URL only: the DOI in it is of the paper.
 */
async function readPage(url: string, options: ReadOptions): Promise<Doc> {
  const library = await readFromLibrary(isSupplementUrl(url) ? { url } : { url, doi: urlDoi(url) }, options);
  return withNotes(library.doc ?? (await readOnlinePage(url, options)), library.notes);
}

/**
 * Reads a web page from the web. A page of a paper (it has a DOI) is read
 * from the Zotero library when its DOI is not the DOI in its URL and
 * matches an item there. Else a page of a paper that is none of the paper's
 * open-access copies is taken as paywalled: an open-access copy is read
 * instead when there is one. A page whose read fails (blocked or an HTTP
 * error status) is read through its DOI when its URL holds one. A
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
    // readPage searched the library for this DOI.
    const doc = await readDoi(doi, { ...options, zoteroDir: undefined }).catch((doiError) => {
      const Failure = doiError instanceof BlockedError ? BlockedError : Error;
      throw new Failure(`${message(error)}\nReading it through DOI ${doi} failed too: ${message(doiError)}`);
    });
    return withNotes(doc, [`${url} failed (${message(error).split("\n")[0]}); read through DOI ${doi}.`]);
  }
  if (supplement) return page;
  const doi = page.original.kind === "html" ? pageDoi(decodeText(page.original), page.url) : undefined;
  if (!doi) return page;
  const notes: string[] = [];
  if (doi.toLowerCase() !== urlDoi(url)?.toLowerCase()) {
    const library = await readFromLibrary({ doi }, options);
    if (library.doc) return withNotes(library.doc, library.notes);
    notes.push(...library.notes);
  }
  const found = await openCopies(doi, email, signal);
  notes.push(...found.notes);
  const own = pageCopy(page.url, found.copies);
  if (own) return { ...page, copy: copyLabel(own, page.url, found.index), notes, paper: { doi } };
  const { doc, notes: copyNotes } = await readCopies(found.copies, found.index, options);
  if (doc) return withNotes(withPaper(doc, { doi }), [...notes, `${found.index} lists no open-access copy at ${page.url}, so it is likely paywalled; read this copy instead.`, ...copyNotes]);
  const none = found.copies.length ? "no open-access copy could be read" : "no open-access copy found";
  return { ...page, paper: { doi }, notes: [...notes, ...copyNotes, `DOI ${doi}: ${none} (${found.index}); the page can hold only the abstract.`] };
}

/**
 * Reads a supplementary file whose read failed from another of the paper's
 * supplements, including the attachments of its Zotero item: the first one
 * that can be read of those with the same file name (ignoring case),
 * another target and no `mayBeBlocked`.
 *
 * @param url The supplement URL.
 * @param paper The DOI or PMCID of its paper, or both. The Zotero library is
 *              searched by the DOI only.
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
  const { item, note } = options.zoteroDir === undefined || !doi ? {} : await findItem(options.zoteroDir, { doi });
  const listed = await listSupplements(paper, { attachments: item?.attachments }, options);
  const { supplements } = listed;
  const notes = [...(note ? [note] : []), ...listed.notes];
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
  throw new Failure([error.message, supplementsText(supplements, doi ?? paper.pmcid), ...notes.map((note) => `Note: ${note}`)].join("\n"));
}

/**
 * Returns the identifiers of the paper that an input names: its DOI or
 * PMCID. For a PMID, the DOI and PMCID of NCBI's ID converter. For a URL
 * that is not a supplement URL, the DOI in it.
 *
 * @returns `paper`, the identifiers, undefined when the input names no paper or
 *          the ID converter fails; `notes`, the failed lookup.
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
      return convertIds(target.pmid, email, signal).then(
        (paper) => ({ paper, notes: [] }),
        (error) => ({ notes: [`NCBI ID converter failed, so no supplementary files were searched: ${message(error)}`] }),
      );
    case "url": {
      const doi = isSupplementUrl(target.url) ? undefined : urlDoi(target.url);
      return { ...(doi ? { paper: { doi } } : {}), notes: [] };
    }
    default:
      return { notes: [] };
  }
}

/**
 * Reads a URL, paper identifier or local file. For a paper, lists its
 * supplementary files in `supplements`, adds the failed lookups to `notes`,
 * and lists the code repositories its markdown mentions in `repositories`.
 * When the input names a paper, the message of either error lists its
 * supplements and the failed lookups.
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
    const { supplements, notes } = paper ? await listSupplements(paper, {}, options) : { supplements: [], notes: [] };
    const list = supplements.length ? [supplementsText(supplements, paper?.doi ?? paper?.pmcid)] : [];
    const lines = [...list, ...[...idNotes, ...notes].map((note) => `Note: ${note}`)];
    if (!lines.length) throw error;
    const Failure = error instanceof BlockedError ? BlockedError : Error;
    throw new Failure([error.message, ...lines].join("\n"));
  }
  if (!doc.paper) return doc;
  const { original } = doc;
  const sources = {
    attachments: doc.attachments,
    ...(original.kind === "html" ? { html: decodeText(original), pageUrl: doc.url } : {}),
    ...(doc.step === JATS_STEP ? { jats: decodeText(original) } : {}),
  };
  const { supplements, notes } = await listSupplements(doc.paper, sources, options);
  const repositories = doc.markdown === undefined ? {} : { repositories: repositoryMentions(doc.markdown) };
  return { ...doc, supplements, ...repositories, notes: [...doc.notes, ...notes] };
}

/** Reads a URL, paper identifier or local file by what it names (see `classify`). See `read`. */
async function readTarget(input: string, options: ReadOptions): Promise<Doc> {
  const { email, signal } = options;
  const target = classify(input);
  switch (target.kind) {
    case "pmcid": {
      if (options.zoteroDir === undefined) return readPmc(target.pmcid, options);
      const notes: string[] = [];
      const { doi } = await convertIds(target.pmcid, email, signal).catch((error) => {
        notes.push(`NCBI ID converter failed, so the Zotero library was not searched: ${message(error)}`);
        return { doi: undefined };
      });
      return withNotes(await readPmcArticle(target.pmcid, doi, options), notes);
    }
    case "doi":
      return readDoi(target.doi, options);
    case "pmid": {
      const notes: string[] = [];
      const ids = await convertIds(target.pmid, email, signal).catch((error) => {
        notes.push(`NCBI ID converter failed: ${message(error)}`);
        return { pmcid: undefined, doi: undefined };
      });
      if (ids.pmcid) return withNotes(await readPmcArticle(ids.pmcid, ids.doi, options), notes);
      if (ids.doi) return withNotes(await readDoi(ids.doi, options), notes);
      const doc = await readUrl(`https://pubmed.ncbi.nlm.nih.gov/${target.pmid}/`, options);
      return withNotes({ ...doc, copy: "PubMed record (abstract only)" }, notes);
    }
    case "wikipedia": {
      const doc = await readUrl(`https://${target.lang}.wikipedia.org/api/rest_v1/page/html/${encodeURIComponent(target.title)}`, options);
      return { ...doc, url: `https://${target.lang}.wikipedia.org/wiki/${target.title}`, step: `Wikipedia REST API, ${doc.step}` };
    }
    case "file": {
      const { path } = target;
      const url = pathToFileURL(path).href;
      const read = await convertOriginal({ contentType: "", body: await readFile(path), name: basename(path), path }, url, options);
      return { ...read, url, step: "local file" };
    }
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
 * page, without the Zotero library and without the GitHub token, with a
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
    // The library is not searched for repository URLs.
    const page = await readOnlinePage(url, { ...options, zoteroDir: undefined }).catch((pageError) => {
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
 * original file, unless it is a local file, and its markdown, which starts
 * with a `Source:` line, and the images that the markdown links, in
 * `<markdown stem>-images/`. UTF-8 text is its own
 * markdown: no second file is written. The files are named by the title,
 * else the file name, else the host name, and a hash of the input. `dir` gets
 * mode 0700. Each file gets mode 0600 and replaces a file, symlink or hard
 * link of its name, never writing through one.
 *
 * @param input A URL, DOI, PMID, PMCID, absolute or `~/` path, or `file://`
 *              URL.
 * @param options How to read, and the output directory.
 * @param options.dir The output directory.
 *
 * @returns The input, the original file, the text file to read (undefined when
 *          there is no markdown), the image directory (undefined for no
 *          images) and how the document was read.
 *
 * @throws {Error} The input is no URL, identifier or file, every ladder step was
 *                 blocked, the page has an HTTP error status, or `dir` is a
 *                 symlink, no directory, or owned by another user.
 */
export async function webFetch(input: string, options: ReadOptions & { dir: string }): Promise<FetchResult> {
  const { dir, ...readOptions } = options;
  const { markdown, images = [], original, ...doc } = await read(input, readOptions);
  const stem = original.name?.replace(/\.[^.]*$/, "") ?? "";
  const name = `${slug(doc.title) || slug(stem) || slug(new URL(doc.url).hostname) || "page"}-${createHash("sha256").update(input).digest("hex").slice(0, 8)}`;
  const base = join(dir, name);
  await makePrivateDir(dir);
  const originalPath = original.path ?? `${base}${saveExtension(original.kind, original)}`;
  if (!original.path) await writeAtomic(originalPath, original.body, 0o600);
  const result = { input, original: { path: originalPath, kind: original.kind, size: original.body.length }, doc };
  if (markdown === undefined) return result;
  if (Buffer.from(markdown).equals(original.body)) return { ...result, text: { path: originalPath, content: markdown } };
  const textName = originalPath === `${base}.md` ? `${name}-markdown` : name;
  const path = join(dir, `${textName}.md`);
  const imageDir = join(dir, `${textName}-images`);
  const content = `Source: ${doc.url}\n\n${await writeImages(imageDir, markdown, images)}\n`;
  await writeAtomic(path, content, 0o600);
  const imageInfo = images.length ? { images: { dir: imageDir, count: images.length } } : {};
  return { ...result, text: { path, content }, ...imageInfo };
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

/**
 * Returns supplementary files as lines: a heading, then one line per file
 * with its name, label, MIME type, size, licence, source, "can be blocked"
 * for `mayBeBlocked`, and URL or path.
 *
 * @param paper The identifier of the paper, for the heading. Undefined omits it.
 */
function supplementsText(supplements: Supplement[], paper?: string): string {
  const lines = supplements.map((supplement) => {
    const { name, label, type, size, license, source, mayBeBlocked, target } = supplement;
    const facts = [type, size === undefined ? undefined : kB(size), license, source, mayBeBlocked && "can be blocked"].filter(Boolean).join(", ");
    return `- ${name}${label ? ` (${label})` : ""} [${facts}]: ${target}`;
  });
  const of = paper ? ` of ${paper}` : "";
  return [`Supplementary files${of} (web_fetch reads each one by its URL or path):`, ...lines].join("\n");
}

/**
 * Returns code repositories as lines: a heading, then one line per
 * repository with its root URL, the paths cited in it, where it is first
 * mentioned and the number of mentions.
 */
function repositoriesText(repositories: RepositoryMention[]): string {
  const lines = repositories.map(({ url, paths, where, mentions }) => {
    const facts = [paths.length && `paths: ${paths.join(", ")}`, where && `first in: ${where}`, `mentions: ${mentions}`].filter(Boolean).join("; ");
    return `- ${url} [${facts}]`;
  });
  return ["Code repositories mentioned (web_fetch reads each one by its URL):", ...lines].join("\n");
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
 * directory with its number of files; the title, URL,
 * copy, step and notes; the supplementary files and code repositories of a
 * paper; for a long text file, its outline; then the first lines of the text
 * file.
 */
export function resultText(result: FetchResult): string {
  const { doc, original, text } = result;
  const meta = [
    `Input: ${result.input}`,
    `Original: ${original.path} (${original.kind}, ${kB(original.size)})`,
    text && `File: ${text.path} (${text.content.split("\n").length - (text.content.endsWith("\n") ? 1 : 0)} lines, ${kB(Buffer.byteLength(text.content))})`,
    result.images && `Images: ${result.images.dir} (${result.images.count} files)`,
    doc.title && `Title: ${doc.title}`,
    `URL: ${doc.url}`,
    doc.copy && `Copy: ${doc.copy}`,
    `Step: ${doc.step}`,
    ...doc.notes.map((note) => `Note: ${note}`),
    doc.supplements?.length && supplementsText(doc.supplements),
    doc.repositories?.length && repositoriesText(doc.repositories),
  ].filter(Boolean);
  if (!text) return [...meta, "No markdown file: see the notes."].join("\n");
  const lines = text.content.split("\n");
  const entries = lines.length > HEAD_LINES ? outline(lines, OUTLINE_ENTRIES) : [];
  const head = lines.slice(0, HEAD_LINES).join("\n").slice(0, HEAD_CHARS);
  return [...meta, ...(entries.length ? ["", "Outline (line: heading):", ...entries] : []), "", "Start of the file:", head].join("\n");
}
