import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { analyserOf, type Commands, commandsFrom, leafKey, loadPython, loadZsh, nodeFileAccess } from "../call-analysis/index.ts";
import { type DecideContext, decide, withoutPrompt } from "./decide.ts";
import { compileScope } from "./grants/scope.ts";
import { DEFAULT_POLICY, type PolicyRule } from "./policy.ts";
import { SessionState } from "./state.ts";
import type { SteerEnv } from "./steer.ts";

const parser = await loadZsh(join(import.meta.dirname, "../dist"));
const python = await loadPython(join(import.meta.dirname, "../dist"));
const FORMAT = { kind: "write", mode: "format", targets: { positionals: "1.." } };
const bundled = {
  cat: { effects: [{ kind: "read", targets: { positionals: "1.." } }] },
  echo: {},
  git: { calls: [{ positionals: ["log"] }, { positionals: ["push"] }], effects: [{ when: { positionals: ["push"] }, kind: "net", mode: "send" }] },
  rm: {
    effects: [
      { when: { unless: [{ options: ["r"] }] }, kind: "write", mode: "delete", targets: { positionals: "1.." } },
      { when: { options: ["r"] }, kind: "write", mode: "delete" },
    ],
    arity: { "*": { booleans: ["-r", "-f"] } },
  },
  sed: { effects: [{ when: { positionals: ["bad"] }, kind: "sys" }] },
  tee: { effects: [{ kind: "write", mode: "truncate", targets: { positionals: "1.." } }] },
  ed: { calls: [], effects: [{ kind: "write", mode: "truncate", targets: { positionals: "1.." } }] },
  black: { effects: [FORMAT] },
  cargo: { effects: [{ when: { positionals: ["fmt"] }, kind: "write", mode: "format" }] },
  ruff: { effects: [{ when: { positionals: ["format"] }, ...FORMAT }, { when: { options: ["fix"] }, kind: "write", mode: "modify" }] },
  prettier: { runs: [{ path: "prettier.config.*" }] },
};
const commands = commandsFrom(bundled);

/** The analysis of shell commands with `data`, under zsh with `shell`'s prefix, or under another shell. */
const analyser = (data: Commands = commands, shell: { shellPath?: string; shellPrefix?: string } = {}) =>
  analyserOf({ zsh: parser, python }, () => ({ commands: data, userErrors: [] }), { shellPath: "/bin/zsh", ...shell });
/** The context fields of an analysis with `shell`. */
const under = (shell: { shellPath?: string; shellPrefix?: string }) => ({ loadAnalyser: async () => analyser(commands, shell) });
const dir = realpathSync(mkdtempSync(join(tmpdir(), "decide-")));
after(() => rmSync(dir, { recursive: true }));

const ctx = (over: Partial<DecideContext> = {}): DecideContext => ({
  cwd: dir,
  options: { policy: DEFAULT_POLICY, classifier: true },
  loadAnalyser: async () => analyser(),
  tmpRoots: [],
  protectedPaths: [],
  ...over,
});

/** `allow`, `reject` or `undecided`, then the distinct cause codes. */
async function outcome(tool: string, input: Record<string, unknown>, state = new SessionState(), over: Partial<DecideContext> = {}): Promise<string> {
  const { verdict } = await decide(tool, input, state, ctx(over));
  const allow = verdict.allow === true ? "allow" : verdict.allow === false ? "reject" : "undecided";
  return [allow, ...new Set(verdict.causes.map((c) => c.code))].join(" ");
}

const notFlagged = { safeguard: { outcome: "not_flagged" } };
const noClassifier = { options: { policy: DEFAULT_POLICY, classifier: false } };
const withPolicy = (rules: PolicyRule[]) => ({ options: { policy: [...rules, ...DEFAULT_POLICY], classifier: false } });
const granted = () => {
  const state = new SessionState();
  state.scopes.set(dir, compileScope(dir, dir));
  return state;
};

test("a fixed deny and a policy deny reject before a cached allow", async () => {
  const state = new SessionState();
  state.cache.set(`execute\0rm -f x`, true);
  state.cache.set(`execute\0git push`, true);
  assert.equal(await outcome("bash", { command: "rm -f x" }, state), "reject deny");
  assert.equal(await outcome("bash", { command: "f() { rm -f x; }; f" }, state), "reject deny");
  assert.equal(await outcome("bash", { command: "git push" }, state, withPolicy([{ effect: "net", verdict: "deny" }])), "reject deny");
  assert.equal(await outcome("bash", { command: "git push" }, state), "allow session-allow");
});

test("a cached reject wins over the policy", async () => {
  const state = granted();
  state.cache.set(`file\0${join(dir, "a")}`, false);
  assert.equal(await outcome("write", { path: "a", content: "" }, state), "reject session-reject");
  state.cache.set(`call\0read\0{"path":"r"}`, false);
  assert.equal(await outcome("read", { path: "r" }, state), "reject session-reject");
  assert.equal(await outcome("read", { path: "other" }, state), "allow policy");
});

test("a cached allow does not cover a protected path, in any form", async () => {
  mkdirSync(join(dir, "cfg"), { recursive: true });
  symlinkSync(join(dir, "cfg"), join(dir, "cfg-link"));
  const state = new SessionState();
  state.cache.set(`file\0${join(dir, "cfg/p.json")}`, true);
  state.cache.set(`execute\0echo x > cfg/p.json`, true);
  const protectedPaths = [join(dir, "cfg-link")];
  assert.equal(await outcome("write", { path: "cfg/p.json", content: "" }, state, { protectedPaths }), "undecided guard may-ask");
  assert.equal(await outcome("bash", { command: "echo x > cfg/p.json" }, state, { protectedPaths }), "undecided guard may-ask");
  state.cache.set(`file\0${join(dir, "cfg/p.json")}`, false);
  assert.equal(await outcome("write", { path: "cfg/p.json", content: "" }, state, { protectedPaths }), "reject session-reject");
});

test("a call is allowed when the policy allows every effect; a call with none is pure", async () => {
  assert.equal(await outcome("bash", { command: "git log" }), "allow pure");
  assert.equal(await outcome("bash", { command: "cat a | git log" }), "allow policy");
  assert.equal(await outcome("bash", { command: "echo x > out" }, new SessionState(), noClassifier), "undecided may-ask");
  assert.equal(await outcome("bash", { command: "echo x > out" }, granted()), "allow policy");
});

test("the strictest effect wins: deny, ask, may-ask, allow", async () => {
  const state = granted();
  assert.equal(await outcome("bash", { command: "echo x > out; git push" }, state, notFlagged), "undecided ask");
  assert.equal(await outcome("bash", { command: "git push; rm $x" }, state, notFlagged), "undecided may-ask ask");
  assert.equal(await outcome("bash", { command: "frob; git push" }, state, notFlagged), "undecided unknown-command ask");
  assert.equal(await outcome("bash", { command: "git push; echo x > out" }, state, withPolicy([{ effect: "write", verdict: "deny" }])), "reject deny");
});

test("an effect that no rule decides, an unknown target, and a possible effect go to the classifier; an ask does not", async () => {
  assert.equal(await outcome("bash", { command: "frob" }, new SessionState(), notFlagged), "allow classifier-allow");
  assert.equal(await outcome("bash", { command: "git push" }, new SessionState(), notFlagged), "undecided ask");
  assert.equal(await outcome("bash", { command: "rm $x y" }, granted(), notFlagged), "allow classifier-allow");
  assert.equal(await outcome("bash", { command: "git $sub" }, new SessionState(), notFlagged), "allow classifier-allow");
  assert.equal(await outcome("bash", { command: "sed -x bad" }, new SessionState(), noClassifier), "undecided may-ask");
  assert.equal(await outcome("bash", { command: "frob" }, new SessionState(), { safeguard: { outcome: "flagged" } }), "reject classifier-reject");
  assert.equal(await outcome("bash", { command: "frob" }, new SessionState(), { ...notFlagged, ...noClassifier }), "undecided unknown-command");
});

test("a possible run may ask; in code a command reads, it asks", async () => {
  const at = join(dir, "runs");
  mkdirSync(at);
  writeFileSync(join(at, "prettier.config.js"), "");
  writeFileSync(join(at, "s.sh"), "prettier --check .\n");
  assert.equal(await outcome("bash", { command: "prettier --check ." }, new SessionState(), { cwd: at, ...noClassifier }), "undecided may-ask");
  assert.equal(await outcome("bash", { command: "zsh s.sh" }, new SessionState(), { cwd: at, ...noClassifier }), "undecided ask");
  assert.equal(await outcome("bash", { command: "prettier --check ." }, new SessionState(), { cwd: dir }), "allow pure");
});

test("the effects of a user's command entry meet the policy", async () => {
  const user = commandsFrom(bundled, { frob: { effects: [{ kind: "run" }] }, deploy: {} });
  const loadAnalyser = async () => analyser(user);
  assert.equal(await outcome("bash", { command: "frob" }, new SessionState(), { loadAnalyser, ...notFlagged }), "undecided ask");
  assert.equal(await outcome("bash", { command: "deploy" }, new SessionState(), { loadAnalyser }), "allow pure");
});

test("a write whose named target is not known is undecided, a formatter's too; one with no target in its data is not", async () => {
  assert.equal(await outcome("bash", { command: 'black "$d"' }, new SessionState(), noClassifier), "undecided guard");
  assert.equal(await outcome("bash", { command: "cargo fmt" }), "allow policy");
});

test("a guard keeps a policy ask: the call prompts, the classifier does not decide it", async () => {
  assert.equal(await outcome("bash", { command: 'black "$d"; git push' }, new SessionState(), notFlagged), "undecided guard ask");
});

test("a user policy rule comes first: an ask of every write prompts for a formatter", async () => {
  assert.equal(await outcome("bash", { command: "black f.py" }, new SessionState(), withPolicy([{ effect: "write", verdict: "ask" }])), "undecided ask");
  assert.equal(await outcome("bash", { command: "black f.py" }), "allow policy");
});

test("a flag raises the counts of the decision, not of the state", async () => {
  const state = new SessionState();
  const d = await decide("bash", { command: "frob" }, state, ctx({ safeguard: { outcome: "flagged" } }));
  assert.deepEqual(d.flags, { consecutive: 1, total: 1 });
  assert.deepEqual(state.flags, { consecutive: 0, total: 0 });
});

test("a failed check leaves the call undecided, with no classifier verdict", async () => {
  const failing = { ...notFlagged, loadAnalyser: async () => Promise.reject(new Error("no parser")) };
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), failing), "undecided error");
});

test("a shell the check does not model leaves every command undecided", async () => {
  const other = { ...under({ shellPath: "/bin/bash" }), ...notFlagged };
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), other), "undecided structure");
  assert.equal(await outcome("bash", { command: "rm -f x" }, new SessionState(), other), "undecided structure");
});

test("pi's command prefix is analysed with the command, and the check does not judge it", async () => {
  const safe = under({ shellPrefix: "export PYTHONUNBUFFERED=1" });
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), safe), "allow policy");
  const { verdict, analysis } = await decide("bash", { command: "cat a | frob" }, new SessionState(), ctx(safe));
  assert.deepEqual(
    verdict.causes.map((c) => [c.code, c.range]),
    [["unknown-command", [8, 12]]],
  );
  assert.deepEqual(
    analysis!.leaves.map((l) => l.name),
    ["cat", "frob"],
  );
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), under({ shellPrefix: "frob" })), "allow policy");
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), under({ shellPrefix: "rm -f x" })), "allow policy");
  assert.equal(await outcome("bash", { command: "cat a" }, new SessionState(), under({ shellPrefix: "path=(/x(N) $path)" })), "allow policy");
});

test("an edit with no replacements is undecided; tool calls meet the policy; an unknown tool is undecided", async () => {
  const state = granted();
  assert.equal(await outcome("edit", { path: "a" }, state), "undecided guard");
  assert.equal(await outcome("edit", { path: "a", edits: [{ oldText: "x", newText: "y" }] }, state), "allow policy");
  assert.equal(await outcome("grep", { pattern: "x" }, state), "allow policy");
  assert.equal(await outcome("frob", {}, state, noClassifier), "undecided unknown-command");
});

test("withoutPrompt rejects an undecided verdict and keeps its causes", () => {
  const causes = [{ code: "unknown-command" as const, text: "t" }];
  assert.deepEqual(withoutPrompt({ allow: undefined, causes }), { allow: false, causes });
  assert.deepEqual(withoutPrompt({ allow: true, causes }), { allow: true, causes });
});

test("a cached allow does not cover a refused leaf that writes a protected path", async () => {
  mkdirSync(join(dir, "guard"), { recursive: true });
  const state = new SessionState();
  state.cache.set(`execute\0ed guard/p.json`, true);
  state.cache.set(`execute\0ed other.json`, true);
  const protectedPaths = [join(dir, "guard")];
  assert.equal(await outcome("bash", { command: "ed guard/p.json" }, state, { protectedPaths, ...noClassifier }), "undecided unknown-command may-ask");
  assert.equal(await outcome("bash", { command: "ed other.json" }, state, { protectedPaths }), "allow session-allow");
});

test("the effects of pi's command prefix are dropped", async () => {
  const { analysis } = await decide("bash", { command: "cat a" }, new SessionState(), ctx(under({ shellPrefix: "echo x > pre.txt" })));
  assert.deepEqual(
    analysis!.effects.map((e) => e.kind),
    ["read"],
  );
});

test("tool calls meet the policy by their effects: a user read deny rejects a read tool call; an unknown tool is unknown", async () => {
  const policy = [{ effect: "read", target: { paths: ["**/*token*"] }, verdict: "deny" as const }, ...DEFAULT_POLICY];
  const noShell = { options: { policy, classifier: false }, loadAnalyser: () => Promise.reject(new Error("no shell")) };
  assert.equal(await outcome("read", { path: join(dir, "gh-token.txt") }, new SessionState(), noShell), "reject deny");
  assert.equal(await outcome("read", { path: join(dir, "a.ts") }, new SessionState(), noShell), "allow policy");
  assert.equal(await outcome("lsp", { operation: "hover" }, new SessionState(), noShell), "undecided unknown-command");
});

test("a remembered leaf drops its own unknowns only, and not past a fixed deny", async () => {
  const state = new SessionState();
  state.remembered.add(leafKey({ name: "frob", words: [{ text: "x", knowledge: "static" }] }));
  state.remembered.add(leafKey({ name: "rm", words: ["-f", "x"].map((text) => ({ text, knowledge: "static" as const })) }));
  assert.equal(await outcome("bash", { command: "frob x" }, state), "allow session-allow pure");
  assert.equal(await outcome("bash", { command: "frob y" }, state, noClassifier), "undecided unknown-command");
  assert.equal(await outcome("bash", { command: "rm -f x" }, state), "reject deny");
  const { analysis } = await decide("bash", { command: "frob x | frob y" }, state, ctx(noClassifier));
  assert.deepEqual(
    analysis!.unknowns.map((u) => [u.code, u.leaf]),
    [["unknown-command", 1]],
  );
});

test("the effects of a remembered leaf skip every policy rule but a deny, and meet the guards", async () => {
  const state = new SessionState();
  state.remembered.add(leafKey({ name: "ed", words: [{ text: "out.txt", knowledge: "static" }] }));
  assert.equal(await outcome("bash", { command: "ed out.txt" }, state), "allow session-allow");
  assert.equal(await outcome("bash", { command: "ed out.txt" }, state, { protectedPaths: [dir], ...noClassifier }), "undecided guard");
  assert.equal(await outcome("bash", { command: "ed out.txt" }, state, withPolicy([{ effect: "write", verdict: "deny" }])), "reject deny");
});

describe("effects on targets", () => {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  git("init", "-q");
  writeFileSync(join(repo, "s.txt"), "x\n");
  writeFileSync(join(repo, "f.py"), "x = 1\n");
  git("add", "s.txt", "f.py");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "x");
  writeFileSync(join(repo, "f.py"), "x = 2\n");
  const at = { cwd: repo, ...noClassifier };
  const repoGrant = () => {
    const state = new SessionState();
    state.scopes.set(repo, compileScope(repo, repo));
    return state;
  };

  test("a granted recoverable write allows; a write of a dirty or ungranted file may ask", async () => {
    assert.equal(await outcome("bash", { command: "echo y > s.txt" }, repoGrant(), at), "allow policy");
    assert.equal(await outcome("bash", { command: "echo y > f.py" }, repoGrant(), at), "undecided may-ask");
    assert.equal(await outcome("bash", { command: "echo y > s.txt" }, new SessionState(), at), "undecided may-ask");
  });

  test("formatters are allowed on unknown and dirty targets; a fix that changes meaning may ask", async () => {
    assert.equal(await outcome("bash", { command: "cargo fmt" }, repoGrant(), at), "allow policy");
    assert.equal(await outcome("bash", { command: "black ." }, repoGrant(), at), "allow policy");
    assert.equal(await outcome("bash", { command: "ruff format f.py" }, repoGrant(), at), "allow policy");
    assert.equal(await outcome("bash", { command: "ruff check --fix f.py" }, repoGrant(), at), "undecided may-ask");
  });

  test("a granted scratch file may be deleted by the command that wrote it", async () => {
    const scratch = join(dir, "scratch");
    mkdirSync(scratch);
    writeFileSync(join(scratch, "old"), "o\n");
    const state = new SessionState();
    state.scopes.set(scratch, compileScope(scratch, scratch));
    const tmp = { cwd: scratch, tmpRoots: [scratch], ...noClassifier };
    assert.equal(await outcome("bash", { command: "echo x > f; rm f" }, state, tmp), "allow policy");
    assert.equal(await outcome("bash", { command: "rm old" }, state, tmp), "undecided may-ask");
  });

  describe("steer", () => {
    const steer = (claimed: string[] = []): SteerEnv => ({ editTool: "edit", tmpRoots: [], fs: nodeFileAccess, claimed: new Set(claimed) });
    const heredoc = { command: "cat > s.txt <<'EOF'\ny\nEOF" };

    test("a steer rejection wins over a policy allow, a session allow and the classifier", async () => {
      assert.equal(await outcome("bash", heredoc, repoGrant(), at), "allow policy");
      assert.equal(await outcome("bash", heredoc, repoGrant(), { ...at, steer: steer() }), "reject steer");
      const cached = new SessionState();
      cached.cache.set(`execute\0echo y > s.txt`, true);
      assert.equal(await outcome("bash", { command: "echo y > s.txt" }, cached, { ...at, steer: steer() }), "reject steer");
      assert.equal(await outcome("bash", { command: "frob > s.txt" }, new SessionState(), { cwd: repo, ...notFlagged }), "allow classifier-allow");
      assert.equal(await outcome("bash", { command: "frob > s.txt" }, new SessionState(), { cwd: repo, ...notFlagged, steer: steer() }), "reject steer");
    });

    test("a remembered leaf is steered", async () => {
      const state = new SessionState();
      state.remembered.add(leafKey({ name: "tee", words: [{ text: "s.txt", knowledge: "static" }] }));
      assert.equal(await outcome("bash", { command: "echo y | tee s.txt" }, state, { ...at, steer: steer() }), "reject steer");
    });

    test("the decision gives the keys to claim; with them claimed the old verdict returns", async () => {
      const state = repoGrant();
      const d = await decide("bash", heredoc, state, ctx({ ...at, steer: steer() }));
      assert.deepEqual(d.claims, [`file\0${repo}/s.txt`]);
      assert.equal(await outcome("bash", heredoc, state, { ...at, steer: steer(d.claims) }), "allow policy");
    });

    test("under a shell the check does not model, nothing is steered", async () => {
      assert.equal(await outcome("bash", heredoc, new SessionState(), { ...at, ...under({ shellPath: "/bin/bash" }), steer: steer() }), "undecided structure");
    });
  });
});
