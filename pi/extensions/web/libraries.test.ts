import assert from "node:assert/strict";
import { test } from "node:test";
import { stubPi } from "../../test/stub-pi.ts";
import { LIBRARY_CHANNEL, type LibraryQuery, type PaperLibrary, registerLibrary } from "./libraries.ts";

test("registerLibrary: each query gets the library and its position, in registration order", () => {
  const stub = stubPi("/tmp");
  const lab: PaperLibrary = { name: "Lab", find: async () => ({}) };
  const archive: PaperLibrary = { name: "Archive", find: async () => ({}) };
  registerLibrary(stub.pi, lab, "fallback");
  registerLibrary(stub.pi, archive, "first");
  for (let i = 0; i < 2; i++) {
    const query: LibraryQuery = { libraries: [] };
    stub.pi.events.emit(LIBRARY_CHANNEL, query);
    assert.deepEqual(query.libraries, [
      { library: lab, position: "fallback" },
      { library: archive, position: "first" },
    ]);
  }
});
