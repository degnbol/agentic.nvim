// Comparison of the texts of one paper, such as its PDF and its HTML or JATS
// markdown: their body sections, and whether a PDF text can be compared.
import { landmark, linesOutsideCode } from "../../lib/markdown-lines.ts";

/**
 * Matches a front- or back-matter heading without its section number, in
 * the form of `words`: by its start, or anywhere for the phrases of the
 * second group. These sections hold no body text.
 */
const FRONT_BACK =
  /^(abstract|summary|highlights|graphical abstract|keywords|significance|abbreviations|references|acknowledg|funding|author|competing interests|conflicts? of interest|declaration|credit authorship|data availability|supplementary|supporting information|associated content|appendix|cited by)|\b(competing interests?|conflicts? of interest|author contributions?)\b/;

/** Returns text as its words, lower case, NFKC-normalised, separated by one space. */
const words = (text: string) => (text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");

/** Returns a heading without markdown links (their text is kept) and without a leading section number such as `2.1`, `3.` or `IV.`. */
const headingText = (heading: string) => heading.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^(\d+(\.\d+)*\.?|[IVX]+\.)\s+/, "");

/**
 * Returns the body-section headings of markdown, outside fenced code. The
 * first heading, when it is of level 1, is the title. Front and back matter
 * headings (see FRONT_BACK) and the headings below them do not count.
 *
 * @returns Each heading as `landmark` gives it, and its words without
 *          section number (see `words`), in the order of `markdown`.
 */
export function bodySections(markdown: string): { heading: string; key: string }[] {
  const sections: { heading: string; key: string }[] = [];
  let skipBelow = Infinity;
  for (const [i, { text: line }] of linesOutsideCode(markdown.split("\n")).filter(({ text: line }) => /^#{1,6} /.test(line)).entries()) {
    const level = line.match(/^#+/)![0].length;
    const heading = landmark(line)!;
    const key = words(headingText(heading));
    if (level <= skipBelow) skipBelow = Infinity;
    if ((i === 0 && level === 1) || level > skipBelow) continue;
    if (FRONT_BACK.test(key)) skipBelow = level;
    else if (key) sections.push({ heading, key });
  }
  return sections;
}

/**
 * Returns the body-section headings of markdown (see `bodySections`) that
 * occur in a text: their words, without section number, occur as whole
 * words in the text, ignoring case and markup. A word broken by a hyphen
 * at a line end in the text is joined.
 *
 * @param markdown The markdown whose headings are looked up.
 * @param text The text searched, such as the markdown of a PDF.
 *
 * @returns The headings that occur, as `landmark` gives them, once each, in
 *          the order of `markdown`.
 */
export function sharedSections(markdown: string, text: string): string[] {
  const searched = ` ${words(text.replace(/(\p{L})-[ \t]*\n\s*(\p{L})/gu, "$1$2"))} `;
  return [...new Set(bodySections(markdown).filter(({ key }) => searched.includes(` ${key} `)).map(({ heading }) => heading))];
}

/**
 * Returns whether markdown has letters outside image links (their alt text
 * included) and HTML comments, such as the page markers of a PDF.
 */
export const hasLetters = (markdown: string) => /\p{L}/u.test(markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/<!--[\s\S]*?-->/g, ""));
