// A Zotero data directory for tests: the tables of zotero.sqlite that
// zotero.ts reads, in WAL mode, and attachment files under storage/.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT);
CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INT NOT NULL, dateAdded TIMESTAMP NOT NULL, key TEXT NOT NULL);
CREATE TABLE fields (fieldID INTEGER PRIMARY KEY, fieldName TEXT);
CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value UNIQUE);
CREATE TABLE itemData (itemID INT, fieldID INT, valueID INT, PRIMARY KEY (itemID, fieldID));
CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY);
CREATE TABLE itemAttachments (itemID INTEGER PRIMARY KEY, parentItemID INT, linkMode INT, contentType TEXT, path TEXT);
CREATE TABLE itemAnnotations (itemID INTEGER PRIMARY KEY, parentItemID INT NOT NULL, type INTEGER NOT NULL, text TEXT, comment TEXT, pageLabel TEXT, sortIndex TEXT NOT NULL, position TEXT NOT NULL);
INSERT INTO itemTypes VALUES (1, 'annotation'), (3, 'attachment'), (22, 'journalArticle'), (28, 'note'), (40, 'webpage');
INSERT INTO fields VALUES (1, 'title'), (2, 'DOI'), (3, 'url'), (4, 'extra');
`;

const TYPE_IDS = { journalArticle: 22, webpage: 40 };
const FIELD_IDS = { title: 1, DOI: 2, url: 3, extra: 4 };

/**
 * Returns a new Zotero data directory in a temp directory. The database stays
 * open, so its WAL is not checkpointed until `close`.
 *
 * @returns `dir`, the data directory; `item`, `attachment` and `annotation`,
 *          which add one item and return its id; `trash`, which moves an item to
 *          the trash; `key`, which returns the key of an item id; `close`, which
 *          closes the database and removes the directory.
 */
export function zoteroLibrary() {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-zotero-"));
  const db = new DatabaseSync(join(dir, "zotero.sqlite"));
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(SCHEMA);
  let n_items = 0;
  const key = (id: number) => `KEY${String(id).padStart(5, "0")}`;
  const addItem = (typeId: number, dateAdded?: string) => {
    n_items += 1;
    const later = new Date(Date.UTC(2020, 0, 1) + n_items * 1000).toISOString().replace("T", " ").slice(0, 19);
    db.prepare("INSERT INTO items VALUES (?, ?, ?, ?)").run(n_items, typeId, dateAdded ?? later, key(n_items));
    return n_items;
  };
  const setFields = (id: number, fields: Partial<Record<keyof typeof FIELD_IDS, string>>) => {
    for (const [name, value] of Object.entries(fields)) {
      db.prepare("INSERT OR IGNORE INTO itemDataValues (value) VALUES (?)").run(value);
      const { valueID } = db.prepare("SELECT valueID FROM itemDataValues WHERE value = ?").get(value) as { valueID: number };
      db.prepare("INSERT INTO itemData VALUES (?, ?, ?)").run(id, FIELD_IDS[name as keyof typeof FIELD_IDS], valueID);
    }
  };
  return {
    dir,
    key,
    /** Adds a regular item with the given fields. `dateAdded` defaults to one second after the previous item (attachments and annotations count as items). */
    item(fields: Partial<Record<keyof typeof FIELD_IDS, string>>, options: { type?: keyof typeof TYPE_IDS; dateAdded?: string } = {}) {
      const id = addItem(TYPE_IDS[options.type ?? "journalArticle"], options.dateAdded);
      setFields(id, fields);
      return id;
    },
    /**
     * Adds an attachment of item `parent`. A stored file (link mode 0 or
     * 1) named `file` is written to storage unless `missing`. Defaults:
     * link mode 1, content type application/pdf, file paper.pdf, no title.
     */
    attachment(parent: number, options: { contentType?: string; linkMode?: number; file?: string; content?: string | Uint8Array; missing?: boolean; title?: string } = {}) {
      const id = addItem(3);
      if (options.title) setFields(id, { title: options.title });
      const linkMode = options.linkMode ?? 1;
      const file = options.file ?? "paper.pdf";
      const stored = linkMode === 0 || linkMode === 1;
      db.prepare("INSERT INTO itemAttachments VALUES (?, ?, ?, ?, ?)").run(id, parent, linkMode, options.contentType ?? "application/pdf", stored ? `storage:${file}` : null);
      if (stored && !options.missing) {
        mkdirSync(join(dir, "storage", key(id)), { recursive: true });
        writeFileSync(join(dir, "storage", key(id), file), options.content ?? "");
      }
      return id;
    },
    /** Adds an annotation of attachment `parent`. `type` is Zotero's number, 1 (highlight) by default, 2 note, … */
    annotation(parent: number, options: { type?: number; pageIndex: number; pageLabel?: string; text?: string; comment?: string; sortIndex?: string }) {
      const id = addItem(1);
      const sortIndex = options.sortIndex ?? `${String(options.pageIndex).padStart(5, "0")}|000000|00000`;
      db.prepare("INSERT INTO itemAnnotations VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
        id,
        parent,
        options.type ?? 1,
        options.text ?? null,
        options.comment ?? null,
        options.pageLabel ?? null,
        sortIndex,
        JSON.stringify({ pageIndex: options.pageIndex, rects: [] }),
      );
      return id;
    },
    trash(id: number) {
      db.prepare("INSERT INTO deletedItems VALUES (?)").run(id);
    },
    close() {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
