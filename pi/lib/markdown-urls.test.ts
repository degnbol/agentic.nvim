import assert from "node:assert/strict";
import { test } from "node:test";
import { urlMentions } from "./markdown-urls.ts";

test("urlMentions: URLs with a scheme, and listed starts without one", () => {
  const line = "See https://x.org/a, github.com/o/r; api.github.com/x, www.github.com/p/q and doi:10.5281/zenodo.1. Not 10.5281 or x10.5281/y.";
  assert.deepEqual(urlMentions(line, ["github.com", "10.5281"]), [["https://x.org/a"], ["github.com/o/r"], ["www.github.com/p/q"], ["10.5281/zenodo.1"]]);
});

test("urlMentions: a markdown link is one mention of the URLs in its text and its URL", () => {
  const line = "[code at github.com/o/r](https://github.com/o/r/tree/main) and [paper](https://x.org/p) then https://y.org";
  assert.deepEqual(urlMentions(line, ["github.com"]), [["github.com/o/r", "https://github.com/o/r/tree/main"], ["https://x.org/p"], ["https://y.org"]]);
});

test("urlMentions: escapes are removed; quotes, braces, brackets and emphasis end a URL", () => {
  const line = "https://x.org/my\\_tool “https://y.org/a” {https://z.org} *https://w.org/b* 10.6084/m9.figshare.1.v1\\[54\\]";
  assert.deepEqual(urlMentions(line, ["10.6084"]), [["https://x.org/my_tool"], ["https://y.org/a"], ["https://z.org"], ["https://w.org/b"], ["10.6084/m9.figshare.1.v1"]]);
});
