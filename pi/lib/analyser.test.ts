import assert from "node:assert/strict";
import { test } from "node:test";
import { searchPathOf } from "./analyser.ts";

test("searchPathOf reads the directories after the mark, empty ones kept", () => {
  assert.deepEqual(searchPathOf("agentic-search-path:"), []);
  assert.deepEqual(searchPathOf("noise\nagentic-search-path:/a\0\0/b\0"), ["/a", "", "/b"]);
  assert.equal(searchPathOf("/a\0"), undefined);
});
