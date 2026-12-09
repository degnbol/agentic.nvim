// Percent-decoding of URL parts, and the host names of URLs.

import { isIP } from "node:net";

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

/**
 * Returns the host name of a URL without trailing dots, so that
 * `localhost.` and `localhost` are the same name. WHATWG `URL` already
 * lower-cases, punycodes and normalises IPv4 forms such as `0x7f.1`.
 *
 * @param url The URL.
 */
export function hostName(url: URL): string {
  return url.hostname.replace(/\.+$/, "");
}

/**
 * Special-use and local name suffixes: RFC 6761 (localhost, test, invalid,
 * example), RFC 6762 (local), RFC 8375 (home.arpa), ICANN (internal), and
 * names in common private use.
 */
const LOCAL_SUFFIXES = ["localhost", "local", "localdomain", "internal", "lan", "home.arpa", "test", "invalid", "example", "home", "corp", "intranet"];

/**
 * Returns whether a host is a public DNS name: not an IP literal, with at
 * least two labels, and not one of `LOCAL_SUFFIXES` or a subdomain of one.
 * A single label resolves through the local search domains or mDNS.
 *
 * @param host A host name as `hostName` gives it; IPv6 in brackets.
 */
export function isPublicName(host: string): boolean {
  if (host.startsWith("[") || isIP(host) !== 0 || !host.includes(".")) return false;
  return !LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}
