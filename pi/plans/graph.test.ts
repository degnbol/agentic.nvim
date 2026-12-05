import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildGraph, dependents, effects, graphIssues, influence, ready, topoOrder, tracks } from "./graph.ts";
import type { Plan, Relation } from "./schema.ts";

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

  test("ready: no after, no conflicts either way, unregistered targets gate", () => {
    assert.deepEqual(ready(graph), ["a", "d"]);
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
