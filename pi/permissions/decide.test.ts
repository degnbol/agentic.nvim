import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type DecideContext, decide, withoutPrompt } from "./decide.ts";
import { compileScope } from "./grants/scope.ts";
import { rulesFrom } from "./rules/load.ts";
import { loadZsh } from "./shell/parse.ts";
import { SessionState } from "./state.ts";

const parser = await loadZsh(join(import.meta.dirname, "../dist"));
const rules = rulesFrom({
  cat: { read_only: [{}] },
  echo: { read_only: [{}] },
  git: { read_only: [{ positionals: ["log"] }], ask: [{ positionals: ["push"] }] },
  rm: { ask: [{}], deny: [{ options: ["f"] }], arity: { "*": { booleans: ["-r", "-f"] } } },
  sed: { read_only: [{}], deny: [{ positionals: ["bad"] }] },
});
const dir = realpathSync(mkdtempSync(join(tmpdir(), "decide-")));
after(() => rmSync(dir, { recursive: true }));

const ctx = (over: Partial<DecideContext> = {}): DecideContext => ({
  cwd: dir,
  options: { tier: "safe_write", approvedKinds: ["read"], tmpCleanup: true, autoMode: true },
  loadShell: async () => ({ parser, rules }),
  tmpRoots: [],
  protectedPaths: [],
  ...over,
});

/** `allow`, `reject` or `undecided`, then the cause codes. */
async function outcome(tool: string, input: Record<string, unknown>, state = new SessionState(), over: Partial<DecideContext> = {}): Promise<string> {
  const { verdict } = await decide(tool, input, state, ctx(over));
  const allow = verdict.allow === true ? "allow" : verdict.allow === false ? "reject" : "undecided";
  return [allow, ...verdict.causes.map((c) => c.code)].join(" ");
}

const notFlagged = { safeguard: { outcome: "not_flagged" } };

test("a deny rejects before a cached allow or an approved kind", async () => {
  const state = new SessionState();
  state.cache.set(`execute\0rm -f x`, true);
  assert.equal(await outcome("bash", { command: "rm -f x" }, state, { options: { ...ctx().options, approvedKinds: ["execute"] } }), "reject deny");
});

test("a cached reject wins over an approved kind and the grants", async () => {
  const state = new SessionState();
  state.scopes.set(dir, compileScope(dir, dir));
  state.cache.set(`file\0${join(dir, "a")}`, false);
  assert.equal(await outcome("write", { path: "a", content: "" }, state), "reject session-reject");
  state.cache.set(`call\0read\0{"path":"r"}`, false);
  assert.equal(await outcome("read", { path: "r" }, state), "reject session-reject");
  assert.equal(await outcome("read", { path: "other" }, state), "allow kind");
});

test("a cached allow does not cover a protected path, in any form", async () => {
  mkdirSync(join(dir, "cfg"), { recursive: true });
  symlinkSync(join(dir, "cfg"), join(dir, "cfg-link"));
  const state = new SessionState();
  state.cache.set(`file\0${join(dir, "cfg/p.json")}`, true);
  state.cache.set(`execute\0echo x > cfg/p.json`, true);
  const protectedPaths = [join(dir, "cfg-link")];
  assert.equal(await outcome("write", { path: "cfg/p.json", content: "" }, state, { protectedPaths }), "undecided grant");
  assert.equal(await outcome("bash", { command: "echo x > cfg/p.json" }, state, { protectedPaths }), "undecided grant");
  state.cache.set(`file\0${join(dir, "cfg/p.json")}`, false);
  assert.equal(await outcome("write", { path: "cfg/p.json", content: "" }, state, { protectedPaths }), "reject session-reject");
});

test("a shell command is allowed by its rules, and its writes by the grants", async () => {
  const state = new SessionState();
  assert.equal(await outcome("bash", { command: "cat a | git log" }, state), "allow read-only");
  assert.equal(await outcome("bash", { command: "echo x > out" }, state), "undecided grant");
  state.scopes.set(dir, compileScope(dir, dir));
  assert.equal(await outcome("bash", { command: "echo x > out" }, state), "allow read-only grant");
});

test("the auto mode verdict decides what the rules leave undecided, except an ask that holds in every parse", async () => {
  assert.equal(await outcome("bash", { command: "frob" }, new SessionState(), notFlagged), "allow auto-mode-allow");
  assert.equal(await outcome("bash", { command: "git push" }, new SessionState(), notFlagged), "undecided ask");
  assert.equal(await outcome("bash", { command: "rm $x y" }, new SessionState(), notFlagged), "undecided ask");
  // An ask or deny gate that holds in some parse only: of a dynamic word, or of an option of unknown arity.
  assert.equal(await outcome("bash", { command: "git $sub" }, new SessionState(), notFlagged), "allow auto-mode-allow");
  assert.equal(await outcome("bash", { command: "sed -x bad" }, new SessionState(), notFlagged), "allow auto-mode-allow");
  assert.equal(await outcome("bash", { command: "sed -x bad" }, new SessionState()), "undecided may-ask");
  // A user ask or deny gate that holds in some parse.
  const userRules = rulesFrom({ git: { read_only: [{}] }, sed: { read_only: [{}] } }, { git: { ask: [{ positionals: ["push"] }] }, sed: { deny: [{ positionals: ["bad"] }] } });
  const user = { ...notFlagged, loadShell: async () => ({ parser, rules: userRules }) };
  assert.equal(await outcome("bash", { command: "git $sub" }, new SessionState(), user), "undecided ask");
  assert.equal(await outcome("bash", { command: "sed -x bad" }, new SessionState(), user), "undecided ask");
  assert.equal(await outcome("bash", { command: "frob" }, new SessionState(), { safeguard: { outcome: "flagged" } }), "reject auto-mode-reject");
  assert.equal(await outcome("bash", { command: "frob" }, new SessionState(), { ...notFlagged, options: { ...ctx().options, autoMode: false } }), "undecided no-allow");
});

test("a flag raises the counts of the decision, not of the state", async () => {
  const state = new SessionState();
  const d = await decide("bash", { command: "frob" }, state, ctx({ safeguard: { outcome: "flagged" } }));
  assert.deepEqual(d.flags, { consecutive: 1, total: 1 });
  assert.deepEqual(state.flags, { consecutive: 0, total: 0 });
});

test("a failed check leaves the call undecided, with no auto mode verdict", async () => {
  const failing = { ...notFlagged, loadShell: async () => Promise.reject(new Error("no parser")) };
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), failing), "undecided error");
});

test("a shell the check does not model leaves every command undecided", async () => {
  const other = { shellMismatch: "pi runs bash", ...notFlagged };
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), other), "undecided structure");
  assert.equal(await outcome("bash", { command: "rm -f x" }, new SessionState(), other), "undecided structure");
});

test("pi's command prefix is checked with the command, as pi runs it", async () => {
  const safe = { shellPrefix: "export PYTHONUNBUFFERED=1" };
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), safe), "allow read-only");
  const { verdict, analysis } = await decide("bash", { command: "cat a | frob" }, new SessionState(), ctx(safe));
  assert.deepEqual(
    verdict.causes.map((c) => [c.code, c.range]),
    [["no-allow", [8, 12]]],
  );
  assert.deepEqual(
    analysis!.leaves.map((l) => l.name),
    ["cat", "frob"],
  );
  const unsafe = { shellPrefix: "frob" };
  const prefixed = await decide("bash", { command: "cat a" }, new SessionState(), ctx(unsafe));
  assert.equal(prefixed.verdict.allow, undefined);
  assert.equal(prefixed.verdict.causes[0]!.range, undefined);
  assert.match(prefixed.verdict.causes[0]!.text, /shellCommandPrefix/);
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), { shellPrefix: "rm -f x" }), "reject deny");
});

test("an edit with no replacements, a tool of no approved kind, and an unknown tool are undecided", async () => {
  const state = new SessionState();
  state.scopes.set(dir, compileScope(dir, dir));
  assert.equal(await outcome("edit", { path: "a" }, state), "undecided grant");
  assert.equal(await outcome("edit", { path: "a", edits: [{ oldText: "x", newText: "y" }] }, state), "allow grant");
  assert.equal(await outcome("grep", { pattern: "x" }, state), "undecided kind");
  assert.equal(await outcome("frob", {}, state), "undecided kind");
});

test("withoutPrompt rejects an undecided verdict and keeps its causes", () => {
  const causes = [{ code: "kind" as const, text: "t" }];
  assert.deepEqual(withoutPrompt({ allow: undefined, causes }), { allow: false, causes });
  assert.deepEqual(withoutPrompt({ allow: true, causes }), { allow: true, causes });
});
