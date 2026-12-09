import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, test } from "node:test";
import { jatsToMarkdown, mainContentToMarkdown, pdfToMarkdown, pdfToText, pubmedToMarkdown } from "./markdown.ts";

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

describe("pdfToMarkdown", () => {
  // Page 1: a heading, an equation and a table; page 2: an image without a text layer.
  const pdf = new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", "paper.pdf")));
  let read: Awaited<ReturnType<typeof pdfToMarkdown>>;
  before(async () => {
    read = await pdfToMarkdown(pdf);
  });

  test("title from the PDF metadata", () => assert.equal(read.title, "Rate constants of two variants"));
  test("a marker before each page", () => assert.match(read.markdown, /^<!-- page 1 -->\n[\s\S]*\n\n<!-- page 2 -->\n/));
  test("a heading", () => assert.match(read.markdown, /^# \*\*Rate constants\*\*$/m));
  test("a table with its rows", () => assert.match(read.markdown, /^\|Wild type\|1\.2e9\|52\.1\|\n\|Mutant\|3\.4e8\|47\.9\|$/m));
  test("each image link names a returned PNG", () => {
    const linked = [...read.markdown.matchAll(/\]\(images\/([^)]+)\)/g)].map((match) => match[1]);
    assert.deepEqual(linked.toSorted(), read.images.map((image) => image.name).toSorted());
    for (const image of read.images) assert.deepEqual([...image.body.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  });
  test("the text of an equation follows its image, labelled", () =>
    assert.match(read.markdown, /!\[\]\(images\/page-0001-\d\d\.png\)\n\n> Text read from the equation image above; symbols can be wrong:\n> k = A exp\(-Ea \/ R T\) \(1\)\n/));
  test("a page without a text layer is a page image after its marker", () => {
    assert.deepEqual(read.imagePages, [2]);
    assert.match(read.markdown, /\n<!-- page 2 -->\n!\[Page 2: image only, no text layer\]\(images\/page-0002\.png\)$/);
  });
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

  test("an image with a data: URL gives its alt text, else [image]", () => {
    const page = `<html><body><article><p>${"Text of the article. ".repeat(30)}<img src="data:image/png;base64,${"A".repeat(5000)}" alt="E = mc2"> and <img src="data:image/gif;base64,R0lG"> and <img src="/fig.png" alt="Figure"></p></article></body></html>`;
    const read = mainContentToMarkdown(page, "https://example.com/").markdown;
    assert.match(read, /E = mc2 and \\\[image\\\] and !\[Figure\]\(https:\/\/example\.com\/fig\.png\)$/);
    assert.doesNotMatch(read, /data:/);
  });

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

  describe("math becomes LaTeX in code", () => {
    const read = (content: string) => mainContentToMarkdown(`<html><body><p>Before ${content} after.</p></body></html>`, "https://example.com/").markdown;

    test("a math element gives its alttext (arXiv, LaTeXML)", () =>
      assert.equal(read('<math alttext="k_{1}" display="inline"><msub><mi>k</mi><mn>1</mn></msub></math>'), "Before `k_{1}` after."));
    test("a math element without stored TeX is converted", () =>
      assert.equal(read("<math><mfrac><mi>a</mi><mi>b</mi></mfrac></math>"), "Before `\\frac{a}{b}` after."));
    test("a MediaWiki math element gives the TeX source in data-mw", () =>
      assert.equal(read(`<math class="mwe-math-element" data-mw='{"name":"math","attrs":{},"body":{"extsrc":"E=mc^2"}}'><mi>E</mi></math>`), "Before `E=mc^2` after."));
    test("a MediaWiki math element gives the TeX source in data-mw of the element with its about", () =>
      assert.equal(
        read(`<span typeof="mw:Extension/math" about="#mwt1" data-mw='{"name":"math","attrs":{"qid":"Q1"},"body":{"extsrc":"E=mc^2"}}'></span><math about="#mwt1"><mi>E</mi></math>`),
        "Before `E=mc^2` after.",
      ));
    test("an outer {\\displaystyle} is removed", () => assert.equal(read('<math alttext="{\\displaystyle x^{2}}"><mi>x</mi></math>'), "Before `x^{2}` after."));
    test("{\\displaystyle} is kept when it does not wrap the whole formula", () =>
      assert.equal(read('<math alttext="{\\displaystyle a}+{b}"><mi>a</mi></math>'), "Before `{\\displaystyle a}+{b}` after."));
    test("a TeX annotation comes before alttext; an empty alttext is skipped", () => {
      const semantics = '<semantics><mi>x</mi><annotation encoding="application/x-tex">x_a</annotation></semantics>';
      assert.equal(read(`<math alttext="x sub a">${semantics}</math>`), "Before `x_a` after.");
      assert.equal(read(`<math alttext=""><mi>x</mi></math>`), "Before `x` after.");
    });
    test("math without LaTeX gives its text", () => assert.equal(read("<math><bogus>w</bogus></math>"), "Before w after."));
    test("display math is a paragraph", () =>
      assert.equal(read('<math display="block" alttext="x=1"><mi>x</mi></math>'), "Before\n\n`x=1`\n\nafter."));
    test("a MathJax 3 container gives its assistive MathML, not its rendered output", () =>
      assert.equal(
        read('<mjx-container class="MathJax" jax="CHTML"><mjx-math aria-hidden="true"><mjx-mo><mjx-c class="mjx-c2264"></mjx-c></mjx-mo></mjx-math><mjx-assistive-mml display="inline"><math><mo>≤</mo></math></mjx-assistive-mml></mjx-container>'),
        "Before `\\leq` after.",
      ));
    test("a MathJax 2 script gives its TeX; the rendered output and preview are removed", () =>
      assert.equal(
        read('<span class="MathJax_Preview" style="display:none"></span><span class="MathJax" id="MathJax-Element-1-Frame"><nobr><span class="math">x2</span></nobr></span><script type="math/tex" id="MathJax-Element-1">x^2</script>'),
        "Before `x^2` after.",
      ));
    test("a MathJax 2 display script is a paragraph", () =>
      assert.equal(
        read('<div class="MathJax_Display"><span class="MathJax" id="MathJax-Element-2-Frame">y</span></div><script type="math/tex; mode=display" id="MathJax-Element-2">y</script>'),
        "Before\n\n`y`\n\nafter.",
      ));
    test("a MathJax 2 MathML script gives its LaTeX", () =>
      assert.equal(
        read('<span class="MathJax" id="MathJax-Element-3-Frame">ab</span><script type="math/mml" id="MathJax-Element-3"><math display="block"><mfrac><mi>a</mi><mi>b</mi></mfrac></math></script>'),
        "Before\n\n`\\frac{a}{b}`\n\nafter.",
      ));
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

  describe("formulas", () => {
    const read = (formula: string) =>
      jatsToMarkdown(`<article xmlns:mml="http://www.w3.org/1998/Math/MathML"><body><p>Rate ${formula} here.</p></body></article>`).markdown;
    const mathml = '<mml:math id="m1"><mml:msub><mml:mi>k</mml:mi><mml:mn>1</mml:mn></mml:msub><mml:mo>=</mml:mo><mml:mfrac><mml:mi>a</mml:mi><mml:mi>b</mml:mi></mml:mfrac></mml:math>';

    test("tex-math as code", () => assert.equal(read("<inline-formula><tex-math>k_1</tex-math></inline-formula>"), "Rate `k_1` here."));
    test("MathML in <alternatives> as LaTeX, with the label (PLOS, PMC)", () =>
      assert.equal(read(`<disp-formula id="e1"><label>(3a)</label><alternatives><graphic xlink:href="e1.tif"/>${mathml}</alternatives></disp-formula>`), "Rate\n\n`k_{1} = \\frac{a}{b}` (3a)\n\nhere."));
    test("the TeX annotation of MathML", () =>
      assert.equal(
        read('<inline-formula><mml:math><mml:semantics><mml:mi>x</mml:mi><mml:annotation encoding="application/x-tex">x_{\\rm a}</mml:annotation></mml:semantics></mml:math></inline-formula>'),
        "Rate `x_{\\rm a}` here.",
      ));
    test("tex-math keeps the label", () => assert.equal(read("<disp-formula><label>(2)</label><tex-math>y</tex-math></disp-formula>"), "Rate\n\n`y` (2)\n\nhere."));
    test("a formula without TeX or MathML gives its text and label", () =>
      assert.equal(read("<disp-formula><label>(4)</label>a + b</disp-formula>"), "Rate\n\na + b (4)\n\nhere."));
    test("MathML that converts to nothing gives its text", () =>
      assert.equal(read("<inline-formula><mml:math><mml:bogus>w</mml:bogus></mml:math></inline-formula>"), "Rate w here."));
  });

  test("a published article without body", () => {
    const bare = jatsToMarkdown('<article><front><article-meta><article-id pub-id-type="pmcid">PMC1</article-id><title-group><article-title>T</article-title></title-group></article-meta></front></article>');
    assert.equal(bare.manuscript, false);
    assert.equal(bare.hasBody, false);
  });
});

describe("pubmedToMarkdown", () => {
  const set = (record: string) => `<?xml version="1.0" ?><PubmedArticleSet>${record}</PubmedArticleSet>`;
  const article = (abstract: string, pubDate = "<Year>2020</Year><Month>Apr</Month>") =>
    set(`<PubmedArticle><MedlineCitation><PMID Version="1">32109013</PMID><Article><Journal><JournalIssue><PubDate>${pubDate}</PubDate></JournalIssue><Title>The New England journal of medicine</Title></Journal>
      <ArticleTitle>Clinical <i>Characteristics</i> of Coronavirus Disease 2019 in China.</ArticleTitle>${abstract}
      <AuthorList><Author><LastName>Guan</LastName><ForeName>Wei-Jie</ForeName></Author><Author><CollectiveName>China Medical Treatment Expert Group</CollectiveName></Author></AuthorList></Article></MedlineCitation>
      <PubmedData><ArticleIdList><ArticleId IdType="pubmed">32109013</ArticleId><ArticleId IdType="pmc">PMC7092819</ArticleId><ArticleId IdType="doi">10.1056/NEJMoa2002032</ArticleId></ArticleIdList>
      <ReferenceList><Reference><Citation>Huang C. Clinical features.</Citation><ArticleIdList><ArticleId IdType="doi">10.1016/other</ArticleId><ArticleId IdType="pmc">PMC1</ArticleId></ArticleIdList></Reference></ReferenceList></PubmedData></PubmedArticle>`);
  const structured = `<Abstract><AbstractText Label="BACKGROUND" NlmCategory="BACKGROUND">Data were needed.</AbstractText><AbstractText Label="HIV TESTING">We extracted <sup>1</sup> data.</AbstractText><CopyrightInformation>Copyright © 2020.</CopyrightInformation></Abstract>`;
  /** A record of NCBI Bookshelf, in the shape of GeneReviews (PMID 20301295): the book lists editors; a chapter has its own title and authors. */
  const book = (chapter: string) =>
    set(`<PubmedBookArticle><BookDocument><PMID Version="1">20301295</PMID><Book><BookTitle book="gene">GeneReviews<sup>®</sup></BookTitle><PubDate><Year>1993</Year></PubDate>
      <AuthorList Type="editors"><Author><LastName>Adam</LastName><ForeName>Margaret P</ForeName></Author></AuthorList></Book>${chapter}
      <Abstract><AbstractText>A <i>resource</i>.</AbstractText></Abstract></BookDocument><PubmedBookData><ArticleIdList><ArticleId IdType="pubmed">20301295</ArticleId></ArticleIdList></PubmedBookData></PubmedBookArticle>`);

  test("an article: title, authors, journal, identifiers and a structured abstract", () => {
    const result = pubmedToMarkdown(article(structured));
    assert.equal(result?.title, "Clinical Characteristics of Coronavirus Disease 2019 in China.");
    assert.deepEqual(result?.ids, { pmid: "32109013", pmcid: "PMC7092819", doi: "10.1056/NEJMoa2002032" });
    assert.equal(
      result?.markdown,
      [
        "# Clinical _Characteristics_ of Coronavirus Disease 2019 in China.",
        "",
        "Wei-Jie Guan, China Medical Treatment Expert Group",
        "",
        "The New England journal of medicine, 2020. PMID 32109013, PMCID PMC7092819, DOI 10.1056/NEJMoa2002032",
        "",
        "## Abstract",
        "",
        "**BACKGROUND.** Data were needed.",
        "",
        "**HIV TESTING.** We extracted 1 data.",
      ].join("\n"),
    );
  });

  test("a MedlineDate gives its year", () => {
    assert.match(pubmedToMarkdown(article(structured, "<MedlineDate>Winter 1998-1999</MedlineDate>"))?.markdown ?? "", /\nThe New England journal of medicine, 1998\. /);
  });

  test("a record without abstract says so", () => {
    assert.match(pubmedToMarkdown(article(""))?.markdown ?? "", /\n\nPubMed has no abstract of this article\.$/);
  });

  test("a book: its title, no editors as authors, its abstract", () => {
    const result = pubmedToMarkdown(book(""));
    assert.equal(result?.title, "GeneReviews®");
    assert.deepEqual(result?.ids, { pmid: "20301295" });
    assert.equal(result?.markdown, ["# GeneReviews®", "", "1993\\. PMID 20301295", "", "## Abstract", "", "A _resource_."].join("\n"));
  });

  test("a book chapter: its title and authors; the book is its source", () => {
    const result = pubmedToMarkdown(book(`<ArticleTitle>Alpha</ArticleTitle><AuthorList Type="authors"><Author><LastName>Smith</LastName><ForeName>Jo</ForeName></Author></AuthorList>`));
    assert.equal(result?.title, "Alpha");
    assert.match(result?.markdown ?? "", /^# Alpha\n\nJo Smith\n\nGeneReviews®, 1993\. PMID 20301295\n/);
  });

  test("no record", () => {
    assert.equal(pubmedToMarkdown(set("")), undefined);
  });
});
