import assert from "node:assert/strict";
import { homedir } from "node:os";
import { test } from "node:test";
import { toolTarget } from "./tools.ts";

const cwd = "/work/repo";

test("toolTarget gives the kind and absolute paths of pi's tools", () => {
  assert.deepEqual(toolTarget("read", { path: "src/a.ts" }, cwd), { kind: "read", paths: ["/work/repo/src/a.ts"] });
  assert.deepEqual(toolTarget("edit", { path: "/x/a.ts", edits: [] }, cwd), { kind: "edit", paths: ["/x/a.ts"] });
  assert.deepEqual(toolTarget("write", { path: "../b", content: "" }, cwd), { kind: "write", paths: ["/work/b"] });
  assert.deepEqual(toolTarget("grep", { pattern: "x" }, cwd), { kind: "search", paths: ["/work/repo"] });
  assert.deepEqual(toolTarget("find", { pattern: "*.ts", path: "src" }, cwd), { kind: "search", paths: ["/work/repo/src"] });
  assert.deepEqual(toolTarget("ls", {}, cwd), { kind: "search", paths: ["/work/repo"] });
  assert.deepEqual(toolTarget("bash", { command: "ls" }, cwd), { kind: "execute", command: "ls", paths: [] });
});

test("toolTarget gives a bundled tool its kind only when it is bundled", () => {
  assert.deepEqual(toolTarget("plan_query", { op: "list" }, cwd, true), { kind: "read", paths: [] });
  assert.deepEqual(toolTarget("plan_edit", { ops: [{ op: "set" }] }, cwd, true), { kind: "plan", paths: [] });
  assert.deepEqual(toolTarget("usage_info", {}, cwd, true), { kind: "read", paths: [] });
  for (const name of ["plan_query", "plan_edit", "usage_info"]) assert.deepEqual(toolTarget(name, {}, cwd), { kind: "other", paths: [] }, name);
  assert.deepEqual(toolTarget("lsp", {}, cwd, true), { kind: "other", paths: [] });
});

test("toolTarget takes a declared target only for a tool it does not know, only fetch with no paths, all equal", () => {
  const fetch = { kind: "fetch", paths: [] };
  const other = { kind: "other", paths: [] };
  assert.deepEqual(toolTarget("web_fetch", {}, cwd, false, [fetch]), fetch);
  assert.deepEqual(toolTarget("web_fetch", {}, cwd, false, [fetch, { kind: "fetch", paths: [] }]), fetch);
  for (const [name, declared] of [
    ["web_fetch", []],
    ["web_fetch", [{ kind: "read", paths: [] }]],
    ["web_fetch", [{ kind: "fetch", paths: ["/x"] }]],
    ["web_fetch", [{ kind: "fetch", paths: [], extra: 1 }]],
    ["web_fetch", [fetch, { kind: "read", paths: [] }]],
    ["web_fetch", ["fetch"]],
    ["web_fetch", [null]],
  ] as const) {
    assert.deepEqual(toolTarget(name, {}, cwd, false, declared), other, JSON.stringify(declared));
  }
  assert.deepEqual(toolTarget("bash", { command: "ls" }, cwd, false, [fetch]), { kind: "execute", command: "ls", paths: [] });
  assert.deepEqual(toolTarget("read", {}, cwd, false, [fetch]), other);
  assert.deepEqual(toolTarget("plan_query", {}, cwd, true, [fetch]), { kind: "read", paths: [] });
});

test("toolTarget resolves a path as pi does", () => {
  const paths = ["@a", "~", "~/a", "file:///x/a", "a\u00A0b"].map((path) => toolTarget("read", { path }, cwd).paths[0]);
  assert.deepEqual(paths, ["/work/repo/a", homedir(), `${homedir()}/a`, "/x/a", "/work/repo/a b"]);
});

test("toolTarget gives kind other for an unknown tool or invalid input", () => {
  for (const [name, input] of [
    ["lsp", { operation: "hover" }],
    ["powershell", { command: "ls" }],
    ["bash", { command: 1 }],
    ["read", {}],
    ["grep", { pattern: "x", path: 2 }],
  ] as const) {
    assert.deepEqual(toolTarget(name, input, cwd), { kind: "other", paths: [] }, name);
  }
});
