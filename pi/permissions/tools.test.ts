import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decide } from "./decide.ts";
import { DEFAULT_POLICY } from "./policy.ts";
import { SessionState } from "./state.ts";
import { toolEffects } from "./tools.ts";

const cwd = "/work/repo";

test("toolEffects gives the effects of pi's tools, on absolute paths", () => {
  assert.deepEqual(toolEffects("read", { path: "src/a.ts" }, cwd), { effects: [{ kind: "read", path: "/work/repo/src/a.ts" }] });
  assert.deepEqual(toolEffects("write", { path: "../b", content: "" }, cwd), { effects: [{ kind: "write", mode: "truncate", path: "/work/b" }] });
  assert.deepEqual(toolEffects("grep", { pattern: "x" }, cwd), { effects: [{ kind: "read", dir: "/work/repo" }] });
  assert.deepEqual(toolEffects("find", { pattern: "*.ts", path: "src" }, cwd), { effects: [{ kind: "read", dir: "/work/repo/src" }] });
  assert.deepEqual(toolEffects("ls", {}, cwd), { effects: [{ kind: "read", dir: "/work/repo" }] });
  assert.deepEqual(toolEffects("bash", { command: "ls" }, cwd), { command: "ls", effects: [] });
});

test("an edit keeps its replacements when they are a non-empty list of replacements", () => {
  const edits = [{ oldText: "a", newText: "b" }];
  assert.deepEqual(toolEffects("edit", { path: "/x/a.ts", edits }, cwd), { effects: [{ kind: "write", mode: "modify", path: "/x/a.ts", replacements: edits }] });
  for (const bad of [[], [{ oldText: 1, newText: "b" }], "x"]) {
    assert.deepEqual(toolEffects("edit", { path: "/x/a.ts", edits: bad }, cwd), { effects: [{ kind: "write", mode: "modify", path: "/x/a.ts" }] }, JSON.stringify(bad));
  }
});

test("a bundled reader reads with no target, only when it is bundled", () => {
  assert.deepEqual(toolEffects("plan_query", { op: "list" }, cwd, true), { effects: [{ kind: "read" }] });
  assert.deepEqual(toolEffects("usage_info", {}, cwd, true), { effects: [{ kind: "read" }] });
  for (const name of ["plan_query", "usage_info", "plan_edit"]) assert.equal(toolEffects(name, {}, cwd), undefined, name);
});

test("a tool that pi does not provide takes its declared effects, all valid; store only when bundled", () => {
  const get = { kind: "net", mode: "get", host: "example.com" };
  const store = { kind: "write", mode: "modify", dirs: ["/s"], store: true };
  assert.deepEqual(toolEffects("web_fetch", {}, cwd, false, [get]), { effects: [{ kind: "net", mode: "get", host: "example.com" }] });
  assert.deepEqual(toolEffects("web_fetch", {}, cwd, false, [{ kind: "read", path: "/a" }, { kind: "write", mode: "truncate", paths: ["/b", "/c"] }]), {
    effects: [
      { kind: "read", path: "/a" },
      { kind: "write", mode: "truncate", path: "/b" },
      { kind: "write", mode: "truncate", path: "/c" },
    ],
  });
  assert.deepEqual(toolEffects("t", {}, cwd, false, [{ kind: "write", mode: "delete" }]), { effects: [{ kind: "write", mode: "delete" }] });
  assert.deepEqual(toolEffects("plan_edit", {}, cwd, true, [store]), { effects: [{ kind: "write", mode: "modify", dir: "/s", store: true }] });
  assert.deepEqual(toolEffects("plan_edit", {}, cwd, false, [store]), { effects: [{ kind: "write", mode: "modify", dir: "/s" }] });
  for (const declared of [[], [{ kind: "fetch", paths: [] }], [{ kind: "read", path: "rel" }], [get, null], [{ ...get, extra: 1 }], ["net"]]) {
    assert.equal(toolEffects("web_fetch", {}, cwd, false, declared), undefined, JSON.stringify(declared));
  }
  assert.deepEqual(toolEffects("bash", { command: "ls" }, cwd, false, [get]), { command: "ls", effects: [] });
  assert.equal(toolEffects("read", {}, cwd, false, [get]), undefined);
});

test("toolEffects resolves a path as pi does", () => {
  const paths = ["@a", "~", "~/a", "file:///x/a", "a\u00A0b"].map((path) => toolEffects("read", { path }, cwd)!.effects[0]!.path);
  assert.deepEqual(paths, ["/work/repo/a", homedir(), `${homedir()}/a`, "/x/a", "/work/repo/a b"]);
});

test("toolEffects gives undefined for an unknown tool or invalid input", () => {
  for (const [name, input] of [
    ["lsp", { operation: "hover" }],
    ["powershell", { command: "ls" }],
    ["bash", { command: 1 }],
    ["read", {}],
    ["grep", { pattern: "x", path: 2 }],
  ] as const) {
    assert.equal(toolEffects(name, input, cwd), undefined, name);
  }
});

test("tool calls meet the policy by their effects: a user read deny rejects a read tool call; an unknown tool is no-allow", async () => {
  const policy = [{ effect: "read", target: { paths: ["**/*token*"] }, verdict: "deny" as const }, ...DEFAULT_POLICY];
  const ctx = { cwd, options: { policy, classifier: false }, loadShell: () => Promise.reject(new Error("no shell")), tmpRoots: [], protectedPaths: [] };
  const verdict = async (tool: string, input: Record<string, unknown>) => {
    const { verdict } = await decide(tool, input, new SessionState(), ctx);
    return [verdict.allow, ...verdict.causes.map((c) => c.code)];
  };
  assert.deepEqual(await verdict("read", { path: join(cwd, "gh-token.txt") }), [false, "deny"]);
  assert.deepEqual(await verdict("read", { path: join(cwd, "a.ts") }), [true, "policy"]);
  assert.deepEqual(await verdict("lsp", { operation: "hover" }), [undefined, "no-allow"]);
});
