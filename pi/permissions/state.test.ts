import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { type DecideContext, decide } from "./decide.ts";
import { DEFAULT_POLICY } from "./policy.ts";
import { analyserOf, commandsFrom, loadPython, loadZsh } from "../call-analysis/index.ts";
import { SessionState } from "./state.ts";

const parser = await loadZsh(join(import.meta.dirname, "../dist"));
const python = await loadPython(join(import.meta.dirname, "../dist"));
const commands = commandsFrom({ cat: {}, git: { calls: [{ positionals: ["push"] }], effects: [{ when: { positionals: ["push"] }, kind: "net", mode: "send" }] } });
const ctx: DecideContext = {
  cwd: "/",
  options: { policy: DEFAULT_POLICY, classifier: false },
  loadAnalyser: async () => analyserOf({ zsh: parser, python }, () => ({ commands, userErrors: [] }), { shellPath: "/bin/zsh" }),
  tmpRoots: [],
  protectedPaths: [],
};
const allowed = async (state: SessionState, command: string) => (await decide("bash", { command }, state, ctx)).verdict.allow === true;

test("allow_always on a shell command remembers the commands whose data do not know the call", async () => {
  const state = new SessionState();
  state.remember(await decide("bash", { command: "frob a | cat" }, state, ctx), true);
  assert.equal(state.cache.size, 0);
  assert.ok(await allowed(state, "cat x; frob a"));
  assert.ok(!(await allowed(state, "frob b")));
});

test("allow_always also keeps the whole command when a part is not rememberable or the policy asks", async () => {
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
