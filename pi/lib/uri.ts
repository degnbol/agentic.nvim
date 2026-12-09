// Percent-decoding of URL parts.

/**
 * Returns a URL part with its percent escapes decoded (`decodeURIComponent`),
 * or as it is when it holds a malformed escape, which WHATWG `URL` keeps.
 *
 * @param text A URL part, such as a path or a path segment.
 */
export function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
