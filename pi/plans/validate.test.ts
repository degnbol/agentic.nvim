import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { buildGraph } from "./graph.ts";
import type { Change, Plan } from "./schema.ts";
import type { Definition } from "./symbols.ts";
import { checkStale, type ValidateCtx, validateWrite } from "./validate.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "validate-")));
after(() => rmSync(tmp, { recursive: true }));
const root = join(tmp, "repo");
const other = join(tmp, "other");
mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(other);
writeFileSync(join(root, "src/a.ts"), "");
writeFileSync(join(other, "b.ts"), "");

const base = { title: "t", summary: "s" };
const withChanges = (changes: Change[], extra: Partial<Plan> = {}): Plan => ({ ...base, decisions: [{ id: "d1", what: "w", changes }], ...extra });

/** Returns the context of plan `repo:p`, with `plans` loaded besides it, every item changed unless `changed` is given, and the `done` change keys. */
function ctx(changed: string[] = [""], plans: [string, Plan][] = [], definitions: ValidateCtx["definitions"] = new Map(), done: string[] = []): ValidateCtx {
  const registry = new Map([["repo", root], ["other", other]]);
  return { key: "repo:p", owner: "repo", registry, changed: new Set(changed), graph: buildGraph(new Map(plans), new Set(["repo", "other"])), definitions, done: new Set(done) };
}

/** Returns `[pointer, severity]` of each issue. */
const brief = (plan: Plan, c = ctx()) => validateWrite(plan, c).map((i) => [i.pointer, i.severity]);

describe("cross-field rules", () => {
  const cases: [string, Plan, string[]][] = [
    ["hypothetical needs priority 3", { ...base, kind: "bug", evidence: "hypothetical", priority: 2 }, ["/priority"]],
    ["hypothetical with priority 3", { ...base, kind: "bug", evidence: "hypothetical", priority: 3 }, []],
    ["evidence only for bugs", { ...base, kind: "feature", evidence: "observed" }, ["/evidence"]],
    ["a change needs what, path or symbol", withChanges([{ id: "c1", kind: "add" }]), ["/decisions/d1/changes/c1"]],
    ["signature needs symbol", withChanges([{ id: "c1", kind: "add", path: "src/n.ts", signature: "f()" }]), ["/decisions/d1/changes/c1/signature"]],
    ["signature not on remove", withChanges([{ id: "c1", kind: "remove", path: "src/a.ts", symbol: "f", signature: "f()" }]), ["/decisions/d1/changes/c1/signature"]],
    ["to only on move", withChanges([{ id: "c1", kind: "modify", path: "src/a.ts", to: "src/b.ts" }]), ["/decisions/d1/changes/c1/to"]],
    ["move needs to", withChanges([{ id: "c1", kind: "move", path: "src/a.ts" }]), ["/decisions/d1/changes/c1"]],
    ["ids are unique in the plan", withChanges([{ id: "d1", what: "x" }]), ["/decisions/d1/changes"]],
    ["ids are unique across alternatives", { ...base, decisions: [{ id: "d1", what: "w", alternatives: [{ id: "a1", option: "o" }, { id: "a1", option: "p" }] }] }, ["/decisions/d1/alternatives"]],
    ["an open decision needs an issue", { ...base, decisions: [{ id: "d1", reason: "r" }] }, ["/decisions/d1"]],
    ["a settled decision may keep its issue", { ...base, decisions: [{ id: "d1", what: "w", issue: "i" }] }, []],
    ["an open decision holds no changes", { ...base, decisions: [{ id: "d1", issue: "i", changes: [{ id: "c1", what: "x" }] }] }, ["/decisions/d1/changes"]],
    ["absolute paths", withChanges([{ id: "c1", what: "x", path: "/etc/hosts" }]), ["/decisions/d1/changes/c1/path"]],
    ["a .. segment", withChanges([{ id: "c1", what: "x", path: "other:../x" }]), ["/decisions/d1/changes/c1/path"]],
  ];
  for (const [name, plan, pointers] of cases) test(name, () => assert.deepEqual(validateWrite(plan, ctx()).map((i) => i.pointer), pointers));
});

test("a global plan stores paths with <repo>: or ~/", () => {
  const plan = withChanges([{ id: "c1", kind: "modify", path: "src/a.ts" }, { id: "c2", kind: "modify", path: "repo:src/a.ts" }]);
  const global = { ...ctx(), key: "p", owner: undefined };
  assert.deepEqual(validateWrite(plan, global).map((i) => [i.pointer, i.severity]), [["/decisions/d1/changes/c1/path", "error"]]);
});

describe("needs", () => {
  test("unknown, self, and ids that are not changes or decisions", () => {
    const plan: Plan = {
      ...base,
      outcome: [{ id: "o1", behaviour: "b" }],
      decisions: [
        { id: "d1", what: "w", alternatives: [{ id: "a1", option: "o" }], changes: [{ id: "c1", what: "x", needs: ["d2", "c1", "zz", "d1", "o1", "a1", "q/c1"] }] },
        { id: "d2", issue: "?" },
      ],
    };
    assert.deepEqual(
      validateWrite(plan, ctx()).map((i) => i.pointer),
      ["c1", "zz", "o1", "a1"].map((id) => `/decisions/d1/changes/c1/needs/${id}`),
    );
  });
  test("a cycle across two decisions is one issue with its members", () => {
    const plan: Plan = {
      ...base,
      decisions: [
        { id: "d1", what: "w", changes: [{ id: "c1", what: "x", needs: ["c3"] }, { id: "c2", what: "x", needs: ["c1"] }] },
        { id: "d2", what: "w", changes: [{ id: "c3", what: "x", needs: ["c2"] }, { id: "c4", what: "x", needs: ["c3"] }] },
      ],
    };
    const issues = validateWrite(plan, ctx());
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /c1, c2, c3$/);
  });
});

describe("existence", () => {
  test("by kind and symbol", () => {
    const plan = withChanges([
      { id: "c1", kind: "add", path: "src/new.ts" },
      { id: "c2", kind: "modify", path: "src/gone.ts" },
      { id: "c3", kind: "move", path: "src/a.ts", to: "src/elsewhere.ts" },
      { id: "c4", kind: "add", path: "src/gone.ts", symbol: "f" },
      { id: "c5", kind: "modify", path: "src/new.ts", symbol: "f" },
      { id: "c6", kind: "remove", path: "other:b.ts" },
      { id: "c7", kind: "remove", path: "nowhere:b.ts" },
    ], { outcome: [{ id: "o1", behaviour: "b", test: "src/a.test.ts" }] });
    assert.deepEqual(brief(plan), [
      ["/decisions/d1/changes/c2/path", "error"],
      ["/decisions/d1/changes/c4/path", "error"],
      ["/decisions/d1/changes/c7/path", "warning"],
      ["/outcome/o1/test", "error"],
    ]);
  });
  test("only on changed items", () => {
    const plan = withChanges([{ id: "c1", kind: "modify", path: "src/gone.ts" }, { id: "c2", kind: "modify", path: "src/gone2.ts" }], {
      outcome: [{ id: "o1", behaviour: "b", test: "src/gone.test.ts" }],
    });
    assert.deepEqual(brief(plan, ctx(["/decisions/d1/changes/c2"])), [["/decisions/d1/changes/c2/path", "error"]]);
    assert.deepEqual(brief(plan, ctx([])), []);
    assert.deepEqual(brief(plan, ctx(["/outcome/o1"])), [["/outcome/o1/test", "error"]]);
  });
  test("@path inclusions in changed prose", () => {
    const plan = withChanges([{ id: "c1", what: "per @src/a.ts and @docs/x.md#usage" }]);
    assert.deepEqual(brief(plan), [["/decisions/d1/changes/c1/what", "error"]]);
    assert.deepEqual(brief(plan, ctx(["/outcome"])), []);
  });
  test("created by a plan reached through after, transitively", () => {
    const creator = withChanges([{ id: "c1", kind: "add", path: "src/made.ts" }, { id: "c2", kind: "add", path: "other:made.ts" }]);
    const middle: Plan = { ...base, relations: [{ id: "r1", type: "after", plan: "creator" }] };
    const plan = withChanges([{ id: "c1", kind: "modify", path: "src/made.ts" }, { id: "c2", kind: "modify", path: "other:made.ts" }], {
      relations: [{ id: "r1", type: "after", plan: "middle" }],
    });
    assert.deepEqual(brief(plan, ctx([""], [["repo:creator", creator], ["repo:middle", middle]])), []);
    assert.deepEqual(brief(plan, ctx([""], [["repo:creator", creator], ["repo:middle", base]])).length, 2);
  });
  test("created by a plan whose change a change needs", () => {
    const creator = withChanges([{ id: "c1", kind: "add", path: "src/made.ts" }]);
    const plan = withChanges([{ id: "c1", kind: "modify", path: "src/made.ts", needs: ["creator/c1"] }]);
    assert.deepEqual(brief(plan, ctx([""], [["repo:creator", creator]])), []);
  });
  test("an add path of a plan in another repo resolves against that repo", () => {
    const creator = withChanges([{ id: "c1", kind: "add", path: "made.ts" }]);
    const plan = withChanges([{ id: "c1", kind: "modify", path: "other:made.ts" }, { id: "c2", kind: "modify", path: "made.ts" }], {
      relations: [{ id: "r1", type: "after", plan: "other:creator" }],
    });
    assert.deepEqual(brief(plan, ctx([""], [["other:creator", creator]])), [["/decisions/d1/changes/c2/path", "error"]]);
  });
});

test("checkStale warns on missing paths of remove, modify and move changes", () => {
  const plan = withChanges([
    { id: "c1", kind: "modify", path: "src/gone.ts" },
    { id: "c2", kind: "add", path: "src/new.ts" },
    { id: "c3", kind: "move", path: "src/new.ts", to: "src/x.ts" },
    { id: "c4", kind: "remove", path: "src/a.ts" },
  ]);
  assert.deepEqual(checkStale(plan, ctx([])).map((i) => [i.pointer, i.severity]), [["/decisions/d1/changes/c1/path", "warning"]]);
});

test("a done change has no stale warning, and an update of it passes", () => {
  const plan = withChanges([{ id: "c1", kind: "remove", path: "src/gone.ts", symbol: "f" }]);
  const definitions: ValidateCtx["definitions"] = new Map([[join(root, "src/gone.ts"), []]]);
  assert.deepEqual(checkStale(plan, ctx([], [], definitions)).map((i) => i.pointer), ["/decisions/d1/changes/c1/path", "/decisions/d1/changes/c1/symbol"]);
  assert.deepEqual(checkStale(plan, ctx([], [], definitions, ["repo:p/c1"])), []);
  assert.deepEqual(validateWrite(plan, ctx(["/decisions/d1/changes/c1"], [], definitions, ["repo:p/c1"])), []);
});

describe("symbols", () => {
  const definition = (qualified: string): Definition => ({ name: qualified, qualified, kind: "function", line: 1, signature: "" });
  const definitions: ValidateCtx["definitions"] = new Map([
    [join(root, "src/a.ts"), ["alpha", "beta", "Foo.bar", "Foo.baz", "gamma"].map(definition)],
    [join(other, "b.ts"), undefined],
  ]);
  const plan = withChanges([
    { id: "c1", kind: "modify", path: "src/a.ts", symbol: "Foo.bar" },
    { id: "c2", kind: "remove", path: "src/a.ts", symbol: "Foo.ba" },
    { id: "c3", kind: "move", path: "src/a.ts", symbol: "nope", to: "src/b.ts" },
    { id: "c4", kind: "add", path: "src/a.ts", symbol: "nope" },
    { id: "c5", kind: "modify", path: "other:b.ts", symbol: "f" },
    { id: "c6", kind: "modify", path: "src/x.ts", symbol: "f" },
  ]);
  test("a remove, modify or move symbol must exist in its path", () => {
    const issues = validateWrite(plan, ctx([""], [], definitions)).filter((i) => i.pointer.endsWith("/symbol"));
    assert.deepEqual(issues.map((i) => [i.pointer, i.severity]), [
      ["/decisions/d1/changes/c2/symbol", "error"],
      ["/decisions/d1/changes/c3/symbol", "error"],
      ["/decisions/d1/changes/c5/symbol", "warning"],
    ]);
    assert.deepEqual(issues[0].candidates, ["Foo.bar", "Foo.baz", "alpha"]);
  });
  test("only on changed items", () => {
    const issues = validateWrite(plan, ctx(["/decisions/d1/changes/c2"], [], definitions)).filter((i) => i.pointer.endsWith("/symbol"));
    assert.deepEqual(issues.map((i) => i.pointer), ["/decisions/d1/changes/c2/symbol"]);
  });
  test("checkStale warns on a missing symbol, not on an unsupported language", () => {
    const issues = checkStale(plan, ctx([], [], definitions)).filter((i) => i.pointer.endsWith("/symbol"));
    assert.deepEqual(issues.map((i) => [i.pointer, i.severity]), [
      ["/decisions/d1/changes/c2/symbol", "warning"],
      ["/decisions/d1/changes/c3/symbol", "warning"],
    ]);
  });
});
