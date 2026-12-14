import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildGraph, dependents, effects, graphIssues, gates, influence, topoOrder, tracks } from "./graph.ts";
import type { Change, Plan, Relation } from "./schema.ts";

/** Returns a plan with decision `d1` holding the changes `[id, needs]`, and the relations of {@link plan}. */
function withNeeds(needs: [string, string[]][], relations: [Relation["type"], string][] = []): Plan {
  const changes = needs.map(([id, n]): Change => ({ id, what: "x", ...(n.length && { needs: n }) }));
  return { ...plan(relations), decisions: [{ id: "d1", what: "w", changes }] };
}

/** Returns a plan with the relations `[type, target]`, ids r1, r2, … */
function plan(relations: [Relation["type"], string][] = [], priority?: 1 | 2 | 3): Plan {
  return {
    title: "t",
    summary: "s",
    ...(priority && { priority }),
    relations: relations.map(([type, target], i) => ({ id: `r${i + 1}`, type, plan: target })),
  };
}

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

describe("topoOrder", () => {
  test("edges first, ties by compare", () => {
    assert.deepEqual(topoOrder(["c", "b", "a", "d"], [["c", "a"]], byKey), { order: ["b", "c", "a", "d"], cycles: [] });
  });
  test("cycle members come last; nodes after a cycle still sort", () => {
    const got = topoOrder(["a", "b", "c", "d", "e"], [["c", "b"], ["b", "c"], ["b", "e"], ["a", "d"], ["a", "a"]], byKey);
    assert.deepEqual(got, { order: ["a", "d", "e", "b", "c"], cycles: [["b", "c"]] });
  });
  test("two disjoint cycles", () => {
    const got = topoOrder(["a", "b", "c", "d", "e", "x"], [["a", "b"], ["b", "a"], ["c", "d"], ["d", "e"], ["e", "c"]], byKey);
    assert.deepEqual(got.cycles, [["a", "b"], ["c", "d", "e"]]);
    assert.deepEqual(got.order, ["x", "a", "b", "c", "d", "e"]);
  });
});

describe("buildGraph", () => {
  test("a bare id resolves to the plan's own store, then the global store", () => {
    const plans = new Map([
      ["r1:a", plan([["after", "b"], ["after", "c"], ["after", "r2:b"], ["after", "zz"], ["after", "gone:x"]])],
      ["r1:b", plan()],
      ["r2:b", plan()],
      ["b", plan()],
      ["c", plan([["after", "b"]])],
    ]);
    const graph = buildGraph(plans, new Set(["r1", "r2"]));
    assert.deepEqual(
      graph.edges.map((e) => [e.from, e.to]),
      [["r1:a", "r1:b"], ["r1:a", "c"], ["r1:a", "r2:b"], ["c", "b"]],
    );
    assert.deepEqual(graph.unknown.map((e) => e.to), ["zz"]);
    assert.deepEqual(graph.external.map((e) => e.to), ["gone:x"]);
  });
});

describe("graphIssues", () => {
  test("unknown target, unregistered repo, self, conflicts on both sides, after cycle members", () => {
    const plans = new Map([
      ["a", plan([["after", "b"], ["conflicts", "c"]])],
      ["b", plan([["after", "a"], ["after", "b"]])],
      ["c", plan([["conflicts", "a"], ["after", "nope"], ["after", "other:x"]])],
    ]);
    const issues = graphIssues(buildGraph(plans, new Set()));
    assert.deepEqual(
      issues.map((i) => [i.plan, i.pointer, i.severity]),
      [
        ["c", "/relations/r2", "error"],
        ["c", "/relations/r3", "warning"],
        ["b", "/relations/r2", "error"],
        ["c", "/relations/r1", "error"],
        ["a", "/relations", "error"],
      ],
    );
    assert.match(issues.at(-1)!.message, /a, b$/);
  });
});

describe("queries", () => {
  const plans = new Map([
    ["a", plan([], 3)],
    ["b", plan([["after", "a"]], 1)],
    ["c", plan([["after", "b"]], 2)],
    ["d", plan([["only_with", "b"]], 2)],
    ["e", plan([["affected_by", "a"], ["conflicts", "f"]])],
    ["f", plan([["superseded_by", "a"]])],
    ["g", plan([["after", "x:y"]])],
    ["h", plan([["after", "a"]], 1)],
  ]);
  const graph = buildGraph(plans, new Set());

  test("gates: after, conflicts either way, unregistered targets", () => {
    assert.deepEqual([...plans.keys()].filter((key) => !gates(graph, key).length), ["a", "d"]);
  });
  test("dependents are transitive over after and only_with", () => {
    assert.deepEqual(dependents(graph, "a"), ["b", "c", "d", "h"]);
    assert.deepEqual(dependents(graph, "c"), []);
  });
  test("influence", () => {
    assert.deepEqual(influence(graph, "a"), { dependents: 4, affected: 2 });
    assert.deepEqual(influence(graph, "e"), { dependents: 0, affected: 1 });
  });
  test("tracks: after order, ties by priority then key; only_with does not order", () => {
    assert.deepEqual(tracks(graph), [["d", "a", "b", "h", "c"]]);
  });
});

describe("needs on changes of other plans", () => {
  const issues = (plans: [string, Plan][], repos: string[] = []) =>
    graphIssues(buildGraph(new Map(plans), new Set(repos))).map((i) => [i.plan, i.pointer, i.severity, i.message]);

  test("a need resolves as a relation target; a missing plan or change is an error; an unloaded repo warns", () => {
    const got = issues(
      [
        ["r:a", withNeeds([["c1", ["b/c1", "b/c9", "zz/c1", "gone:x/c1", "r:b/c1"]]])],
        ["r:b", withNeeds([["c1", []]])],
      ],
      ["r"],
    );
    assert.deepEqual(got, [
      ["r:a", "/decisions/d1/changes/c1/needs/b/c9", "error", "Plan r:b has no change c9"],
      ["r:a", "/decisions/d1/changes/c1/needs/zz/c1", "error", 'No plan "zz"'],
      ["r:a", "/decisions/d1/changes/c1/needs/gone:x/c1", "warning", 'The repo of "gone:x" is not registered or its root is missing; the need is unchecked'],
    ]);
  });
  test("a cycle of needs across plans is an error; needs both ways between other changes are not", () => {
    const cyclic = issues([
      ["a", withNeeds([["c1", ["b/c1"]], ["c2", ["b/c2"]]])],
      ["b", withNeeds([["c1", ["c2"]], ["c2", ["a/c1"]]])],
    ]);
    assert.equal(cyclic.length, 1);
    assert.match(String(cyclic[0][3]), /needs cycle across plans.*: a\/c1, b\/c1, b\/c2$/);
    assert.deepEqual(issues([["a", withNeeds([["c1", ["b/c1"]], ["c2", []]])], ["b", withNeeds([["c1", []], ["c2", ["a/c2"]]])]]), []);
  });
  test("after counts as needing every change: a need against it is a deadlock", () => {
    const got = issues([
      ["a", withNeeds([["c1", []]], [["after", "b"]])],
      ["b", withNeeds([["c1", ["a/c1"]]])],
    ]);
    assert.deepEqual(got.map((i) => [i[0], i[1]]), [["b", "/decisions/d1/changes/c1/needs/a/c1"]]);
  });
  test("dependents and tracks count needs", () => {
    const graph = buildGraph(new Map([["a", withNeeds([["c1", ["b/c1"]]])], ["b", withNeeds([["c1", []]])], ["c", withNeeds([["c1", ["a/c1"]]])]]), new Set());
    assert.deepEqual(dependents(graph, "b"), ["a", "c"]);
    assert.deepEqual(tracks(graph), [["b", "a", "c"]]);
  });
  test("complete removes the needs on the plan; drop also opens a decision", () => {
    const graph = buildGraph(new Map([["a", withNeeds([["c1", ["b/c1"]], ["c2", ["b/c1", "c1"]]])], ["b", { ...withNeeds([["c1", []]]), summary: "the b plan" }]]), new Set());
    const removed = [
      { plan: "a", removeNeed: { change: "c1", need: "b/c1" } },
      { plan: "a", removeNeed: { change: "c2", need: "b/c1" } },
    ];
    assert.deepEqual(effects(graph, "b", "complete"), removed);
    const dropped = effects(graph, "b", "drop");
    assert.deepEqual(dropped.map(({ openIssue: _, ...rest }) => rest), removed);
    for (const effect of dropped) assert.match(effect.openIssue!, /b \(the b plan\).*dropped/);
  });
});

describe("effects", () => {
  const rows: [Relation["type"], "complete" | "drop", RegExp | undefined][] = [
    ["after", "complete", undefined],
    ["after", "drop", /still apply/],
    ["affected_by", "complete", /need changes/],
    ["affected_by", "drop", undefined],
    ["conflicts", "complete", /need changes/],
    ["conflicts", "drop", undefined],
    ["superseded_by", "complete", /Delete this plan/],
    ["superseded_by", "drop", undefined],
    ["only_with", "complete", undefined],
    ["only_with", "drop", /Drop this plan/],
    ["discovered_from", "complete", undefined],
    ["discovered_from", "drop", undefined],
  ];
  for (const [type, outcome, issue] of rows)
    test(`${type}, ${outcome}`, () => {
      const graph = buildGraph(new Map([["p", plan([[type, "x"]])], ["x", { title: "X", summary: "the x plan" }]]), new Set());
      const [effect, ...rest] = effects(graph, "x", outcome);
      assert.equal(rest.length, 0);
      assert.equal(effect.plan, "p");
      assert.equal(effect.removeRelation, "r1");
      if (issue) assert.match(effect.openIssue!, issue);
      if (issue) assert.match(effect.openIssue!, /x \(the x plan\)/);
      else assert.equal(effect.openIssue, undefined);
    });
  test("conflicts stored on both plans: one effect", () => {
    const graph = buildGraph(new Map([["p", plan([["conflicts", "x"]])], ["x", plan([["conflicts", "p"]])]]), new Set());
    assert.deepEqual(effects(graph, "x", "complete").map((e) => [e.plan, e.removeRelation]), [["p", "r1"]]);
  });
  test("conflicts stored on the completed plan: open issue on the other, no removal", () => {
    const graph = buildGraph(new Map([["p", plan()], ["x", plan([["conflicts", "p"]])]]), new Set());
    const [effect] = effects(graph, "x", "complete");
    assert.equal(effect.plan, "p");
    assert.equal(effect.removeRelation, undefined);
    assert.match(effect.openIssue!, /need changes/);
  });
});
