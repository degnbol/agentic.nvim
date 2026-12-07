import assert from "node:assert/strict";
import { test } from "node:test";
import { errorLine } from "./error-line.ts";

test("errorLine: the last line of stderr, else the first line of the message", () => {
  const failed = Object.assign(new Error("Command failed: x.py\nTraceback"), { stderr: "Traceback\n  File x\nStopIteration\n\n" });
  assert.equal(errorLine(failed), "StopIteration");
  assert.equal(errorLine(Object.assign(new Error("Command failed: x.py\n"), { stderr: "" })), "Command failed: x.py");
  assert.equal(errorLine(new Error("a\nb")), "a");
  assert.equal(errorLine("plain"), "plain");
});
