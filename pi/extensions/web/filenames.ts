// The file names of fetched responses.
import { parse as parseDisposition } from "content-disposition";
import { extensionOf } from "../documents/files.ts";

/** Returns the last segment of a path (`/` or `\` separated) without control characters; undefined when that is empty, `.` or `..`. */
function baseName(path: string): string | undefined {
  const name = (path.split(/[/\\]/).pop() ?? "").replace(/\p{Cc}/gu, "").trim();
  return name && name !== "." && name !== ".." ? name : undefined;
}

/**
 * Returns the file name of a Content-Disposition header (RFC 6266):
 * `filename*` (RFC 8187) first, else `filename`, reduced to its last path
 * segment without control characters.
 *
 * Args:
 *     header: The header value.
 *
 * Returns:
 *     The name, undefined when the header has none or is malformed.
 */
export function dispositionFileName(header: string): string | undefined {
  let name: string | undefined;
  try {
    name = parseDisposition(header).parameters.filename;
  } catch {
    return undefined;
  }
  return name === undefined ? undefined : baseName(name);
}

/**
 * Returns the file name in a URL: the last segment of its decoded path
 * (a decoded `%2F` also separates segments), without control characters,
 * when that has an extension.
 *
 * Returns:
 *     The name, undefined when the segment has no extension.
 */
export function urlFileName(url: string): string | undefined {
  const segment = new URL(url).pathname.split("/").pop() ?? "";
  let name: string | undefined;
  try {
    name = baseName(decodeURIComponent(segment));
  } catch {
    name = baseName(segment);
  }
  return extensionOf(name) ? name : undefined;
}

/**
 * Returns the file name of a fetched response: the file name of its
 * Content-Disposition header (see `dispositionFileName`), else of its URL
 * (see `urlFileName`).
 *
 * Args:
 *     url: The final URL.
 *     disposition: The Content-Disposition header. Undefined or null when
 *         absent.
 *
 * Returns:
 *     The name, undefined when neither gives one.
 */
export const responseFileName = (url: string, disposition?: string | null) => (disposition ? dispositionFileName(disposition) : undefined) ?? urlFileName(url);
