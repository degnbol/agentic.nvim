// The Zotero library: the item of a paper, its file and its annotations, read
// from a copy of zotero.sqlite and its WAL (Zotero locks the live database,
// and a read that ignores the WAL misses recent items).
//
// An item matches a DOI when one of its DOIs equals it, ignoring case: the
// DOI field, a `DOI:` line in the extra field, and the DOI in its url field
// (see `urlDoi`). It matches a URL when its url field is the same after
// `normaliseUrl`. Trashed items, attachments and annotations are left out.
//
// The item read is the first match in this order: has a stored file on disk,
// has the most annotations, is not a web page, is the oldest. Of its
// attachments, the file read is the stored PDF on disk with the most
// annotations, then the oldest; else the oldest stored HTML file on disk.
// The item's other stored files on disk are listed as `attachments`. Linked
// files (link mode 2) and linked URLs (link mode 3) are not read.
//
// `zotero` is the library as a `PaperLibrary`.
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { LibraryFile, PaperLibrary } from "./libraries.ts";
import { urlDoi } from "./papers.ts";

/** A Zotero annotation of an attachment. */
export interface Annotation {
  /** Zotero's annotation type: highlight, note, image, ink, underline or text. */
  type: string;
  /** The 1-based PDF page. Undefined when the position has no page. */
  page?: number;
  /** The page number printed on the page. */
  pageLabel?: string;
  /** The highlighted or underlined text. */
  text?: string;
  comment?: string;
}

/** The annotations of one attachment, in reading order. */
export interface AnnotationGroup {
  /** The key of the attachment. */
  attachment: string;
  annotations: Annotation[];
}

/** A Zotero item. */
export interface LibraryItem {
  key: string;
  /** Empty when the item has none. */
  title: string;
  doi?: string;
  /** The url field. */
  url?: string;
  /** The file to read. Undefined when no stored PDF or HTML attachment is on disk. */
  file?: LibraryFile;
  /** The stored attachment files on disk other than `file`, oldest first. */
  attachments: LibraryFile[];
  /** The annotations of the attachments that are not trashed: of `file` first (possibly none), then of the others that have any. */
  annotations: AnnotationGroup[];
}

/** Zotero's annotation types, by their number minus 1. */
const ANNOTATION_TYPES = ["highlight", "note", "image", "ink", "underline", "text"];
const PDF = "application/pdf";
const HTML = "text/html";

type ItemRow = { id: number; key: string; type: string; title: string | null; doi: string | null; url: string | null; extra: string | null };
type AttachmentRow = { id: number; key: string; title: string | null; linkMode: number; contentType: string | null; path: string | null };
type AnnotationRow = { type: number; text: string | null; comment: string | null; pageLabel: string | null; position: string };

/** Returns the SQL of the value of field `name` of item `items.itemID`. */
const fieldSql = (name: string) =>
  `(SELECT v.value FROM itemData d JOIN itemDataValues v USING (valueID) JOIN fields f USING (fieldID) WHERE d.itemID = items.itemID AND f.fieldName = '${name}')`;

const NOT_TRASHED = "itemID NOT IN (SELECT itemID FROM deletedItems)";

const ITEMS_SQL = `
SELECT items.itemID AS id, items.key, itemTypes.typeName AS type,
    ${fieldSql("title")} AS title, ${fieldSql("DOI")} AS doi, ${fieldSql("url")} AS url, ${fieldSql("extra")} AS extra
FROM items JOIN itemTypes USING (itemTypeID)
WHERE itemTypes.typeName NOT IN ('attachment', 'note', 'annotation') AND items.${NOT_TRASHED}
ORDER BY items.dateAdded, items.itemID`;

const ATTACHMENTS_SQL = `
SELECT a.itemID AS id, items.key, ${fieldSql("title")} AS title, a.linkMode, a.contentType, a.path
FROM itemAttachments a JOIN items USING (itemID)
WHERE a.parentItemID = ? AND a.${NOT_TRASHED}
ORDER BY items.dateAdded, a.itemID`;

const ANNOTATIONS_SQL = `
SELECT type, text, comment, pageLabel, position FROM itemAnnotations
WHERE parentItemID = ? AND ${NOT_TRASHED}
ORDER BY sortIndex`;

/**
 * Returns a URL in the form used to compare URLs: without the scheme and the
 * fragment, the host in lower case without `www.`, the path without a
 * trailing slash.
 *
 * @param url A URL.
 *
 * @returns The normal form, or `url` as it is when it is not an absolute URL.
 */
export function normaliseUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  return `${parsed.host.replace(/^www\./, "")}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
}

/** Returns the DOIs of an item: of the DOI field, the `DOI:` line of the extra field and the url field. */
function itemDois(row: ItemRow): string[] {
  const dois = [row.doi?.match(/10\.\d{4,9}\/\S+/)?.[0], row.extra?.match(/^DOI:\s*(\S+)/im)?.[1], row.url ? urlDoi(row.url) : undefined];
  return dois.filter((doi): doi is string => !!doi);
}

/** Returns the annotations of an attachment in reading order. */
function annotationsOf(db: DatabaseSync, attachment: number): Annotation[] {
  return (db.prepare(ANNOTATIONS_SQL).all(attachment) as AnnotationRow[]).map((row) => {
    let pageIndex: unknown;
    try {
      pageIndex = (JSON.parse(row.position) as { pageIndex?: unknown }).pageIndex;
    } catch {}
    return {
      type: ANNOTATION_TYPES[row.type - 1] ?? `type ${row.type}`,
      ...(typeof pageIndex === "number" ? { page: pageIndex + 1 } : {}),
      ...(row.pageLabel ? { pageLabel: row.pageLabel } : {}),
      ...(row.text ? { text: row.text } : {}),
      ...(row.comment ? { comment: row.comment } : {}),
    };
  });
}

/**
 * Reads the attachments and annotations of an item and chooses its file (see
 * the module comment).
 *
 * @param db The open library database.
 * @param dir The Zotero data directory.
 * @param row The item.
 *
 * @returns `item`, the item; `n_annotations`, the number of annotations of all its
 *          attachments; `type`, its Zotero item type.
 */
function libraryItem(db: DatabaseSync, dir: string, row: ItemRow): { item: LibraryItem; n_annotations: number; type: string } {
  const attachments = (db.prepare(ATTACHMENTS_SQL).all(row.id) as AttachmentRow[]).map((attachment) => {
    const stored = (attachment.linkMode === 0 || attachment.linkMode === 1) && attachment.path?.startsWith("storage:");
    const path = stored ? join(dir, "storage", attachment.key, attachment.path!.slice("storage:".length)) : undefined;
    return { ...attachment, path, onDisk: path !== undefined && existsSync(path), annotations: annotationsOf(db, attachment.id) };
  });
  const pdfs = attachments.filter((a) => a.onDisk && a.contentType === PDF).toSorted((a, b) => b.annotations.length - a.annotations.length);
  const chosen = pdfs[0] ?? attachments.find((a) => a.onDisk && a.contentType === HTML);
  const groups = [...(chosen ? [chosen] : []), ...attachments.filter((a) => a !== chosen && a.annotations.length)].map((a) => ({ attachment: a.key, annotations: a.annotations }));
  const doi = itemDois(row)[0];
  const libraryFile = (a: (typeof attachments)[number]): LibraryFile => ({ path: a.path!, contentType: a.contentType ?? "", ...(a.title ? { title: a.title } : {}) });
  const item: LibraryItem = {
    key: row.key,
    title: row.title ?? "",
    ...(doi ? { doi } : {}),
    ...(row.url ? { url: row.url } : {}),
    ...(chosen ? { file: libraryFile(chosen) } : {}),
    attachments: attachments.filter((a) => a.onDisk && a !== chosen).map(libraryFile),
    annotations: groups,
  };
  return { item, n_annotations: attachments.reduce((sum, a) => sum + a.annotations.length, 0), type: row.type };
}

/**
 * Finds the item of a paper in a Zotero library (see the module comment for
 * the match and the choice of item and file).
 *
 * @param dir The Zotero data directory, which holds zotero.sqlite and storage/.
 * @param keys The DOI and the URL of the paper; an item matches either.
 *
 * @returns `item`, the item, undefined when none matches or the library cannot be
 *          read; `note`, the other matching items, or why the library could not
 *          be read. Both are undefined when `dir` has no zotero.sqlite or no item
 *          matches.
 */
export async function findItem(dir: string, keys: { doi?: string; url?: string }): Promise<{ item?: LibraryItem; note?: string }> {
  const database = join(dir, "zotero.sqlite");
  if (!existsSync(database)) return {};
  const copyDir = await mkdtemp(join(tmpdir(), "pi-web-zotero-"));
  try {
    const copy = join(copyDir, "zotero.sqlite");
    // Zotero can checkpoint between the two copies; the copy then fails to read or misses recent rows, and the note says so.
    await copyFile(database, copy);
    await copyFile(`${database}-wal`, `${copy}-wal`).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    const db = new DatabaseSync(copy);
    try {
      const doi = keys.doi?.toLowerCase();
      const url = keys.url === undefined ? undefined : normaliseUrl(keys.url);
      const rows = (db.prepare(ITEMS_SQL).all() as ItemRow[]).filter(
        (row) => (doi !== undefined && itemDois(row).some((itemDoi) => itemDoi.toLowerCase() === doi)) || (url !== undefined && row.url && normaliseUrl(row.url) === url),
      );
      const ranked = rows
        .map((row) => libraryItem(db, dir, row))
        .toSorted((a, b) => Number(!a.item.file) - Number(!b.item.file) || b.n_annotations - a.n_annotations || Number(a.type === "webpage") - Number(b.type === "webpage"));
      if (!ranked.length) return {};
      const others = ranked.slice(1).map((match) => match.item.key);
      return { item: ranked[0].item, ...(others.length ? { note: `Other Zotero items match too: ${others.join(", ")}.` } : {}) };
    } finally {
      db.close();
    }
  } catch (error) {
    return { note: `Zotero library lookup failed: ${(error as Error).message}` };
  } finally {
    await rm(copyDir, { recursive: true, force: true });
  }
}

/**
 * Returns annotations as markdown: a `## Zotero annotations` section with a
 * list item for each annotation, those of every group after the first under
 * a sub-heading with the attachment key.
 *
 * @param groups The annotations, by attachment; the first is of the file read.
 *
 * @returns The section, or empty when there are no annotations.
 */
export function annotationsMarkdown(groups: AnnotationGroup[]): string {
  const squash = (text: string) => text.replace(/\s+/g, " ").trim();
  const line = (annotation: Annotation) => {
    const { page, pageLabel } = annotation;
    const where = page === undefined ? "" : `p. ${page}${pageLabel && pageLabel !== String(page) ? ` (label ${pageLabel})` : ""}, `;
    const body = [annotation.text && `“${squash(annotation.text)}”`, annotation.comment && squash(annotation.comment)].filter(Boolean).join(" — ");
    return `- ${where}${annotation.type}${body ? `: ${body}` : ""}`;
  };
  const sections = groups.flatMap((group, i) => {
    if (!group.annotations.length) return [];
    const list = group.annotations.map(line).join("\n");
    return [i === 0 ? list : `### Attachment ${group.attachment}\n\n${list}`];
  });
  return sections.length ? ["## Zotero annotations", ...sections].join("\n\n") : "";
}

/**
 * Returns a Zotero library as a paper library, searched by DOI and URL. A
 * hit's copy names the item key, its page is the item's URL field, its
 * section holds the annotations and is bound to the file, and its
 * attachments are the item's other files. An item without a file gives a
 * note.
 *
 * @param dir The Zotero data directory, which holds zotero.sqlite and storage/.
 */
export function zotero(dir: string): PaperLibrary {
  return {
    name: "Zotero",
    async find({ doi, url }) {
      if (doi === undefined && url === undefined) return {};
      const { item, note } = await findItem(dir, { doi, url });
      if (!item) return note ? { note } : {};
      const noFile = item.file ? undefined : `Zotero item ${item.key} was not read: it has no PDF or HTML file on disk.`;
      const notes = [note, noFile].filter((text) => text !== undefined);
      const section = annotationsMarkdown(item.annotations);
      const hit = {
        title: item.title,
        ids: item.doi ? { doi: item.doi } : {},
        copy: `Zotero library (item ${item.key})`,
        ...(item.file ? { file: { target: item.file.path, contentType: item.file.contentType } } : {}),
        ...(item.url ? { pageUrl: item.url } : {}),
        ...(section ? { section, fileBound: true } : {}),
        attachments: item.attachments,
      };
      return { hit, ...(notes.length ? { note: notes.join(" ") } : {}) };
    },
  };
}
