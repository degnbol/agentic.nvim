import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mainContentToMarkdown, jatsToMarkdown, pdfToText } from "./markdown.ts";

/** Returns a PDF with one page of text for each item of `pages`, without a cross-reference table (poppler rebuilds it). */
function minimalPdf(pages: string[]): Uint8Array {
  const objects = pages.map((text, i) => {
    const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
    const n = 4 + 2 * i;
    return `${n} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources<</Font<</F1 3 0 R>>>>/Contents ${n + 1} 0 R>>endobj\n${n + 1} 0 obj<</Length ${stream.length}>>stream\n${stream}\nendstream endobj\n`;
  });
  const kids = pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ");
  return new TextEncoder().encode(
    `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[${kids}]/Count ${pages.length}>>endobj\n3 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n${objects.join("")}trailer<</Root 1 0 R>>\n%%EOF\n`,
  );
}

test("pdfToText: a marker before each page, none after the last", async () => {
  const { text } = await pdfToText(minimalPdf(["First page", "Second page"]));
  assert.equal(text, "<!-- page 1 -->\nFirst page\n\n<!-- page 2 -->\nSecond page");
});

describe("mainContentToMarkdown", () => {
  const html = `<!doctype html><html><head><title>Page title | Site</title></head><body>
        <nav><a href="/">Home</a> <a href="/about">About</a></nav>
        <article><h1>Heading</h1>
        <p>First paragraph with a <a href="../rel/link">relative link</a> and <em>emphasis</em>. ${"Filler text to make this the main content. ".repeat(20)}</p>
        <p>Second paragraph. ${"More filler text for the readability score. ".repeat(20)}</p>
        <table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
        </article><footer>Copyright</footer></body></html>`;
  const { title, markdown } = mainContentToMarkdown(html, "https://example.com/dir/page");

  test("title of the document", () => assert.equal(title, "Page title | Site"));
  test("links absolute to the page URL", () => assert.match(markdown, /\[relative link\]\(https:\/\/example\.com\/rel\/link\)/));
  test("inline formatting kept", () => assert.match(markdown, /_emphasis_/));
  test("tables as GFM tables", () => assert.match(markdown, /\| A \| B \|\n\| --- \| --- \|\n\| 1 \| 2 \|/));
  test("navigation and footer dropped", () => assert.doesNotMatch(markdown, /About|Copyright/));

  test("a <base> element sets the base of relative links", () => {
    const page = `<html><head><base href="//en.wikipedia.org/wiki/"></head><body><p><a href="./Protein">Protein</a></p></body></html>`;
    assert.match(mainContentToMarkdown(page, "https://en.wikipedia.org/api/rest_v1/page/html/X").markdown, /\(https:\/\/en\.wikipedia\.org\/wiki\/Protein\)/);
  });

  test("content outside the one <main> is dropped", () => {
    // Readability alone deletes the `has-header` wrapper as an unlikely candidate and returns the cookie banner.
    const page = `<html><body>
            <div role="region"><h2>Cookie preferences</h2><p>${"We use cookies to improve the site, and so do partners. ".repeat(6)}</p><p>${"Choose Accept, Decline or Customize. ".repeat(8)}</p></div>
            <main><div class="layout has-header"><div><h1>Topic</h1><p>${"The main text of the page, which is short. ".repeat(8)}</p><p>${"More text of the page, also short. ".repeat(12)}</p></div></div></main>
            </body></html>`;
    const { markdown: main } = mainContentToMarkdown(page, "https://example.com/");
    assert.match(main, /The main text of the page/);
    assert.doesNotMatch(main, /cookies/);
  });

  test("a page Readability cannot parse keeps its body", () => {
    const { markdown: short } = mainContentToMarkdown("<html><body><p>Short <b>text</b>.</p></body></html>", "https://example.com/");
    assert.equal(short, "Short **text**.");
  });
});

describe("jatsToMarkdown", () => {
  const xml = `<?xml version="1.0"?><pmc-articleset><article><front><journal-meta><journal-title-group><journal-title>Nature</journal-title></journal-title-group></journal-meta>
        <article-meta><article-id pub-id-type="pmcid">PMC7612213</article-id><article-id pub-id-type="pmid">34282049</article-id><article-id pub-id-type="doi">10.1126/science.abj8754</article-id><article-id pub-id-type="manuscript-id">EMS140725</article-id>
        <title-group><article-title>Accurate <italic>prediction</italic> of structures</article-title></title-group>
        <contrib-group><contrib contrib-type="author"><name><surname>Baek</surname><given-names>Minkyung</given-names></name></contrib><contrib contrib-type="author"><name><surname>Baker</surname><given-names>David</given-names></name></contrib></contrib-group>
        <pub-date pub-type="epub"><year>2021</year></pub-date>
        <abstract><p>Abstract text.</p></abstract></article-meta></front>
        <body><sec><title>Introduction</title><p>Intro <bold>bold</bold> text <xref ref-type="bibr" rid="R1">1</xref>.</p>
          <sec><title>Detail</title><p>Nested.</p><list list-type="bullet"><list-item><p>Item one</p></list-item></list></sec></sec>
          <fig id="F1"><label>Figure 1</label><caption><p>Fig caption.</p></caption></fig>
          <table-wrap><label>Table 1</label><caption><p>Tab caption.</p></caption><table><thead><tr><th>X</th></tr></thead><tbody><tr><td>9</td></tr></tbody></table></table-wrap>
        </body>
        <back><notes notes-type="data-availability"><title>Code availability</title><p>Code is public.</p></notes><ref-list><title>References</title><ref id="R1"><mixed-citation>Jumper J. AlphaFold. Nature. 2021.</mixed-citation></ref></ref-list></back></article></pmc-articleset>`;
  const result = jatsToMarkdown(xml);

  test("identifiers", () => assert.deepEqual(result.ids, { pmcid: "PMC7612213", pmid: "34282049", doi: "10.1126/science.abj8754" }));
  test("a manuscript id marks an author manuscript", () => assert.equal(result.manuscript, true));
  test("body present", () => assert.equal(result.hasBody, true));
  test("title with inline markup", () => assert.equal(result.title, "Accurate prediction of structures"));
  test("document", () =>
    assert.equal(
      result.markdown,
      [
        "# Accurate _prediction_ of structures",
        "",
        "Minkyung Baek, David Baker",
        "",
        "Nature, 2021. PMID 34282049, PMCID PMC7612213, DOI 10.1126/science.abj8754",
        "",
        "## Abstract",
        "",
        "Abstract text.",
        "",
        "## Introduction",
        "",
        "Intro **bold** text \\[1\\].",
        "",
        "### Detail",
        "",
        "Nested.",
        "",
        "-   Item one",
        "",
        "**Figure 1.** Fig caption.",
        "",
        "**Table 1.** Tab caption.",
        "",
        "| X |",
        "| --- |",
        "| 9 |",
        "",
        "## Code availability",
        "",
        "Code is public.",
        "",
        "## References",
        "",
        "1.  Jumper J. AlphaFold. Nature. 2021.",
      ].join("\n"),
    ));

  test("a published article without body", () => {
    const bare = jatsToMarkdown('<article><front><article-meta><article-id pub-id-type="pmcid">PMC1</article-id><title-group><article-title>T</article-title></title-group></article-meta></front></article>');
    assert.equal(bare.manuscript, false);
    assert.equal(bare.hasBody, false);
  });
});
