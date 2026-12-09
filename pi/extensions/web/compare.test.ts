import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { hasLetters, sharedSections } from "./compare.ts";

describe("sharedSections", () => {
  const pdf = [
    "<!-- page 1 -->",
    "# **Folding of small proteins**",
    "Abstract",
    "We fold proteins. Introduction to the problem follows.",
    "1 INTRODUCTION",
    "Proteins fold.",
    "2 Materials and Meth-",
    "ods",
    "We used **Molecular dynamics** sim-",
    "ulations.",
    "References",
  ].join("\n");

  test("numbered headings, in any case, with a hyphenated line break in the text", () => {
    const markdown = "## 1. Introduction\n\ntext\n\n## 2 Materials and methods\n\n### 2.1 [Molecular](https://x.org) dynamics simulations\n\n## Results";
    assert.deepEqual(sharedSections(markdown, pdf), ["1. Introduction", "2 Materials and methods", "2.1 [Molecular](https://x.org) dynamics simulations"]);
  });

  test("the title, and front and back matter with their subheadings, do not count", () => {
    const markdown = [
      "# Folding of small proteins",
      "## Abstract",
      "### Introduction",
      "### Methods",
      "## Introduction",
      "## References",
      "### Introduction to the problem",
      "## Acknowledgements",
      "## Author contributions",
    ].join("\n\n");
    assert.deepEqual(sharedSections(markdown, pdf), ["Introduction"]);
  });

  test("the headings of an abstract page and of end matter do not count", () => {
    const text = "Highlights Graphical abstract Keywords Supporting Information Declaration of competing interest CRediT authorship contribution statement Appendix A";
    const markdown = ["# Title", "## Highlights", "## Graphical abstract", "## Keywords", "## Supporting Information", "## Declaration of competing interest", "## CRediT authorship contribution statement", "## Appendix A"].join("\n\n");
    assert.deepEqual(sharedSections(markdown, text), []);
  });

  test("a heading is matched by whole words, outside fenced code", () => {
    assert.deepEqual(sharedSections("## Intro\n\n```\n## Proteins fold\n```", pdf), []);
  });
});

test("hasLetters: image links, their alt text and HTML comments are no letters", () => {
  assert.equal(hasLetters("<!-- page 1 -->\n![Page 1: image only, no text layer](images/page-0001.png)\n\n<!-- page 2 -->"), false);
  assert.equal(hasLetters("<!-- page 1 -->\nÅ"), true);
});
