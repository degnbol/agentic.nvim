// Files: their kind, their text, and the extension to save them under.
import { fileTypeFromBuffer } from "file-type";

/** File types, grouped by how they convert to markdown. `binary` has no conversion. */
export type FileKind = "pdf" | "html" | "spreadsheet" | "docx" | "zip" | "text" | "binary";

/** The extensions of each kind with fixed extensions, the default first. */
const EXTENSIONS: Partial<Record<FileKind, string[]>> = {
  pdf: [".pdf"],
  html: [".html", ".htm", ".xhtml"],
  spreadsheet: [".xlsx", ".xlsm", ".xlsb", ".xls", ".ods"],
  docx: [".docx"],
  zip: [".zip"],
};

/** The kinds of MIME types, as Content-Type headers and file-type give them. */
const MIME_KINDS: Record<string, FileKind> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "spreadsheet",
  "application/vnd.ms-excel.sheet.macroenabled.12": "spreadsheet",
  "application/vnd.ms-excel.sheet.binary.macroenabled.12": "spreadsheet",
  "application/vnd.ms-excel": "spreadsheet",
  "application/vnd.oasis.opendocument.spreadsheet": "spreadsheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
};

/** Extensions of server scripts: a URL path segment with one names the script, not the file it returns. */
const SCRIPTS = new Set([".php", ".asp", ".aspx", ".jsp", ".cgi", ".do", ".action"]);

/** The extensions of text MIME types whose subtype is not their extension. */
const TEXT_EXTENSIONS: Record<string, string> = { "text/plain": ".txt", "text/markdown": ".md", "text/tab-separated-values": ".tsv", "text/javascript": ".js", "application/javascript": ".js" };

/** Text MIME types: `text/*`, and JSON, XML, JavaScript, TeX and shell `application/*` types. */
const TEXT_TYPE = /^text\/|^application\/([\w.+-]+\+)?(json|xml|javascript|x-tex|x-sh)$/;
/** The MIME types of containers that file-type cannot see into: zip, and OLE compound files (xls, doc). */
const CONTAINERS = new Set(["application/zip", "application/x-cfb"]);

/** Returns the extension of a file name, with the dot, in its original case; undefined when the name has no extension of 1 to 8 ASCII letters and digits. */
export const extensionOf = (name?: string) => name?.match(/\.[a-z0-9]{1,8}$/i)?.[0];

/** Returns the MIME type of a Content-Type header, lower case, without parameters. */
const mimeType = (contentType: string) => contentType.split(";")[0].trim().toLowerCase();

/** Returns the kind with fixed extensions that an extension belongs to, in any case; undefined when none. */
const extensionKind = (ext?: string) => (Object.keys(EXTENSIONS) as FileKind[]).find((kind) => ext && EXTENSIONS[kind]?.includes(ext.toLowerCase()));

/** Returns the encoding of a byte order mark (UTF-8, UTF-16) at the start of `body`, undefined when it has none. */
function bomEncoding(body: Uint8Array): string | undefined {
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return "utf-8";
  if (body[0] === 0xff && body[1] === 0xfe) return "utf-16le";
  if (body[0] === 0xfe && body[1] === 0xff) return "utf-16be";
  return undefined;
}

/**
 * Returns a body as text, in the encoding of its byte order mark, else the
 * charset of the Content-Type header, else, when the Content-Type names
 * HTML, the charset of a `<meta>` tag in the first 1024 bytes, else UTF-8
 * (the order of the HTML Standard's encoding sniffing algorithm). A charset
 * that `TextDecoder` does not support is decoded as UTF-8. The byte order
 * mark is dropped.
 *
 * @param file The file.
 * @param file.contentType The Content-Type header, empty when unknown.
 * @param file.body The contents.
 */
export function decodeText(file: { contentType: string; body: Uint8Array }): string {
  const charsetOf = (text: string) => text.match(/charset=["']?([^;"'\s/>]+)/i)?.[1];
  const meta = () => (/html/i.test(file.contentType) ? charsetOf(new TextDecoder("latin1").decode(file.body.slice(0, 1024))) : undefined);
  const charset = bomEncoding(file.body) ?? charsetOf(file.contentType) ?? meta() ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(file.body);
  } catch {
    return new TextDecoder().decode(file.body);
  }
}

/** Whether bytes are UTF-8 text: valid UTF-8 without NUL characters. */
function isUtf8Text(body: Uint8Array): boolean {
  if (body.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(body);
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the kind of a file, in this order: PDF bytes (`%PDF-`); an HTML
 * Content-Type or name; a specific type by its bytes (file-type looks into
 * zip containers); a zip or OLE container whose name or Content-Type is of
 * a spreadsheet or docx; another zip; another non-text type by its bytes
 * (binary, whatever the Content-Type); a text Content-Type, a byte order
 * mark or UTF-8 without NUL; else binary. So an `.xls` name that holds HTML
 * or text (a common export) gives html or text.
 *
 * @param file The file.
 * @param file.contentType The Content-Type header, empty when unknown.
 * @param file.body The contents.
 * @param file.name The file name.
 */
export async function fileKind(file: { contentType: string; body: Uint8Array; name?: string }): Promise<FileKind> {
  const { body } = file;
  const mime = mimeType(file.contentType);
  if (new TextDecoder().decode(body.subarray(0, 5)) === "%PDF-") return "pdf";
  const ext = extensionOf(file.name)?.toLowerCase();
  if (/html/.test(mime) || extensionKind(ext) === "html") return "html";
  const detected = (await fileTypeFromBuffer(body))?.mime;
  if (detected && !CONTAINERS.has(detected) && MIME_KINDS[detected]) return MIME_KINDS[detected];
  if (detected && CONTAINERS.has(detected)) {
    const declared = [extensionKind(ext), MIME_KINDS[mime]].find((kind) => kind === "spreadsheet" || kind === "docx");
    return declared ?? (detected === "application/zip" ? "zip" : "binary");
  }
  if (detected && !TEXT_TYPE.test(detected)) return "binary";
  if (TEXT_TYPE.test(mime) || bomEncoding(body)) return "text";
  return isUtf8Text(body) ? "text" : "binary";
}

/**
 * Returns the extension to save a file of `kind` under: the extension of
 * its name when that agrees with `kind`, else the default of `kind`. An
 * extension agrees when it belongs to `kind`, or when `kind` is text or
 * binary and the extension belongs to no other kind and is no server
 * script's (`.php`).
 *
 * @param kind The file kind.
 * @param file The file.
 * @param file.contentType The Content-Type header, empty when unknown.
 * @param file.name The file name.
 *
 * @returns The extension with its dot. Else by the Content-Type: `.xls` and
 *          `.ods` for those spreadsheets; for text and binary, `.xml` for XML,
 *          `.txt` and other known text extensions, else the subtype when it is
 *          a plausible extension (`video/mp4`: `.mp4`). Else the default of
 *          `kind`: `.pdf`, `.html`, `.xlsx`, `.docx`, `.zip`, `.txt`, `.bin`.
 */
export function saveExtension(kind: FileKind, file: { contentType: string; name?: string }): string {
  const ext = extensionOf(file.name);
  const owner = extensionKind(ext);
  const free = kind === "text" || kind === "binary";
  if (ext && (owner === kind || (!owner && free && !SCRIPTS.has(ext.toLowerCase())))) return ext;
  const mime = mimeType(file.contentType);
  if (kind === "spreadsheet" && mime === "application/vnd.ms-excel") return ".xls";
  if (kind === "spreadsheet" && mime.includes("opendocument")) return ".ods";
  if (free && TEXT_EXTENSIONS[mime]) return TEXT_EXTENSIONS[mime];
  const subtype = mime.match(/^[a-z]+\/([a-z0-9]{1,8})(\+xml)?$/)?.[1];
  if (free && subtype && !extensionKind(`.${subtype}`)) return `.${subtype}`;
  if (free && /[/+]xml$/.test(mime)) return ".xml";
  return EXTENSIONS[kind]?.[0] ?? (kind === "text" ? ".txt" : ".bin");
}
