import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type ChangeCtx, changeStates, openDecisions, order, pathRefs, planHash, reviewed, size, stage } from "./derive.ts";
import type { Change, Plan } from "./schema.ts";

const base = { title: "t", summary: "s" };

/** Returns a plan with one decision `d1` holding `changes`. */
function withChanges(changes: Change[], extra: Partial<Plan> = {}): Plan {
  return { ...base, decisions: [{ id: "d1", what: "w", changes }], ...extra };
}

describe("stage", () => {
  const cases: [string, Plan, string][] = [
    ["no decisions", base, "problem"],
    ["a decision without changes", { ...base, decisions: [{ id: "d1", what: "w" }] }, "problem"],
    ["a change without path", withChanges([{ id: "c1", what: "x" }]), "draft"],
    ["an open decision", { ...withChanges([{ id: "c1", path: "a" }]), decisions: [{ id: "d1", what: "w", changes: [{ id: "c1", path: "a" }] }, { id: "d2", issue: "?" }] }, "draft"],
    ["a symbol add without signature", withChanges([{ id: "c1", kind: "add", path: "a", symbol: "f" }]), "settled"],
    ["a symbol add with signature", withChanges([{ id: "c1", kind: "add", path: "a", symbol: "f", signature: "f()" }]), "spec"],
    ["a symbol modify without signature", withChanges([{ id: "c1", kind: "modify", path: "a", symbol: "f" }]), "spec"],
    ["a symbol remove without signature", withChanges([{ id: "c1", kind: "remove", path: "a", symbol: "f" }]), "spec"],
  ];
  for (const [name, plan, expected] of cases) test(name, () => assert.equal(stage(plan), expected));
});

describe("planHash", () => {
  const plan: Plan = {
    ...base,
    decisions: [
      { id: "d1", what: "w", changes: [{ id: "c1", path: "a", needs: ["c2", "d2"] }, { id: "c2", path: "b" }] },
      { id: "d2", issue: "?", alternatives: [{ id: "a1", option: "x" }, { id: "a2", option: "y" }] },
    ],
  };
  const reordered: Plan = {
    decisions: [
      { alternatives: [{ option: "y", id: "a2" }, { id: "a1", option: "x" }], issue: "?", id: "d2" },
      { id: "d1", what: "w", changes: [{ id: "c2", path: "b" }, { needs: ["d2", "c2"], path: "a", id: "c1" }] },
    ],
    summary: "s",
    title: "t",
  };
  test("stable under key order and list order", () => assert.equal(planHash(reordered), planHash(plan)));
  test("changes with content", () => assert.notEqual(planHash({ ...plan, title: "u" }), planHash(plan)));
  test("reviewed ignores review itself", () => {
    assert.equal(reviewed({ ...plan, review: { date: "2026-01-01", hash: planHash(plan) } }), true);
    assert.equal(reviewed({ ...plan, title: "u", review: { date: "2026-01-01", hash: planHash(plan) } }), false);
  });
});

describe("pathRefs and size", () => {
  const settled = withChanges([{ id: "c1", kind: "move", path: "a.ts", to: "b.ts", what: "see @docs/x.md#usage and @dotfiles:y.md." }]).decisions!;
  const plan: Plan = {
    ...base,
    decisions: [...settled, { id: "d2", issue: "per @i.md", alternatives: [{ id: "a1", option: "@o.md", reason: "@r.md" }] }],
    outcome: [{ id: "o1", behaviour: "works, `@not/a/token`", test: "a.test.ts" }],
    background: "From @~/notes.md and @a.ts",
  };
  test("path fields and @ inclusions with their pointers", () => {
    assert.deepEqual(pathRefs(plan), [
      { pointer: "/decisions/d1/changes/c1/path", path: "a.ts" },
      { pointer: "/decisions/d1/changes/c1/to", path: "b.ts" },
      { pointer: "/outcome/o1/test", path: "a.test.ts" },
      { pointer: "/background", path: "~/notes.md" },
      { pointer: "/background", path: "a.ts" },
      { pointer: "/decisions/d2/issue", path: "i.md" },
      { pointer: "/decisions/d2/alternatives/a1/option", path: "o.md" },
      { pointer: "/decisions/d2/alternatives/a1/reason", path: "r.md" },
      { pointer: "/decisions/d1/changes/c1/what", path: "docs/x.md" },
      { pointer: "/decisions/d1/changes/c1/what", path: "dotfiles:y.md" },
    ]);
  });
  test("size counts distinct paths", () => assert.deepEqual(size(plan), { decisions: 2, changes: 1, paths: 9 }));
});

describe("changeStates", () => {
  const ctx = (done: string[] = [], gates: string[] = []): ChangeCtx => ({
    key: "r:p",
    gates,
    isDone: (key) => done.includes(key),
    needKey: (need) => ({ "q/c1": "r:q/c1", "q/c2": "r:q/c2" })[need],
  });
  const plan = withChanges([
    { id: "c1", what: "x" },
    { id: "c2", what: "x", needs: ["c1"] },
    { id: "c3", what: "x", needs: ["q/c1"] },
    { id: "c4", what: "x", needs: ["c3"] },
    { id: "c5", what: "x", needs: ["q/gone"] },
  ]);
  const summary = (c: ChangeCtx) => Object.fromEntries([...changeStates(plan, c)].map(([id, s]) => [id, s.waits.length ? s.waits : s.state]));

  test("an in-plan need orders but does not block; an undone change of another plan blocks, also through an in-plan need", () => {
    assert.deepEqual(summary(ctx()), { c1: "ready", c2: "ready", c3: ["r:q/c1"], c4: ["r:q/c1"], c5: ["q/gone"] });
  });
  test("done from isDone; a done need of another plan unblocks; a done change does not pass on what it waited on", () => {
    assert.deepEqual(summary(ctx(["r:p/c1", "r:q/c1"])), { c1: "done", c2: "ready", c3: "ready", c4: "ready", c5: ["q/gone"] });
    assert.deepEqual(summary(ctx(["r:p/c3"])), { c1: "ready", c2: "ready", c3: "done", c4: "ready", c5: ["q/gone"] });
  });
  test("the gates of the plan block every undone change", () => {
    assert.deepEqual(summary(ctx(["r:p/c1"], ["r:z"])), { c1: "done", c2: ["r:z"], c3: ["r:q/c1", "r:z"], c4: ["r:q/c1", "r:z"], c5: ["q/gone", "r:z"] });
  });
});

describe("open decisions and order", () => {
  const plan: Plan = {
    ...base,
    decisions: [
      { id: "d1", what: "w", changes: [{ id: "c10", what: "x", needs: ["c2"] }, { id: "c2", what: "x", needs: ["d3", "zz"] }] },
      { id: "d2", what: "w", changes: [{ id: "c3", what: "x", needs: ["c10", "d4"] }, { id: "c4", what: "x", needs: ["d1"] }, { id: "c5", what: "x", needs: ["c4"] }, { id: "c1", what: "x", needs: ["c4"] }] },
      { id: "d3", issue: "?" },
      { id: "d4", issue: "?" },
    ],
  };
  test("blocked by open decisions through a change chain; a settled decision does not block", () => {
    const states = changeStates(plan, { key: "p", gates: [], isDone: () => false, needKey: () => undefined });
    const blocked = [...states].filter(([, s]) => s.state === "blocked").map(([id, s]) => [id, s.waits]);
    assert.deepEqual(blocked, [["c10", ["d3"]], ["c2", ["d3"]], ["c3", ["d3", "d4"]]]);
  });
  test("openDecisions", () => assert.deepEqual(openDecisions(plan).map((d) => d.id), ["d3", "d4"]));
  test("order: needed first, ties in natural id order; groups by their least id", () => {
    assert.deepEqual(order(plan), [["c4", "c1", "c5"], ["c2", "c10", "c3"]]);
  });
  test("no needs, no order", () => assert.deepEqual(order(withChanges([{ id: "c1", what: "x" }, { id: "c2", what: "y" }])), []));
});
