import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { type DecideContext, decide } from "./decide.ts";
import { rulesFrom } from "./rules/load.ts";
import { loadPython, loadZsh } from "./shell/parse.ts";
import { SessionState } from "./state.ts";

const parser = await loadZsh(join(import.meta.dirname, "../dist"));
const python = await loadPython(join(import.meta.dirname, "../dist"));
const rules = rulesFrom({ cat: { read_only: [{}] }, git: { ask: [{ positionals: ["push"] }] } });
const ctx: DecideContext = {
  cwd: "/",
  options: { tier: "safe_write", approvedKinds: [], tmpCleanup: true, classifier: false },
  loadShell: async () => ({ parser, python, rules }),
  tmpRoots: [],
  protectedPaths: [],
};
const allowed = async (state: SessionState, command: string) => (await decide("bash", { command }, state, ctx)).verdict.allow === true;

test("allow_always on a shell command remembers the commands that only lacked an allow rule", async () => {
  const state = new SessionState();
  state.remember(await decide("bash", { command: "frob a | cat" }, state, ctx), true);
  assert.equal(state.cache.size, 0);
  assert.ok(await allowed(state, "cat x; frob a"));
  assert.ok(!(await allowed(state, "frob b")));
});

test("allow_always also keeps the whole command when a part is not rememberable", async () => {
  const state = new SessionState();
  state.remember(await decide("bash", { command: "frob a; git push" }, state, ctx), true);
  assert.ok(await allowed(state, "frob a; git push"));
  assert.ok(await allowed(state, "frob a"));
  assert.ok(!(await allowed(state, "git push")));
  state.remember(await decide("bash", { command: "frob $x" }, state, ctx), true);
  assert.ok(await allowed(state, "frob $x"));
  assert.ok(!(await allowed(state, "frob $x; frob $x")));
});

test("reject_always rejects the same call", async () => {
  const state = new SessionState();
  state.remember(await decide("bash", { command: "cat a" }, state, ctx), false);
  assert.equal((await decide("bash", { command: "cat a" }, state, ctx)).verdict.allow, false);
  assert.ok(await allowed(state, "cat b"));
});

test("an edit's records count once it applied", () => {
  const state = new SessionState();
  const records = [{ path: "/f", startLine: 1, lines: ["x"] }];
  state.recordPendingEdit("a", records);
  state.recordPendingEdit("b", records);
  state.endEdit("a", true);
  state.endEdit("b", false);
  assert.deepEqual([...state.edits.keys()], ["a"]);
});
