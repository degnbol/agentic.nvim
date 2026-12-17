import assert from "node:assert/strict";
import { test } from "node:test";
import { formatTakesArithmetic, readsValue, subscriptReadsValue } from "./arithmetic.ts";

test("readsValue is true for a letter or a $ other than $# $? $$ $!", () => {
  for (const text of ["n", "x+1", "$1", "${#x}", "y[$(id)]"]) assert.equal(readsValue(text), true, text);
  for (const text of ["1+2", "$#", "$?", "$$ * $!", ""]) assert.equal(readsValue(text), false, text);
});

test("subscriptReadsValue reads the text between the brackets", () => {
  assert.equal(subscriptReadsValue("x[n]"), true);
  assert.equal(subscriptReadsValue("x[a[1]]"), true);
  assert.equal(subscriptReadsValue("x[1]"), false);
  assert.equal(subscriptReadsValue("path"), false);
});

test("formatTakesArithmetic is true for a numeric directive, * or $", () => {
  for (const format of ["%d", "%5.2f", "%*s", "%.*s", "$fmt", "%1$s", "%ld", "%5", "%x\\n"]) assert.equal(formatTakesArithmetic(format), true, format);
  for (const format of ["%s\\n", "%%d %s", "%-10s|%.3s|%c|%q|%b", "plain", ""]) assert.equal(formatTakesArithmetic(format), false, format);
});
