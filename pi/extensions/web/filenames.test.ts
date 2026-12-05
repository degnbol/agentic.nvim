import assert from "node:assert/strict";
import { test } from "node:test";
import { dispositionFileName, responseFileName, urlFileName } from "./filenames.ts";

test("dispositionFileName", () => {
  assert.equal(dispositionFileName(`attachment; filename="ci1c00201_si_002.xlsx"`), "ci1c00201_si_002.xlsx");
  assert.equal(dispositionFileName(`attachment; filename=plain.pdf`), "plain.pdf");
  assert.equal(dispositionFileName(`attachment; filename="fallback.txt"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`), "résumé.pdf");
  assert.equal(dispositionFileName(`attachment; filename="../../etc/passwd"`), "passwd");
  assert.equal(dispositionFileName(`attachment; filename="dir/sub/a\x07b.csv"`), "ab.csv");
  assert.equal(dispositionFileName("attachment; filename*=ISO-8859-1''caf%E9.txt"), "café.txt");
  assert.equal(dispositionFileName("inline"), undefined);
  assert.equal(dispositionFileName(`attachment; filename=".."`), undefined);
});

test("urlFileName", () => {
  assert.equal(urlFileName("https://x.org/files/data%20set.csv?sig=1"), "data set.csv");
  assert.equal(urlFileName("https://x.org/files/a%2F..%2Fb.pdf"), "b.pdf");
  assert.equal(urlFileName("https://x.org/files/27546860"), undefined);
  assert.equal(urlFileName("https://x.org/"), undefined);
});

test("responseFileName", () => {
  assert.equal(responseFileName("https://x.org/files/1.pdf", `attachment; filename="a.xlsx"`), "a.xlsx");
  assert.equal(responseFileName("https://x.org/files/1.pdf", "inline"), "1.pdf");
  assert.equal(responseFileName("https://x.org/files/1.pdf", null), "1.pdf");
  assert.equal(responseFileName("https://x.org/files/1"), undefined);
});
