import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { type DecideContext, decide, withoutPrompt } from "./decide.ts";
import { compileScope } from "./grants/scope.ts";
import { rulesFrom } from "./rules/load.ts";
import { loadPython, loadZsh } from "./shell/parse.ts";
import { nodeFileAccess } from "./shell/readers/index.ts";
import { leafKey } from "./shell/walk.ts";
import { SessionState } from "./state.ts";
import type { SteerEnv } from "./steer.ts";

const parser = await loadZsh(join(import.meta.dirname, "../dist"));
const python = await loadPython(join(import.meta.dirname, "../dist"));
const rules = rulesFrom({
  cat: { read_only: [{}] },
  echo: { read_only: [{}] },
  git: { read_only: [{ positionals: ["log"] }], ask: [{ positionals: ["push"] }] },
  rm: { ask: [{}], deny: [{ options: ["f"] }], arity: { "*": { booleans: ["-r", "-f"] } } },
  sed: { read_only: [{}], deny: [{ positionals: ["bad"] }] },
  tee: { effects: [{ kind: "write", mode: "truncate", targets: { positionals: "1.." } }] },
});
const dir = realpathSync(mkdtempSync(join(tmpdir(), "decide-")));
after(() => rmSync(dir, { recursive: true }));

const ctx = (over: Partial<DecideContext> = {}): DecideContext => ({
  cwd: dir,
  options: { tier: "safe_write", approvedKinds: ["read"], tmpCleanup: true, classifier: true },
  loadShell: async () => ({ parser, python, rules }),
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

test("the classifier verdict decides what the rules leave undecided, except an ask that holds in every parse", async () => {
  assert.equal(await outcome("bash", { command: "frob" }, new SessionState(), notFlagged), "allow classifier-allow");
  assert.equal(await outcome("bash", { command: "git push" }, new SessionState(), notFlagged), "undecided ask");
  assert.equal(await outcome("bash", { command: "rm $x y" }, new SessionState(), notFlagged), "undecided ask");
  // An ask or deny gate that holds in some parse only: of a dynamic word, or of an option of unknown arity.
  assert.equal(await outcome("bash", { command: "git $sub" }, new SessionState(), notFlagged), "allow classifier-allow");
  assert.equal(await outcome("bash", { command: "sed -x bad" }, new SessionState(), notFlagged), "allow classifier-allow");
  assert.equal(await outcome("bash", { command: "sed -x bad" }, new SessionState()), "undecided may-ask");
  // A user ask or deny gate that holds in some parse.
  const userRules = rulesFrom({ git: { read_only: [{}] }, sed: { read_only: [{}] } }, { git: { ask: [{ positionals: ["push"] }] }, sed: { deny: [{ positionals: ["bad"] }] } });
  const user = { ...notFlagged, loadShell: async () => ({ parser, python, rules: userRules }) };
  assert.equal(await outcome("bash", { command: "git $sub" }, new SessionState(), user), "undecided ask");
  assert.equal(await outcome("bash", { command: "sed -x bad" }, new SessionState(), user), "undecided ask");
  assert.equal(await outcome("bash", { command: "frob" }, new SessionState(), { safeguard: { outcome: "flagged" } }), "reject classifier-reject");
  assert.equal(await outcome("bash", { command: "frob" }, new SessionState(), { ...notFlagged, options: { ...ctx().options, classifier: false } }), "undecided no-allow");
});

test("a flag raises the counts of the decision, not of the state", async () => {
  const state = new SessionState();
  const d = await decide("bash", { command: "frob" }, state, ctx({ safeguard: { outcome: "flagged" } }));
  assert.deepEqual(d.flags, { consecutive: 1, total: 1 });
  assert.deepEqual(state.flags, { consecutive: 0, total: 0 });
});

test("a failed check leaves the call undecided, with no classifier verdict", async () => {
  const failing = { ...notFlagged, loadShell: async () => Promise.reject(new Error("no parser")) };
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), failing), "undecided error");
});

test("a shell the check does not model leaves every command undecided", async () => {
  const other = { shellMismatch: "pi runs bash", ...notFlagged };
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), other), "undecided structure");
  assert.equal(await outcome("bash", { command: "rm -f x" }, new SessionState(), other), "undecided structure");
});

test("pi's command prefix is analysed with the command, and the check does not judge it", async () => {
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
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), { shellPrefix: "frob" }), "allow read-only");
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), { shellPrefix: "rm -f x" }), "allow read-only");
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), { shellPrefix: "path=(/x(N) $path)" }), "allow read-only");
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

test("a cached allow does not cover a refused leaf that writes a protected path", async () => {
  mkdirSync(join(dir, "guard"), { recursive: true });
  const state = new SessionState();
  state.cache.set(`execute\0echo x | tee guard/p.json`, true);
  state.cache.set(`execute\0echo x | tee other.json`, true);
  const protectedPaths = [join(dir, "guard")];
  assert.equal(await outcome("bash", { command: "echo x | tee guard/p.json" }, state, { protectedPaths }), "undecided no-allow");
  assert.equal(await outcome("bash", { command: "echo x | tee other.json" }, state, { protectedPaths }), "allow session-allow");
});

test("the effects of pi's command prefix are dropped", async () => {
  const { analysis } = await decide("bash", { command: "cat a" }, new SessionState(), ctx({ shellPrefix: "echo x > pre.txt" }));
  assert.deepEqual(analysis!.effects, []);
});

test("the effects of a user-allowed leaf skip the grant check", async () => {
  const state = new SessionState();
  state.remembered.add(leafKey({ name: "tee", words: [{ text: "out.txt", knowledge: "static" }] }));
  assert.equal(await outcome("bash", { command: "echo x | tee out.txt" }, state), "allow read-only session-allow");
});

describe("steer", () => {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  git("init", "-q");
  writeFileSync(join(repo, "s.txt"), "x\n");
  git("add", "s.txt");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "x");
  const steer = (claimed: string[] = []): SteerEnv => ({ kinds: new Map([["edit", "edit"]]), tmpRoots: [], fs: nodeFileAccess, claimed: new Set(claimed) });
  const at = { cwd: repo };
  const heredoc = { command: "cat > s.txt <<'EOF'\ny\nEOF" };

  test("a steer rejection wins over a grant allow, a session allow and the classifier", async () => {
    const state = new SessionState();
    state.scopes.set(repo, compileScope(repo, repo));
    assert.equal(await outcome("bash", heredoc, state, at), "allow read-only grant");
    assert.equal(await outcome("bash", heredoc, state, { ...at, steer: steer() }), "reject steer");
    const cached = new SessionState();
    cached.cache.set(`execute\0echo y > s.txt`, true);
    assert.equal(await outcome("bash", { command: "echo y > s.txt" }, cached, { ...at, steer: steer() }), "reject steer");
    assert.equal(await outcome("bash", { command: "frob > s.txt" }, new SessionState(), { ...at, ...notFlagged }), "allow classifier-allow");
    assert.equal(await outcome("bash", { command: "frob > s.txt" }, new SessionState(), { ...at, ...notFlagged, steer: steer() }), "reject steer");
  });

  test("a user-allowed leaf is steered", async () => {
    const state = new SessionState();
    state.remembered.add(leafKey({ name: "tee", words: [{ text: "s.txt", knowledge: "static" }] }));
    assert.equal(await outcome("bash", { command: "echo y | tee s.txt" }, state, { ...at, steer: steer() }), "reject steer");
  });

  test("the decision gives the keys to claim; with them claimed the old verdict returns", async () => {
    const state = new SessionState();
    state.scopes.set(repo, compileScope(repo, repo));
    const d = await decide("bash", heredoc, state, ctx({ ...at, steer: steer() }));
    assert.deepEqual(d.claims, [`file\0${repo}/s.txt`]);
    assert.equal(await outcome("bash", heredoc, state, { ...at, steer: steer(d.claims) }), "allow read-only grant");
  });

  test("under a shell the check does not model, nothing is steered", async () => {
    assert.equal(await outcome("bash", heredoc, new SessionState(), { ...at, shellMismatch: "pi runs bash", steer: steer() }), "undecided structure");
  });
});
