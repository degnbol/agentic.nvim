// The URLs that a line of markdown mentions, grouped by mention.

/** A markdown link: its text and its URL. */
const LINK_PATTERN = /\[([^\]]*)\]\(([^)\s]+)\)/g;

/**
 * Returns the pattern of a URL: one with an `http` or `https` scheme, or
 * one that starts with one of `starts`, optionally after `www.`, and then
 * `/`, that no word character, `.`, `/` or `-` comes before. It ends at
 * whitespace, `)`, `[`, `]`, `>`, `<`, `*`, `}`, or a straight or curly
 * quote.
 *
 * @param starts The starts of a URL written without a scheme.
 */
function urlPattern(starts: string[]): RegExp {
  const bare = starts.length ? `|(?<![\\w./-])(?=(?:www\\.)?(?:${starts.map(RegExp.escape).join("|")})\\/)` : "";
  return new RegExp(`(?:https?:\\/\\/${bare})[^\\s)\\[\\]><*}"'‘’“”]+`, "gi");
}

/**
 * Returns the URLs of a line of markdown, grouped by mention: a markdown
 * link is one mention, of the URLs in its text and its URL; every other
 * URL is a mention on its own. Backslash escapes are removed first.
 * Trailing `.,;:` is not part of a URL. In order of appearance.
 *
 * @param line A line of markdown.
 * @param schemelessStarts The starts of a URL written without a scheme: host
 *                        names such as `github.com`, or DOI prefixes such as
 *                        `10.5281`. Each is followed by `/`.
 *
 * @returns The URLs as written: one without a scheme has none.
 */
export function urlMentions(line: string, schemelessStarts: string[]): string[][] {
  const pattern = urlPattern(schemelessStarts);
  const urlsIn = (text: string) => [...text.matchAll(pattern)].map(([url]) => url.replace(/[.,;:]+$/, ""));
  const text = line.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  const mentions: string[][] = [];
  let end = 0;
  for (const link of text.matchAll(LINK_PATTERN)) {
    mentions.push(...urlsIn(text.slice(end, link.index)).map((url) => [url]), [...urlsIn(link[1]), link[2]]);
    end = link.index + link[0].length;
  }
  mentions.push(...urlsIn(text.slice(end)).map((url) => [url]));
  return mentions;
}
