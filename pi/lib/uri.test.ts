import assert from "node:assert/strict";
import { test } from "node:test";
import { hostName, isPublicName, safeDecode } from "./uri.ts";

test("safeDecode decodes escapes, and keeps a text with a malformed escape", () => {
  assert.equal(safeDecode("a%20b%2Fc"), "a b/c");
  assert.equal(safeDecode("50%.csv"), "50%.csv");
});

test("hostName drops the trailing dots of the normalised host name", () => {
  assert.equal(hostName(new URL("https://LocalHost./a")), "localhost");
  assert.equal(hostName(new URL("https://localhost../a")), "localhost");
  assert.equal(hostName(new URL("https://foo%2elocal/")), "foo.local");
  assert.equal(hostName(new URL("https://foo\uff0elocal/")), "foo.local");
  assert.equal(hostName(new URL("https://[::1]:8080/")), "[::1]");
  assert.equal(hostName(new URL("https://2130706433/")), "127.0.0.1");
  assert.equal(hostName(new URL("https://0x7f.1/")), "127.0.0.1");
});

test("isPublicName holds for public names, not for IP literals, single labels or special-use and local names", () => {
  const suffixes = ["localhost", "local", "localdomain", "internal", "lan", "home.arpa", "test", "invalid", "example", "home", "corp", "intranet"];
  for (const suffix of suffixes) {
    assert.ok(!isPublicName(suffix), suffix);
    assert.ok(!isPublicName(`a.${suffix}`), suffix);
  }
  for (const host of ["[::1]", "[2001:4860::8888]", "127.0.0.1", "8.8.8.8", "printer"]) assert.ok(!isPublicName(host), host);
  for (const host of ["example.com", "mylocal.org", "www.sciencedirect.com"]) assert.ok(isPublicName(host), host);
});
