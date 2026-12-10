// Paper libraries: private collections of papers that web_fetch searches by
// a paper's identifiers and URL, such as the user's Zotero library or a
// lab's literature server. A library's hit can give a file to read, a web
// page of the paper, a markdown section to add to the document, and local
// attachment files.
//
// A library is first or fallback. web_fetch reads the file of a first
// library instead of looking for open-access copies, and the file of a
// fallback library when no copy holds the full text. It adds the section
// of every library that has the paper, whichever copy it reads, except a
// `fileBound` section, which it adds only with that library's file.
//
// An extension adds a library with `registerLibrary`; web_fetch asks for
// the libraries on `pi.events` in each call. Only type imports from pi, so
// an extension can import this file without the web extension.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { PaperIds } from "./papers.ts";

/** A stored file of a library item. */
export interface LibraryFile {
  path: string;
  /** Empty when unknown. */
  contentType: string;
  /** The title of the file. Undefined when it has none. */
  title?: string;
}

/** What a library is searched by: the identifiers and the URL of a paper. Each is undefined when unknown. */
export interface LibraryKeys {
  doi?: string;
  pmid?: string;
  pmcid?: string;
  /** The arXiv identifier, without version. */
  arxiv?: string;
  /** A URL of the paper. */
  url?: string;
}

/** A paper that a library has. */
export interface LibraryHit {
  /** Empty when unknown. */
  title: string;
  /** The identifiers that the library has of the paper. */
  ids: PaperIds;
  /** Which copy the file is, for the reader, such as "Zotero library (item ABC123)". */
  copy: string;
  /** The file of the paper to read: an absolute path, or an http or https URL. Undefined when the library has no file. */
  file?: { target: string; contentType: string };
  /** A web page of the paper itself, such as its publisher page. */
  pageUrl?: string;
  /** A markdown section that web_fetch appends to the document, with a level-2 heading. */
  section?: string;
  /** Set when `section` is only true of `file`, such as notes that cite its page numbers. */
  fileBound?: boolean;
  /** The other files of the paper, on disk. */
  attachments?: LibraryFile[];
}

/** A collection of papers that web_fetch searches. */
export interface PaperLibrary {
  /** The name of the library in notes and labels, such as "Zotero". */
  name: string;
  /**
   * Finds a paper. A paper matches any one of the keys. The library sets
   * its own time limit.
   *
   * @param keys The keys of the paper.
   * @param signal Aborts the search.
   *
   * @returns `hit`, the paper, undefined when the library does not have it;
   *          `note`, a remark for the reader, such as other matches.
   */
  find(keys: LibraryKeys, signal?: AbortSignal): Promise<{ hit?: LibraryHit; note?: string }>;
}

/** When web_fetch reads the file of a library: first, instead of open-access copies, or as a fallback, when no copy holds the full text. */
export type LibraryPosition = "first" | "fallback";

/** A library and its position. */
export interface ConfiguredLibrary {
  library: PaperLibrary;
  position: LibraryPosition;
}

/** The result of one library's search. */
export interface LibraryResult {
  /** The name of the library. */
  name: string;
  position: LibraryPosition;
  hit?: LibraryHit;
  note?: string;
}

/** The `pi.events` channel on which web_fetch asks for the paper libraries, with a `LibraryQuery`, in each call. */
export const LIBRARY_CHANNEL = "web:libraries";

/**
 * The payload of a `web:libraries` event. A listener pushes its library to
 * `libraries` synchronously: the emitter reads `libraries` when `emit`
 * returns, as pi's event bus does not await listeners.
 */
export type LibraryQuery = { libraries: ConfiguredLibrary[] };

/**
 * Adds a paper library to each web_fetch call.
 *
 * @param pi The extension API.
 * @param library The library.
 * @param position Whether web_fetch reads its file first or as a fallback.
 */
export function registerLibrary(pi: ExtensionAPI, library: PaperLibrary, position: LibraryPosition): void {
  pi.events.on(LIBRARY_CHANNEL, (data) => {
    (data as LibraryQuery).libraries.push({ library, position });
  });
}

/**
 * Searches libraries in parallel.
 *
 * @param libraries The libraries, in order.
 * @param keys The keys of the paper.
 * @param signal Aborts the searches.
 *
 * @returns The result of each library, in the order of `libraries`. A
 *          search that throws gives a note.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
export async function findInLibraries(libraries: readonly ConfiguredLibrary[], keys: LibraryKeys, signal?: AbortSignal): Promise<LibraryResult[]> {
  const settled = await Promise.allSettled(libraries.map(({ library }) => library.find(keys, signal)));
  signal?.throwIfAborted();
  return settled.map((result, i) => {
    const { library, position } = libraries[i];
    if (result.status === "rejected") return { name: library.name, position, note: `${library.name} library lookup failed: ${(result.reason as Error).message}` };
    return { name: library.name, position, ...result.value };
  });
}
