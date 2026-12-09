// Conversion of documents to markdown: HTML, PMC JATS XML and PDF.
import { Readability } from "@mozilla/readability";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DOMParser, parseHTML } from "linkedom";
import { MathMLToLaTeX } from "mathml-to-latex";
import TurndownService from "turndown";
import { runWithStdin } from "../../lib/run-with-stdin.ts";
// @ts-expect-error: the package has no types.
import { gfm } from "turndown-plugin-gfm";

const execFileAsync = promisify(execFile);

const turndown = new TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced", emDelimiter: "_" });
turndown.use(gfm);

/** Returns `html` as markdown, without trailing spaces or runs of blank lines. */
export const htmlFragmentToMarkdown = (html: string) =>
  turndown
    .turndown(html)
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/**
 * Returns whether the braces of TeX are balanced. Escaped braces (`\{`,
 * `\}`) are not counted.
 *
 * @param tex The TeX.
 *
 * @returns True when each `{` has a `}` after it and each `}` a `{` before it.
 */
function bracesBalanced(tex: string): boolean {
  let depth = 0;
  for (const brace of tex.replace(/\\[\s\S]/g, "").replace(/[^{}]/g, "")) {
    depth += brace === "{" ? 1 : -1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/**
 * Returns the TeX source that MediaWiki (Parsoid) stores for a formula, in
 * the `data-mw` attribute of the math element, else of the element with
 * the same `about` and type `mw:Extension/math`.
 *
 * @param math A `math` element.
 *
 * @returns The TeX; undefined when there is none.
 */
function mediaWikiTex(math: Element): string | undefined {
  const about = math.getAttribute("about");
  const holder = math.hasAttribute("data-mw") ? math : about ? math.ownerDocument.querySelector(`[typeof~="mw:Extension/math"][about="${about.replace(/"/g, '\\"')}"]`) : null;
  try {
    return JSON.parse(holder?.getAttribute("data-mw") ?? "null")?.body?.extsrc;
  } catch {
    return undefined;
  }
}

/**
 * Returns the LaTeX of a MathML `math` element: the TeX that the element
 * stores, else its conversion by mathml-to-latex. Stored TeX is, in this
 * order: an `application/x-tex` annotation, the `alttext` attribute, the
 * TeX source of MediaWiki (`mediaWikiTex`). An outer `{\displaystyle …}`
 * (MediaWiki) is removed.
 *
 * @param math The element, from an HTML or XML document; its names can have
 *             an `mml:` prefix.
 *
 * @returns The LaTeX on one line; undefined when there is none.
 */
function mathTex(math: Element): string | undefined {
  const stored =
    squash(math.querySelector('annotation[encoding="application/x-tex"], mml\\:annotation[encoding="application/x-tex"]')?.textContent) ||
    squash(math.getAttribute("alttext")) ||
    squash(mediaWikiTex(math));
  if (stored) {
    const inner = /^\{\\displaystyle\s*(.*)\}$/.exec(stored)?.[1];
    return inner !== undefined && bracesBalanced(inner) ? inner.trim() : stored;
  }
  try {
    return squash(MathMLToLaTeX.convert(math.outerHTML)) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Returns an HTML element that holds LaTeX as code.
 *
 * @param document The document of the element.
 * @param tex The LaTeX.
 * @param display Whether the math is display math.
 *
 * @returns `<code>`, or `<p><code>` for display math.
 */
function texElement(document: Document, tex: string, display: boolean): Element {
  const code = document.createElement("code");
  code.textContent = tex;
  if (!display) return code;
  const paragraph = document.createElement("p");
  paragraph.append(code);
  return paragraph;
}

/**
 * Replaces the math of an HTML document with code elements that hold its
 * LaTeX, in a paragraph of its own for display math; math without LaTeX
 * becomes its text. Handles MathJax 3 containers, MathJax 2 scripts of TeX
 * or MathML (their rendered output and preview are removed) and MathML
 * `math` elements.
 *
 * @param document The document, changed in place.
 */
function replaceMath(document: Document): void {
  const replace = (element: Element, math: Element, display: boolean) => {
    const tex = mathTex(math);
    element.replaceWith(tex === undefined ? document.createTextNode(squash(math.textContent)) : texElement(document, tex, display));
  };
  for (const container of document.querySelectorAll("mjx-container")) {
    const math = container.querySelector("mjx-assistive-mml math");
    if (math) replace(container, math, container.getAttribute("display") === "true");
  }
  for (const script of document.querySelectorAll('script[type^="math/tex"], script[type^="math/mml"]')) {
    // MathJax 2 renders into the element with id `<script id>-Frame`, in a
    // `.MathJax_Display` for display math, after a `.MathJax_Preview`.
    const frame = script.id ? document.getElementById(`${script.id}-Frame`) : null;
    (frame?.closest(".MathJax_Display") ?? frame)?.remove();
    if (script.previousElementSibling?.matches(".MathJax_Preview")) script.previousElementSibling.remove();
    const type = script.getAttribute("type")!;
    const display = /mode=display/.test(type);
    if (type.startsWith("math/tex")) {
      script.replaceWith(texElement(document, squash(script.textContent), display));
      continue;
    }
    const math = parseHTML(script.textContent ?? "").document.querySelector("math");
    if (math) replace(script, math, display || math.getAttribute("display") === "block");
  }
  for (const math of document.querySelectorAll("math")) replace(math, math, math.getAttribute("display") === "block");
}

/**
 * Returns the main content of an HTML page as markdown: the article that
 * Readability finds, else the whole body. A page with exactly one visible
 * `<main>` or `role="main"` element is read as that element only, because
 * it holds the dominant content (HTML Standard, the main element); this
 * also keeps Readability from picking a banner outside it. Math becomes its
 * LaTeX as code. Relative links and image sources become absolute. An image
 * with a `data:` URL, as in a saved page, becomes its alt text, else
 * `[image]`.
 *
 * @param html The page.
 * @param url The URL of the page, the base of relative URLs unless the page
 *            has a `<base>` element.
 *
 * @returns `title`, the `<title>`, else the first `<h1>`, else Readability's
 *          title, empty when there is none; `markdown`, the content.
 */
export function mainContentToMarkdown(html: string, url: string): { title: string; markdown: string } {
  const { document } = parseHTML(html);
  replaceMath(document as unknown as Document);
  const base = new URL(document.querySelector("base[href]")?.getAttribute("href") ?? "", url).href;
  for (const image of document.querySelectorAll("img[src]"))
    if (/^\s*data:/i.test(image.getAttribute("src")!)) image.replaceWith(document.createTextNode(image.getAttribute("alt")?.trim() || "[image]"));
  for (const [selector, attribute] of [["a[href]", "href"], ["img[src]", "src"]] as const)
    for (const element of document.querySelectorAll(selector)) {
      try {
        element.setAttribute(attribute, new URL(element.getAttribute(attribute) ?? "", base).href);
      } catch {}
    }
  const title = squash(document.title) || squash(document.querySelector("h1")?.textContent);
  const mains = document.querySelectorAll('main:not([hidden]), [role="main"]:not([hidden])');
  if (mains.length === 1 && document.body) document.body.replaceChildren(mains[0]);
  const body = document.body?.innerHTML ?? html;
  const article = new Readability(document as unknown as Document).parse();
  return { title: title || squash(article?.title), markdown: htmlFragmentToMarkdown(article?.content || body) };
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/** JATS elements with the same name in HTML. */
const PASS_THROUGH = new Set(["table", "thead", "tbody", "tfoot", "tr", "th", "td", "col", "colgroup", "sup", "sub"]);
/** JATS inline formatting elements, to HTML elements. */
const INLINE: Record<string, string> = { italic: "em", bold: "strong", monospace: "code", "sc": "span", underline: "span" };
/** JATS elements dropped. `label`, `caption` and `title` are written by `captionHtml` and the section headings. */
const SKIP = new Set(["label", "caption", "title", "graphic", "alternatives", "object-id", "permissions"]);

/** Returns the JATS children of `node` as HTML; section titles start at heading `level`. */
function jatsHtml(node: Node, level: number): string {
  return [...node.childNodes].map((child) => jatsNodeHtml(child, level)).join("");
}

/** Returns the caption of a figure or table as an HTML paragraph: bold label, then the caption text. */
function captionHtml(element: Element): string {
  const label = squash(element.querySelector(":scope > label")?.textContent);
  const caption = element.querySelector(":scope > caption");
  const text = caption ? [...caption.childNodes].map((c) => jatsNodeHtml(c, 6)).join(" ") : "";
  const parts = [label ? `<strong>${escapeHtml(label)}.</strong>` : "", text.replace(/<\/?p>/g, " ")].filter(Boolean);
  return parts.length ? `<p>${parts.join(" ")}</p>` : "";
}

/**
 * Returns a JATS formula as HTML: its LaTeX as inline code, else its text;
 * then its label (the equation number), if any. The LaTeX is its `tex-math`,
 * else the LaTeX of its first MathML `math`; either can be in `<alternatives>`.
 *
 * @param element A `disp-formula` or `inline-formula`.
 *
 * @returns The HTML.
 */
function formulaHtml(element: Element): string {
  const label = element.querySelector(":scope > label");
  const tex = element.querySelector("tex-math");
  // linkedom selectors do not take namespaces; JATS MathML has an `mml:` prefix or none.
  const math = element.querySelector("mml\\:math, math");
  const formula = tex ? squash(tex.textContent) : math ? mathTex(math) : undefined;
  const text = [...element.childNodes].filter((child) => child !== label).map((child) => child.textContent).join("");
  return [formula === undefined ? escapeHtml(squash(text)) : `<code>${escapeHtml(formula)}</code>`, escapeHtml(squash(label?.textContent))].filter(Boolean).join(" ");
}

/** Returns one JATS node as HTML. Section titles start at heading `level`; cross-references become `[text]`. */
function jatsNodeHtml(node: Node, level: number): string {
  if (node.nodeType === 3) return escapeHtml(node.textContent ?? "");
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  const name = element.localName;
  const children = () => jatsHtml(element, level);
  const heading = () => {
    const title = element.querySelector(":scope > title");
    return title ? `<h${Math.min(level, 6)}>${jatsHtml(title, level)}</h${Math.min(level, 6)}>` : "";
  };
  switch (name) {
    case "sec":
    case "app":
    case "ack":
    case "notes":
      return heading() + jatsHtml(element, level + 1);
    case "p":
      return `<p>${children()}</p>`;
    case "list":
      return element.getAttribute("list-type") === "order" ? `<ol>${children()}</ol>` : `<ul>${children()}</ul>`;
    case "list-item":
      return `<li>${children()}</li>`;
    case "xref":
      return `[${escapeHtml(squash(element.textContent))}]`;
    case "ext-link":
    case "uri":
      return `<a href="${escapeHtml(element.getAttribute("xlink:href") ?? element.textContent ?? "")}">${children()}</a>`;
    case "fig":
      return captionHtml(element);
    case "table-wrap":
      return captionHtml(element) + children();
    case "disp-formula":
      return `<p>${formulaHtml(element)}</p>`;
    case "inline-formula":
      return formulaHtml(element);
    case "ref-list":
      return `${heading()}<ol>${[...element.querySelectorAll("ref")].map((ref) => `<li>${escapeHtml(squash(ref.querySelector("mixed-citation, element-citation, citation")?.textContent ?? ref.textContent))}</li>`).join("")}</ol>`;
  }
  if (SKIP.has(name)) return "";
  if (PASS_THROUGH.has(name)) return `<${name}>${children()}</${name}>`;
  if (INLINE[name]) return `<${INLINE[name]}>${children()}</${INLINE[name]}>`;
  return children();
}

/** The identifiers of a journal article. */
export interface ArticleIds {
  pmcid?: string;
  pmid?: string;
  doi?: string;
}

/**
 * Returns a PMC article (JATS XML, as E-utilities returns it) as markdown:
 * title, authors, journal, year and identifiers, abstract, body and
 * references.
 *
 * @param xml The XML of one article.
 *
 * @returns `title`: the title as plain text.
 *          `markdown`: the article.
 *          `ids`: the PMCID, PMID and DOI in the XML, each when present.
 *          `manuscript`: whether the article is an author manuscript (it has a
 *          manuscript id).
 *          `hasBody`: whether the XML holds the full text. Some publishers allow
 *          only the front matter.
 */
export function jatsToMarkdown(xml: string): { title: string; markdown: string; ids: ArticleIds; manuscript: boolean; hasBody: boolean } {
  const document = new DOMParser().parseFromString(xml, "text/xml");
  const meta = document.querySelector("article-meta");
  const articleId = (type: string) => squash(meta?.querySelector(`article-id[pub-id-type="${type}"]`)?.textContent) || undefined;
  const ids: ArticleIds = {};
  for (const key of ["pmcid", "pmid", "doi"] as const) {
    const id = articleId(key);
    if (id) ids[key] = id;
  }
  const titleElement = meta?.querySelector("article-title");
  const title = squash(titleElement?.textContent);
  const authors = [...(meta?.querySelectorAll('contrib[contrib-type="author"]') ?? [])].map((contrib) => {
    const name = contrib.querySelector("name");
    return name ? squash(`${name.querySelector("given-names")?.textContent ?? ""} ${name.querySelector("surname")?.textContent ?? ""}`) : squash(contrib.querySelector("collab")?.textContent);
  });
  const journal = squash(document.querySelector("journal-meta journal-title")?.textContent);
  const year = squash(meta?.querySelector("pub-date year")?.textContent);
  const abstracts = [...(meta?.querySelectorAll("abstract") ?? [])].map((abstract) => {
    const type = abstract.getAttribute("abstract-type");
    return `<h2>${type ? `Abstract (${escapeHtml(type)})` : "Abstract"}</h2>${jatsHtml(abstract, 3)}`;
  });
  const body = document.querySelector("article > body");
  const back = document.querySelector("article > back");
  const html = [
    headerHtml(titleElement ? jatsHtml(titleElement, 1) : "", authors, [journal, year], ids),
    ...abstracts,
    body ? jatsHtml(body, 2) : "",
    back ? jatsHtml(back, 2) : "",
  ].join("");
  return {
    title,
    markdown: htmlFragmentToMarkdown(html),
    ids,
    manuscript: meta?.querySelector('article-id[pub-id-type="manuscript-id"], article-id[pub-id-type="manuscript"]') != null,
    hasBody: body != null,
  };
}

/** The HTML element of each inline markup element of PubMed XML (in `ArticleTitle` and `AbstractText`). */
const PUBMED_INLINE: Record<string, string> = { i: "em", b: "strong", u: "span", sup: "sup", sub: "sub" };

/**
 * Returns the content of a PubMed XML element as HTML.
 *
 * @param element An element that can hold inline markup, e.g. `ArticleTitle`.
 *
 * @returns The escaped text, with each inline markup element as its HTML
 *          element. Other elements give their text only.
 */
function pubmedHtml(element: Element): string {
  return [...element.childNodes]
    .map((child) => {
      if (child.nodeType === 3) return escapeHtml(child.textContent ?? "");
      if (child.nodeType !== 1) return "";
      const tag = PUBMED_INLINE[(child as Element).localName];
      const inner = pubmedHtml(child as Element);
      return tag ? `<${tag}>${inner}</${tag}>` : inner;
    })
    .join("");
}

/**
 * Returns the HTML of the header of an article: its title, then a paragraph
 * of its authors, then a paragraph of its source and identifiers.
 *
 * @param titleHtml The title as HTML.
 * @param authors The names of the authors.
 * @param source The parts of the source, such as journal and year; empty
 *               parts are left out.
 * @param ids The identifiers of the article.
 *
 * @returns The HTML; a paragraph without content is left out.
 */
function headerHtml(titleHtml: string, authors: string[], source: string[], ids: ArticleIds): string {
  const idText = [ids.pmid && `PMID ${ids.pmid}`, ids.pmcid && `PMCID ${ids.pmcid}`, ids.doi && `DOI ${ids.doi}`].filter(Boolean).join(", ");
  const sourceText = source.filter(Boolean).join(", ");
  return [
    `<h1>${titleHtml}</h1>`,
    authors.length ? `<p>${escapeHtml(authors.join(", "))}</p>` : "",
    sourceText || idText ? `<p>${escapeHtml([sourceText, idText].filter(Boolean).join(". "))}</p>` : "",
  ].join("");
}

/**
 * Returns a PubMed record (PubMed XML, as E-utilities returns it) as
 * markdown: title, authors, source, year and identifiers, then the
 * abstract, each labelled part of a structured abstract as a paragraph
 * that starts with its label as PubMed gives it. A record without abstract
 * gets a sentence that says so. The record can be of a journal article or
 * of a book or book chapter (NCBI Bookshelf); the source of a chapter is its
 * book.
 *
 * @param xml The XML of a `PubmedArticleSet` with one record.
 *
 * @returns `title`: the title as plain text.
 *          `markdown`: the record.
 *          `ids`: the PMID, PMCID and DOI of the article, each when present.
 *          Undefined when the XML holds no record.
 */
export function pubmedToMarkdown(xml: string): { title: string; markdown: string; ids: ArticleIds } | undefined {
  const document = new DOMParser().parseFromString(xml, "text/xml");
  const record = document.querySelector("PubmedArticle, PubmedBookArticle");
  if (!record) return undefined;
  const book = record.localName === "PubmedBookArticle";
  const item = record.querySelector(book ? "BookDocument" : "MedlineCitation > Article");
  const ids: ArticleIds = {};
  for (const [key, type] of [["pmid", "pubmed"], ["pmcid", "pmc"], ["doi", "doi"]] as const) {
    const id = squash(record.querySelector(`:is(PubmedData, PubmedBookData) > ArticleIdList > ArticleId[IdType="${type}"]`)?.textContent);
    if (id) ids[key] = id;
  }
  ids.pmid ??= squash(record.querySelector(":is(MedlineCitation, BookDocument) > PMID")?.textContent) || undefined;
  const bookTitle = item?.querySelector("Book > BookTitle");
  const chapterTitle = item?.querySelector(":scope > ArticleTitle");
  const titleElement = book ? (chapterTitle ?? bookTitle) : chapterTitle;
  // A book record also lists the editors of the book (Type="editors").
  const authors = [...(item?.querySelectorAll(book ? 'AuthorList[Type="authors"] > Author' : "AuthorList > Author") ?? [])].map((author) =>
    squash(author.querySelector("CollectiveName")?.textContent ?? `${author.querySelector("ForeName")?.textContent ?? ""} ${author.querySelector("LastName")?.textContent ?? ""}`),
  );
  const source = squash((book ? (chapterTitle ? bookTitle : undefined) : item?.querySelector("Journal > Title"))?.textContent);
  const date = item?.querySelector(book ? "Book > PubDate" : "Journal PubDate");
  const year = squash(date?.querySelector("Year")?.textContent) || (date?.querySelector("MedlineDate")?.textContent?.match(/\d{4}/)?.[0] ?? "");
  const parts = [...(item?.querySelectorAll("Abstract > AbstractText") ?? [])].map((part) => {
    const label = squash(part.getAttribute("Label"));
    return `<p>${label ? `<strong>${escapeHtml(label)}.</strong> ` : ""}${pubmedHtml(part)}</p>`;
  });
  const html = [
    headerHtml(titleElement ? pubmedHtml(titleElement) : "", authors, [source, year], ids),
    "<h2>Abstract</h2>",
    ...(parts.length ? parts : ["<p>PubMed has no abstract of this article.</p>"]),
  ].join("");
  return { title: squash(titleElement?.textContent), markdown: htmlFragmentToMarkdown(html), ids };
}

/** An image file of a converted document. */
export interface ImageFile {
  /** The file name. */
  name: string;
  body: Uint8Array;
}

/**
 * Returns a PDF as markdown, by pymupdf4llm (pdf.py): tables, headings, and
 * an image of each equation and figure. The text that pymupdf4llm reads from
 * an equation or figure follows its image, labelled as possibly wrong. A page
 * without a text layer that holds an image (a scanned page) is given as an
 * image of the page.
 *
 * @param pdf The PDF file contents.
 * @param signal Stops pdf.py.
 *
 * @returns `title`, from the PDF metadata, empty when it has none;
 *          `markdown`, each page after a line `<!-- page N -->` (N, the
 *          1-based page number), each image linked as `images/<name>`;
 *          `images`, the PNG files; `imagePages`, the 1-based numbers of the
 *          pages given as page images.
 *
 * @throws {Error} pdf.py fails, or `signal` aborts.
 */
export async function pdfToMarkdown(pdf: Uint8Array, signal?: AbortSignal): Promise<{ title: string; markdown: string; images: ImageFile[]; imagePages: number[] }> {
  const dir = await mkdtemp(join(tmpdir(), "pi-documents-pdf-"));
  try {
    const stdout = await runWithStdin(join(import.meta.dirname, "pdf.py"), [], pdf, { cwd: dir, signal });
    const read: { title: string; markdown: string; imagePages: number[] } = JSON.parse(stdout);
    const imageDir = join(dir, "images");
    const names = await readdir(imageDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const images = await Promise.all(names.map(async (name) => ({ name, body: new Uint8Array(await readFile(join(imageDir, name))) })));
    return { ...read, images };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Returns the text of a PDF, by poppler's `pdftotext` and `pdfinfo`.
 *
 * @param pdf The PDF file contents.
 * @param signal Stops `pdftotext` and `pdfinfo`.
 *
 * @returns The title from the PDF metadata (empty when it has none or `pdfinfo`
 *          fails) and the text, each page after a line `<!-- page N -->` (N, the
 *          1-based page number).
 *
 * @throws {Error} `pdftotext` is missing or fails, or `signal` aborts.
 */
export async function pdfToText(pdf: Uint8Array, signal?: AbortSignal): Promise<{ title: string; text: string }> {
  const dir = await mkdtemp(join(tmpdir(), "pi-documents-pdf-"));
  try {
    const file = join(dir, "in.pdf");
    await writeFile(file, pdf);
    const [{ stdout: text }, info] = await Promise.all([
      execFileAsync("pdftotext", ["-enc", "UTF-8", file, "-"], { maxBuffer: 256 * 1024 * 1024, signal }),
      execFileAsync("pdfinfo", [file], { signal }).catch(() => ({ stdout: "" })),
    ]);
    // pdftotext ends every page with a form feed.
    const pages = text.split("\f");
    if (!pages.at(-1)?.trim()) pages.pop();
    const marked = pages.map((page, i) => `<!-- page ${i + 1} -->\n${page.trim()}`).join("\n\n");
    return { title: squash(info.stdout.match(/^Title:[ \t]*(.*)$/m)?.[1]), text: marked };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
