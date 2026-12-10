import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { homedir } from "node:os";
import { arxivHtml, arxivId, classify, copiesFromOpenAlex, copiesFromUnpaywall, copyLabel, doiUrl, isDoi, isSupplementUrl, pageCopy, pageDoi, pdfLink, rankCopies, urlDoi } from "./papers.ts";

describe("isDoi", () => {
  const cases: [string, boolean][] = [
    ["10.1038/s41586-021-03819-2", true],
    ["10.1002/(SICI)1097-0258(19980430)17:8", true],
    ["10.1000/x.y/..z", true],
    ["10.1000/x?urlappend=y", false],
    ["10.1000/x#y", false],
    ["10.1000/../../x", false],
    ["10.1000/x/.", false],
    ["10.1000/x y", false],
    ["10.1000/x\uD800", false],
    ["11.1/x", false],
  ];
  for (const [text, expected] of cases) test(text, () => assert.equal(isDoi(text), expected));
});

test("doiUrl encodes each segment of the DOI", () => {
  assert.equal(doiUrl("10.1002/(SICI)1097:8<1>%2e"), "https://doi.org/10.1002/(SICI)1097%3A8%3C1%3E%252e");
});

describe("classify", () => {
  const cases: [string, ReturnType<typeof classify>][] = [
    ["10.1038/s41586-021-03819-2", { kind: "doi", doi: "10.1038/s41586-021-03819-2" }],
    ["doi:10.1126/science.abj8754", { kind: "doi", doi: "10.1126/science.abj8754" }],
    ["https://doi.org/10.1002/(SICI)1097-0258%2819980430%2917:8", { kind: "doi", doi: "10.1002/(SICI)1097-0258(19980430)17:8" }],
    ["https://dx.doi.org/10.1000/x", { kind: "doi", doi: "10.1000/x" }],
    ["34265844", { kind: "pmid", pmid: "34265844" }],
    ["PMID: 34265844", { kind: "pmid", pmid: "34265844" }],
    ["https://pubmed.ncbi.nlm.nih.gov/34265844/", { kind: "pmid", pmid: "34265844" }],
    ["PMC8371605", { kind: "pmcid", pmcid: "PMC8371605" }],
    ["https://pmc.ncbi.nlm.nih.gov/articles/PMC8371605/", { kind: "pmcid", pmcid: "PMC8371605" }],
    ["https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8371605/", { kind: "pmcid", pmcid: "PMC8371605" }],
    ["https://europepmc.org/article/PMC/PMC8371605", { kind: "pmcid", pmcid: "PMC8371605" }],
    ["https://en.wikipedia.org/wiki/Protein_folding#History", { kind: "wikipedia", lang: "en", title: "Protein_folding" }],
    ["https://de.m.wikipedia.org/wiki/Faltung%20(Protein)", { kind: "wikipedia", lang: "de", title: "Faltung_(Protein)" }],
    ["https://example.com/a?b=1", { kind: "url", url: "https://example.com/a?b=1" }],
    ["example.com/page", { kind: "url", url: "https://example.com/page" }],
    ["https://example.com/100%", { kind: "url", url: "https://example.com/100%" }],
    ["/data/si 1.xlsx", { kind: "file", path: "/data/si 1.xlsx" }],
    ["~/data/a.zip", { kind: "file", path: `${homedir()}/data/a.zip` }],
    ["file:///data/si%201.xlsx", { kind: "file", path: "/data/si 1.xlsx" }],
    ["https://pmc.ncbi.nlm.nih.gov/articles/PMC8371605/bin/41586_2021_3819_MOESM1_ESM.pdf", { kind: "url", url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC8371605/bin/41586_2021_3819_MOESM1_ESM.pdf" }],
    ["https://doi.org/10.1021/acs.jcim.1c00201/suppl_file/ci1c00201_si_002.xlsx", { kind: "url", url: "https://doi.org/10.1021/acs.jcim.1c00201/suppl_file/ci1c00201_si_002.xlsx" }],
  ];
  for (const [input, expected] of cases) test(input, () => assert.deepEqual(classify(input), expected));

  for (const input of ["10.1000/x?urlappend=y", "https://doi.org/10.1000/x%3Fa", "10.1000/../../x", "https://doi.org/10.1000/%2e%2e/x"])
    test(`${input} is no DOI`, () => assert.equal(classify(input).kind, "url"));

  test("text that is no identifier or URL is an error", () => assert.throws(() => classify("protein folding"), /URL/));
});

describe("copies", () => {
  const unpaywall = {
    title: "Accurate <i>prediction</i> of CO<sub>2</sub> &amp; H<sub>2</sub>O",
    oa_locations: [
      { host_type: "repository", version: "submittedVersion", url: "https://www.biorxiv.org/x.full.pdf", url_for_pdf: "https://www.biorxiv.org/x.full.pdf", url_for_landing_page: "https://doi.org/10.1101/x" },
      { host_type: "repository", version: "acceptedVersion", url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC7612213/", url_for_pdf: null, url_for_landing_page: "https://pmc.ncbi.nlm.nih.gov/articles/PMC7612213/" },
      { host_type: "publisher", version: "publishedVersion", url: "https://pub.org/a.pdf", url_for_pdf: "https://pub.org/a.pdf", url_for_landing_page: "https://pub.org/a" },
    ],
  };

  const title = "Accurate prediction of CO2 & H2O";

  test("Unpaywall: a repository reads its PDF, a publisher its landing page then its PDF, a PMC URL gives the PMCID, the title as plain text", () => {
    assert.deepEqual(copiesFromUnpaywall(unpaywall), [
      { url: "https://www.biorxiv.org/x.full.pdf", host: "repository", version: "submittedVersion", title },
      { url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC7612213/", host: "repository", version: "acceptedVersion", pmcid: "PMC7612213", title },
      { url: "https://pub.org/a", host: "publisher", version: "publishedVersion", pdf: "https://pub.org/a.pdf", title },
    ]);
  });

  test("Unpaywall without a record of OA has no copies", () => assert.deepEqual(copiesFromUnpaywall({ oa_locations: [] }), []));

  test("a record without a title gives copies without a title", () =>
    assert.deepEqual(copiesFromUnpaywall({ oa_locations: [{ host_type: "repository", url_for_pdf: "https://r.org/x.pdf" }] }), [{ url: "https://r.org/x.pdf", host: "repository" }]));

  test("OpenAlex: only OA locations, typed by source, with the title as plain text", () => {
    const work = {
      title: "Accurate <i>prediction</i> of CO<sub>2</sub> &amp; H<sub>2</sub>O",
      locations: [
        { is_oa: false, landing_page_url: "https://pub.org/closed", pdf_url: null, version: "publishedVersion", source: { type: "journal" } },
        { is_oa: true, landing_page_url: "https://arxiv.org/abs/1", pdf_url: "https://arxiv.org/pdf/1", version: "submittedVersion", source: { type: "repository" } },
        { is_oa: true, landing_page_url: "https://europepmc.org/article/PMC/PMC5", pdf_url: null, version: "acceptedVersion", source: { type: "repository" } },
      ],
    };
    assert.deepEqual(copiesFromOpenAlex(work), [
      { url: "https://arxiv.org/pdf/1", host: "repository", version: "submittedVersion", title },
      { url: "https://europepmc.org/article/PMC/PMC5", host: "repository", version: "acceptedVersion", pmcid: "PMC5", title },
    ]);
  });

  test("order: PMC, then publisher, then the most final repository version", () => {
    const pmc = { url: "u1", host: "repository", version: "acceptedVersion", pmcid: "PMC1" } as const;
    const publisher = { url: "u2", host: "publisher", version: "publishedVersion" } as const;
    const preprint = { url: "u3", host: "repository", version: "submittedVersion" } as const;
    const accepted = { url: "u4", host: "repository", version: "acceptedVersion" } as const;
    assert.deepEqual(rankCopies([preprint, accepted, publisher, pmc]), [pmc, publisher, accepted, preprint]);
  });
});

describe("DOI of a page", () => {
  test("citation_doi meta", () => assert.equal(pageDoi('<html><head><meta name="citation_doi" content="doi:10.1000/abc"></head></html>', "https://x.org/a"), "10.1000/abc"));
  test("dc.identifier meta", () => assert.equal(pageDoi('<meta name="DC.Identifier" content="https://doi.org/10.2000/xyz">', "https://x.org/a"), "10.2000/xyz"));
  test("else the DOI of the URL", () => assert.equal(pageDoi("<p>text</p>", "https://www.science.org/doi/10.1126/science.abj8754?x=1"), "10.1126/science.abj8754"));
  test("none", () => assert.equal(pageDoi("<p>text</p>", "https://x.org/a"), undefined));
});

describe("pdfLink", () => {
  test("citation_pdf_url, resolved against the URL", () => assert.equal(pdfLink('<html><head><meta name="citation_pdf_url" content="/doi/pdf/10.1/x"></head></html>', "https://pub.org/doi/10.1/x"), "https://pub.org/doi/pdf/10.1/x"));
  test("none", () => assert.equal(pdfLink('<meta name="citation_doi" content="10.1/x">', "https://pub.org/a"), undefined));
});

describe("arxivHtml", () => {
  const cases: [string, string | undefined][] = [
    ["https://arxiv.org/abs/2401.01234v2", "https://arxiv.org/html/2401.01234v2"],
    ["https://arxiv.org/pdf/2401.01234.pdf", "https://arxiv.org/html/2401.01234"],
    ["http://www.arxiv.org/pdf/2401.01234v1", "https://arxiv.org/html/2401.01234v1"],
    ["https://arxiv.org/abs/hep-th/9901001", undefined],
    ["https://biorxiv.org/abs/2401.01234", undefined],
  ];
  for (const [url, expected] of cases) test(url, () => assert.equal(arxivHtml(url), expected));
});

describe("arxivId", () => {
  const cases: [string, string | undefined][] = [
    ["https://arxiv.org/abs/2401.01234v2", "2401.01234"],
    ["https://www.arxiv.org/pdf/2401.01234.pdf", "2401.01234"],
    ["10.48550/arXiv.2401.01234", "2401.01234"],
    ["10.48550/ARXIV.2401.01234", "2401.01234"],
    ["https://arxiv.org/abs/hep-th/9901001", undefined],
    ["10.1234/2401.01234", undefined],
    ["https://biorxiv.org/abs/2401.01234", undefined],
  ];
  for (const [text, expected] of cases) test(text, () => assert.equal(arxivId(text), expected));
});

describe("urlDoi", () => {
  const cases: [string, string | undefined][] = [
    ["https://www.science.org/doi/10.1126/science.abj8754?x=1", "10.1126/science.abj8754"],
    ["https://link.springer.com/content/pdf/10.1007/s00018-021-03.pdf", "10.1007/s00018-021-03"],
    ["https://www.science.org/doi/10.1126/science.abj8754/suppl_file/s1.pdf", "10.1126/science.abj8754"],
    ["https://www.pnas.org/doi/full/10.1073/pnas.2101", "10.1073/pnas.2101"],
    ["https://onlinelibrary.wiley.com/doi/10.1002/pro.4/abstract", "10.1002/pro.4"],
    ["https://www.biorxiv.org/content/10.1101/2021.02.26.433038v1.full.pdf", "10.1101/2021.02.26.433038"],
    ["https://onlinelibrary.wiley.com/doi/pdf/10.1002/%28SICI%291097-0134%2819990601%2935%3A4", "10.1002/(SICI)1097-0134(19990601)35:4"],
    ["https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0013397", "10.1371/journal.pone.0013397"],
    ["https://x.org/view?doi=10.1000%2Fabc&y=2", "10.1000/abc"],
    ["https://static-content.springer.com/esm/art%3A10.1038%2Fs41586-021-03819-2/MediaObjects/41586_2021_3819_MOESM1_ESM.pdf", "10.1038/s41586-021-03819-2"],
    ["https://x.org/view?id=12345", undefined],
    ["https://x.org/a", undefined],
  ];
  for (const [url, doi] of cases) test(url, () => assert.equal(urlDoi(url), doi));
});

describe("isSupplementUrl", () => {
  const cases: [string, boolean][] = [
    ["https://pubs.acs.org/doi/suppl/10.1021/acs.jcim.1c00201/suppl_file/ci1c00201_si_001.pdf", true],
    ["https://pubs.acs.org/doi/suppl/10.1021/acs.jcim.1c00201", true],
    ["https://www.science.org/doi/10.1126/science.abj8754/suppl_file/s1.pdf", true],
    ["https://onlinelibrary.wiley.com/action/downloadSupplement?doi=10.1002%2Fpro.4&file=pro4-sup-0001.pdf", true],
    ["https://static-content.springer.com/esm/art%3A10.1038%2Fs41586-021-03819-2/MediaObjects/41586_2021_3819_MOESM1_ESM.pdf", true],
    ["https://www.nature.com/files/41586_2021_3819_MOESM3_ESM.mp4", true],
    ["https://ars.els-cdn.com/content/image/1-s2.0-S0022283621000000-mmc1.pdf", true],
    ["https://www.biorxiv.org/content/biorxiv/early/2021/02/26/2021.02.26.433038/DC1/embed/media-1.pdf", true],
    ["https://journals.plos.org/plosone/article/file?type=supplementary&id=10.1371/journal.pone.0013397.s001", true],
    ["https://pmc.ncbi.nlm.nih.gov/articles/PMC8371605/bin/41586_2021_3819_MOESM1_ESM.pdf", true],
    ["https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8371605/bin/a.pdf", true],
    ["https://pubs.acs.org/doi/10.1021/acs.jcim.1c00201", false],
    ["https://pmc.ncbi.nlm.nih.gov/articles/PMC8371605/", false],
    ["https://x.org/esm/a.pdf", false],
    ["https://x.org/a.pdf#suppl_file/", false],
    ["not a url", false],
  ];
  for (const [url, expected] of cases) test(url, () => assert.equal(isSupplementUrl(url), expected));
});

describe("pageCopy", () => {
  const publisher = { url: "https://doi.org/10.1/x", host: "publisher", version: "publishedVersion" } as const;
  const repository = { url: "https://repo.edu/x.pdf", host: "repository", version: "acceptedVersion" } as const;
  test("the copy at the host of the page", () => assert.equal(pageCopy("https://www.repo.edu/item/1", [publisher, repository]), repository));
  test("else a publisher copy", () => assert.equal(pageCopy("https://journal.org/x", [repository, publisher]), publisher));
  test("else none: the page is likely paywalled", () => assert.equal(pageCopy("https://journal.org/x", [repository]), undefined));
});

test("copyLabel", () => {
  assert.equal(copyLabel({ url: "u", host: "publisher", version: "publishedVersion" }, "https://journal.org/x", "Unpaywall"), "published version at the publisher (open access by Unpaywall)");
  assert.equal(copyLabel({ url: "u", host: "repository", version: "submittedVersion" }, "https://www.biorxiv.org/x.pdf", "OpenAlex"), "preprint at www.biorxiv.org (open access by OpenAlex)");
  assert.equal(copyLabel({ url: "u", host: "repository" }, "https://repo.edu/x", "OpenAlex"), "open-access copy at repo.edu (open access by OpenAlex)");
});
