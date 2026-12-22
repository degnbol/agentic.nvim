import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryFileAccess } from "./memory-fs.ts";

test("files and directories of the tree, with their parents", () => {
  const fs = memoryFileAccess({ "/w/a.sh": "ls\n", "/w/sub/": "", "/big": "x".repeat(64 * 1024 + 1) });
  assert.equal(fs.readFile("/w/a.sh"), "ls\n");
  assert.equal(fs.readFile("/w/./sub/../a.sh"), "ls\n");
  assert.equal(fs.readFile("/w/sub"), undefined);
  assert.equal(fs.readFile("/big"), undefined);
  assert.ok(fs.isFile("/w/a.sh") && !fs.isFile("/w"));
  assert.ok(fs.isDirectory("/w") && fs.isDirectory("/w/sub/") && fs.isDirectory("/") && !fs.isDirectory("/w/a.sh"));
  assert.ok(fs.exists("/w/sub") && !fs.exists("/x"));
  assert.equal(fs.realpath("/w/sub/../a.sh"), "/w/a.sh");
  assert.equal(fs.realpath("/x"), undefined);
  assert.deepEqual(fs.readdir("/w").sort(), ["a.sh", "sub"]);
  assert.deepEqual(fs.readdir("/").sort(), ["big", "w"]);
  assert.deepEqual(fs.readdir("/w/a.sh"), []);
});

test("a relative path, or a path that is both a file and a directory, is an error", () => {
  assert.throws(() => memoryFileAccess({ "w/a": "" }), /not absolute/);
  assert.throws(() => memoryFileAccess({ "/w/a": "", "/w/a/b": "" }), /a file and a directory/);
  assert.throws(() => memoryFileAccess({ "/w/a/": "", "/w/a": "" }), /a file and a directory/);
});
