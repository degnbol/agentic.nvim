// The relation graph of plans. A plan is named by its key: `<id>` in the
// global store, `<repo>:<id>` in a repo store. A change is named by its
// change key: `<plan key>/<change id>`.
import { Value } from "typebox/value";
import { Change, type Plan, Relation, type RelationType } from "./schema.ts";

/** A problem in a plan or a store, at a JSON pointer whose list segments are item ids. */
export interface Issue {
  /** The plan key; absent for a problem of a store. */
  plan?: string;
  pointer: string;
  severity: "error" | "warning";
  message: string;
  candidates?: string[];
  /** The other plans the problem concerns, such as the members of a cycle. */
  related?: string[];
}

/** A relation: plan `from` stores relation `relation` of type `type` to `to`. */
export interface Edge {
  from: string;
  /** A plan key, or the target as written when it does not resolve. */
  to: string;
  type: RelationType;
  /** The id of the relation in plan `from`. */
  relation: string;
}

/** A need of a change on a change of another plan: change `change` of plan `from` needs change `target` of plan `to`. */
export interface NeedEdge {
  from: string;
  change: string;
  /** The pointer of change `change` in plan `from`. */
  pointer: string;
  /** The need as written: `[<repo>:]<plan>/<id>`. */
  need: string;
  /** A plan key, or the plan target as written when it does not resolve. */
  to: string;
  /** The id of the needed change. */
  target: string;
}

export interface Graph {
  plans: Map<string, Plan>;
  /** Relations to a loaded plan. */
  edges: Edge[];
  /** Relations to a plan in a repo whose store is not loaded. */
  external: Edge[];
  /** Relations to a plan that does not exist in a loaded store. */
  unknown: Edge[];
  /**
   * The needs of changes on changes of other plans. `resolved`: to a change
   * of a loaded plan. `external`: to a plan in a repo whose store is not
   * loaded. `unknown`: to a plan or change that does not exist.
   */
  needs: { resolved: NeedEdge[]; external: NeedEdge[]; unknown: NeedEdge[] };
}

/** An edit to a plan that follows when another plan is completed or dropped. */
export interface Effect {
  /** The key of the plan to edit. */
  plan: string;
  /** The id of the relation to remove. Absent when the completed or dropped plan stores the relation. */
  removeRelation?: string;
  /** The need to remove from a change of the plan. With `openIssue`, the id of the open decision takes its place. */
  removeNeed?: { change: string; need: string };
  /** The issue of the open decision to add. */
  openIssue?: string;
}

/** Returns the key of the plan `id` in the store of `repo`, or in the global store. */
export function planKey(id: string, repo?: string): string {
  return repo === undefined ? id : `${repo}:${id}`;
}

/** Returns the repo of the store of the plan `key`, or undefined for the global store. */
export function ownerOf(key: string): string | undefined {
  const colon = key.indexOf(":");
  return colon < 0 ? undefined : key.slice(0, colon);
}

/** Returns the change key of change `id` of plan `plan`. */
export function changeKey(plan: string, id: string): string {
  return `${plan}/${id}`;
}

/**
 * Splits a need of a change into the plan target and the item id.
 *
 * @param need A need: an item id of the plan, or `[<repo>:]<plan>/<id>`.
 *
 * @returns The plan target as written and the id, or undefined for an item id of the plan.
 */
export function splitNeed(need: string): { plan: string; id: string } | undefined {
  const slash = need.lastIndexOf("/");
  return slash < 0 ? undefined : { plan: need.slice(0, slash), id: need.slice(slash + 1) };
}

/**
 * Returns the changes of a plan that pass the schema, with their pointers.
 * A plan that fails the schema can hold anything in place of its decisions
 * and changes.
 */
function validChanges(plan: Plan): { pointer: string; change: Change }[] {
  const decisions: unknown[] = Array.isArray(plan.decisions) ? plan.decisions : [];
  return decisions.flatMap((d) => {
    const { id, changes } = (d ?? {}) as { id?: unknown; changes?: unknown };
    if (typeof id !== "string" || !Array.isArray(changes)) return [];
    return changes.filter((c): c is Change => Value.Check(Change, c)).map((change) => ({ pointer: `/decisions/${id}/changes/${change.id}`, change }));
  });
}

/**
 * Resolves a relation target. `<repo>:<id>` names the plan in that repo's
 * store. A bare id names the plan in the store of `from` if it is a repo
 * store and holds one, else the plan in the global store.
 *
 * @param target The target as written.
 * @param from The key of the plan that holds the target.
 * @param plans The loaded plans by key.
 * @param repos The repos whose store is loaded.
 *
 * @returns The key. Otherwise `missing`: `repo` for a repo whose store is not
 *          loaded, `plan` for a plan that no loaded store holds.
 */
export function resolveTarget(target: string, from: string, plans: { has(key: string): boolean }, repos: Set<string>): { key: string } | { missing: "plan" | "repo" } {
  const repo = ownerOf(target);
  if (repo !== undefined) {
    if (plans.has(target)) return { key: target };
    return { missing: repos.has(repo) ? "plan" : "repo" };
  }
  const owner = ownerOf(from);
  for (const key of [...(owner === undefined ? [] : [planKey(target, owner)]), target])
    if (plans.has(key)) return { key };
  return { missing: "plan" };
}

/**
 * Builds the relation graph, with the needs of changes on changes of other
 * plans. Relations and changes that fail the schema are left out. A need
 * resolves as a relation target does, from its plan target.
 *
 * @param plans The loaded plans by key.
 * @param repos The repos whose store is loaded.
 *
 * @returns The graph. It holds `plans` by reference.
 */
export function buildGraph(plans: Map<string, Plan>, repos: Set<string>): Graph {
  const graph: Graph = { plans, edges: [], external: [], unknown: [], needs: { resolved: [], external: [], unknown: [] } };
  for (const [from, plan] of plans)
    for (const { pointer, change } of validChanges(plan))
      for (const need of change.needs ?? []) {
        const split = splitNeed(need);
        if (split === undefined) continue;
        const target = resolveTarget(split.plan, from, plans, repos);
        const edge = { from, change: change.id, pointer, need, target: split.id };
        if (!("key" in target)) graph.needs[target.missing === "repo" ? "external" : "unknown"].push({ ...edge, to: split.plan });
        else if (validChanges(plans.get(target.key)!).some((c) => c.change.id === split.id)) graph.needs.resolved.push({ ...edge, to: target.key });
        else graph.needs.unknown.push({ ...edge, to: target.key });
      }
  for (const [from, plan] of plans) {
    const relations = Array.isArray(plan.relations) ? plan.relations : [];
    for (const relation of relations.filter((r) => Value.Check(Relation, r))) {
      const target = resolveTarget(relation.plan, from, plans, repos);
      const edge = { from, type: relation.type, relation: relation.id };
      if ("key" in target) graph.edges.push({ ...edge, to: target.key });
      else graph[target.missing === "repo" ? "external" : "unknown"].push({ ...edge, to: relation.plan });
    }
  }
  return graph;
}

/** Returns the edges of `graph` of the given types as pairs: `X after Y` gives `[Y, X]`, another relation `[from, to]`. */
function pairsOf(graph: Graph, types: RelationType[]): [string, string][] {
  return graph.edges.filter((e) => types.includes(e.type)).map((e) => (e.type === "after" ? [e.to, e.from] : [e.from, e.to]));
}

/** Returns the pairs `[needed, needing]` of the plans that a need of a change of another plan connects. */
function needPairs(graph: Graph): [string, string][] {
  return graph.needs.resolved.map((e) => [e.to, e.from]);
}

/**
 * Returns the cycles of changes that a need of a change of another plan
 * closes. `X after Y` counts as each change of X needing each change of Y.
 * A cycle within one plan, or of `after` relations only, is not returned.
 *
 * @returns Each cycle as its change keys, in key order, with the need that
 *          closes it.
 */
function crossNeedCycles(graph: Graph): { members: string[]; edge: NeedEdge }[] {
  const nodes: string[] = [];
  const pairs: [string, string][] = [];
  for (const [key, plan] of graph.plans) {
    // The node `key` stands for "every change of plan `key` is done".
    nodes.push(key);
    const own = validChanges(plan).map(({ change }) => change);
    const ids = new Set(own.map((c) => c.id));
    for (const change of own) {
      nodes.push(changeKey(key, change.id));
      pairs.push([changeKey(key, change.id), key]);
      for (const need of change.needs ?? []) if (ids.has(need)) pairs.push([changeKey(key, need), changeKey(key, change.id)]);
    }
  }
  for (const e of graph.needs.resolved) pairs.push([changeKey(e.to, e.target), changeKey(e.from, e.change)]);
  for (const [needed, needing] of pairsOf(graph, ["after"]))
    for (const { change } of validChanges(graph.plans.get(needing)!)) pairs.push([needed, changeKey(needing, change.id)]);
  const { cycles } = topoOrder(nodes, pairs, (a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return cycles.flatMap((cycle) => {
    const members = new Set(cycle);
    const edge = graph.needs.resolved.find((e) => members.has(changeKey(e.from, e.change)) && members.has(changeKey(e.to, e.target)));
    return edge ? [{ members: cycle.filter((node) => node.includes("/")), edge }] : [];
  });
}

/**
 * Returns the problems of the graph: unknown targets, targets in repos whose
 * store is not loaded (warnings), self relations, `conflicts` stored on both
 * plans, `after` cycles, and the same for the needs of changes on changes of
 * other plans, whose cycles count `after` relations as needs.
 */
export function graphIssues(graph: Graph): Issue[] {
  const at = (e: Edge) => ({ plan: e.from, pointer: `/relations/${e.relation}` });
  const needAt = (e: NeedEdge) => ({ plan: e.from, pointer: `${e.pointer}/needs/${e.need}` });
  const issues: Issue[] = [
    ...graph.unknown.map((e): Issue => ({ ...at(e), severity: "error", message: `No plan "${e.to}"` })),
    ...graph.external.map(
      (e): Issue => ({ ...at(e), severity: "warning", message: `The repo of "${e.to}" is not registered or its root is missing; the relation is skipped` }),
    ),
    ...graph.needs.unknown.map(
      (e): Issue => ({ ...needAt(e), severity: "error", message: graph.plans.has(e.to) ? `Plan ${e.to} has no change ${e.target}` : `No plan "${e.to}"` }),
    ),
    ...graph.needs.external.map(
      (e): Issue => ({ ...needAt(e), severity: "warning", message: `The repo of "${e.to}" is not registered or its root is missing; the need is unchecked` }),
    ),
    ...graph.edges.filter((e) => e.from === e.to).map((e): Issue => ({ ...at(e), severity: "error", message: "A plan cannot relate to itself" })),
  ];
  const conflicts = graph.edges.filter((e) => e.type === "conflicts" && e.from !== e.to);
  for (const e of conflicts)
    if (e.from > e.to && conflicts.some((f) => f.from === e.to && f.to === e.from))
      issues.push({ ...at(e), severity: "error", message: `"conflicts" with ${e.to} is stored on both plans. Keep one`, related: [e.to] });
  const { cycles } = topoOrder([...graph.plans.keys()], pairsOf(graph, ["after"]), (a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const cycle of cycles)
    issues.push({ plan: cycle[0], pointer: "/relations", severity: "error", message: `"after" cycle: ${cycle.join(", ")}`, related: cycle.slice(1) });
  for (const { members, edge } of crossNeedCycles(graph)) {
    const related = [...new Set(members.map((member) => member.slice(0, member.lastIndexOf("/"))))].filter((key) => key !== edge.from);
    issues.push({ ...needAt(edge), severity: "error", message: `needs cycle across plans, "after" relations included: ${members.join(", ")}`, related });
  }
  return issues;
}

/**
 * Returns what keeps plan `key` from starting: the targets of its `after`
 * and `conflicts` relations, and the plans with a `conflicts` relation to
 * it. A relation to a plan in a repo whose store is not loaded counts.
 *
 * @returns Plan keys, or targets as written for a repo whose store is not loaded, without repeats.
 */
export function gates(graph: Graph, key: string): string[] {
  const found = new Set<string>();
  for (const e of [...graph.edges, ...graph.external]) {
    if (e.from === key && (e.type === "after" || e.type === "conflicts")) found.add(e.to);
    if (e.to === key && e.type === "conflicts") found.add(e.from);
  }
  return [...found];
}

/** Returns the plans that depend on plan `key` through `after`, `only_with` and the needs of their changes, transitively. */
export function dependents(graph: Graph, key: string): string[] {
  const relations = graph.edges.filter((e) => e.type === "after" || e.type === "only_with").map((e): [string, string] => [e.to, e.from]);
  const depends = [...relations, ...needPairs(graph)];
  const found = new Set<string>();
  const stack = [key];
  while (stack.length) {
    const current = stack.pop()!;
    for (const [needed, needing] of depends)
      if (needed === current && !found.has(needing) && needing !== key) {
        found.add(needing);
        stack.push(needing);
      }
  }
  return [...found].sort();
}

/**
 * Returns how much plan `key` matters to other plans.
 *
 * @returns `dependents`: the number of plans that depend on `key` through `after`
 *          and `only_with`, transitively. `affected`: the number of plans with an
 *          `affected_by`, `superseded_by` or `conflicts` relation to `key`, or
 *          that `key` has a `conflicts` relation to.
 */
export function influence(graph: Graph, key: string): { dependents: number; affected: number } {
  const affected = new Set<string>();
  for (const e of graph.edges) {
    if (e.to === key && e.from !== key && ["affected_by", "superseded_by", "conflicts"].includes(e.type)) affected.add(e.from);
    if (e.from === key && e.to !== key && e.type === "conflicts") affected.add(e.to);
  }
  return { dependents: dependents(graph, key).length, affected: affected.size };
}

/**
 * Returns the tracks: the groups of two or more plans connected by `after`,
 * `only_with` and the needs of changes on changes of other plans, each in
 * `after` and needs order, ties by priority (missing last), then key.
 */
export function tracks(graph: Graph): string[][] {
  const priority = (key: string) => graph.plans.get(key)?.priority ?? 4;
  const compare = (a: string, b: string) => priority(a) - priority(b) || (a < b ? -1 : a > b ? 1 : 0);
  const nodes = [...graph.plans.keys()].sort(compare);
  const ordered = [...pairsOf(graph, ["after"]), ...needPairs(graph)];
  return components(nodes, [...ordered, ...pairsOf(graph, ["only_with"])]).map((members) => topoOrder(members, ordered, compare).order);
}

/**
 * Returns the weakly connected components of two or more nodes.
 *
 * @param nodes The nodes.
 * @param edges Pairs of nodes; pairs with a node not in `nodes` are ignored.
 *
 * @returns The components, ordered by their first node in `nodes`, each with its
 *          nodes in `nodes` order.
 */
export function components(nodes: string[], edges: [string, string][]): string[][] {
  const parent = new Map(nodes.map((n) => [n, n]));
  const find = (n: string): string => {
    while (parent.get(n) !== n) n = parent.get(n)!;
    return n;
  };
  for (const [a, b] of edges) if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
  const groups = new Map<string, string[]>();
  for (const n of nodes) groups.set(find(n), [...(groups.get(find(n)) ?? []), n]);
  return [...groups.values()].filter((group) => group.length > 1);
}

/**
 * Sorts nodes topologically: each edge `[a, b]` puts `a` before `b`. Of the
 * nodes that no edge holds back, the first by `compare` comes next. The
 * members of a cycle come at the end, in `compare` order, and their edges are
 * ignored.
 *
 * @param nodes The nodes.
 * @param edges Pairs of nodes. Pairs with a node not in `nodes`, and self
 *              pairs, are ignored.
 * @param compare The order of nodes that no edge orders.
 *
 * @returns `order`: every node once. `cycles`: the strongly connected components
 *          of two or more nodes, each in `compare` order.
 */
export function topoOrder(
  nodes: string[],
  edges: [string, string][],
  compare: (a: string, b: string) => number,
): { order: string[]; cycles: string[][] } {
  const known = new Set(nodes);
  const valid = edges.filter(([a, b]) => a !== b && known.has(a) && known.has(b));
  const cycles = stronglyConnected(nodes, valid)
    .filter((c) => c.length > 1)
    .map((c) => c.sort(compare))
    .sort((a, b) => compare(a[0], b[0]));
  const cyclic = new Set(cycles.flat());
  const acyclic = valid.filter(([a, b]) => !cyclic.has(a) && !cyclic.has(b));
  const waiting = new Map(nodes.map((n) => [n, 0]));
  for (const [, b] of acyclic) waiting.set(b, waiting.get(b)! + 1);
  const readyNodes = nodes.filter((n) => !cyclic.has(n) && waiting.get(n) === 0);
  const order: string[] = [];
  while (readyNodes.length) {
    readyNodes.sort(compare);
    const node = readyNodes.shift()!;
    order.push(node);
    for (const [a, b] of acyclic)
      if (a === node) {
        waiting.set(b, waiting.get(b)! - 1);
        if (waiting.get(b) === 0) readyNodes.push(b);
      }
  }
  return { order: [...order, ...[...cyclic].sort(compare)], cycles };
}

/** Returns the strongly connected components of a directed graph, single nodes included. */
function stronglyConnected(nodes: string[], edges: [string, string][]): string[][] {
  // Tarjan's algorithm.
  const next = new Map(nodes.map((n): [string, string[]] => [n, []]));
  for (const [a, b] of edges) next.get(a)!.push(b);
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];
  const visit = (node: string) => {
    index.set(node, index.size);
    low.set(node, index.get(node)!);
    stack.push(node);
    onStack.add(node);
    for (const succ of next.get(node)!) {
      if (!index.has(succ)) {
        visit(succ);
        low.set(node, Math.min(low.get(node)!, low.get(succ)!));
      } else if (onStack.has(succ)) low.set(node, Math.min(low.get(node)!, index.get(succ)!));
    }
    if (low.get(node) === index.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      found.push(component);
    }
  };
  for (const node of nodes) if (!index.has(node)) visit(node);
  return found;
}

/** The issue of the open decision that each relation type adds to the plan that stores it, when its target `x` is completed or dropped. */
const OPEN_ISSUES: Partial<Record<`${RelationType}/${"complete" | "drop"}`, (x: string) => string>> = {
  "after/drop": (x) => `Prerequisite ${x} was dropped. Does this plan still apply?`,
  "affected_by/complete": (x) => `${x}, which affects this plan, was completed. Does this plan need changes?`,
  "conflicts/complete": (x) => `Conflicting plan ${x} was completed. Does this plan need changes?`,
  "superseded_by/complete": (x) => `${x}, which supersedes this plan, was completed. Delete this plan?`,
  "only_with/drop": (x) => `${x}, without which this plan does not apply, was dropped. Drop this plan?`,
};

/** The issue of the open decision that a drop of plan `x` adds to a plan whose changes need changes of `x`. */
const NEED_DROPPED = (x: string) => `${x}, whose changes changes of this plan need, was dropped. Do those changes still apply?`;

/**
 * Returns the edits to other plans that follow when plan `key` is completed
 * or dropped: each relation to it is removed, and some relation types add an
 * open decision whose issue names the plan and its summary. A `conflicts`
 * relation that `key` stores adds the open decision to its target. Each need
 * of a change on a change of `key` is removed; on a drop, an open decision
 * takes its place.
 *
 * @param graph The relation graph.
 * @param key The completed or dropped plan.
 * @param outcome Whether the plan was completed or dropped.
 *
 * @returns One edit for each relation to `key`, each `conflicts` relation of
 *          `key`, and each need on a change of `key`. Self relations are
 *          skipped.
 */
export function effects(graph: Graph, key: string, outcome: "complete" | "drop"): Effect[] {
  const plan = graph.plans.get(key);
  const name = plan ? `${key} (${plan.summary})` : key;
  const found: Effect[] = [];
  for (const e of graph.edges) {
    if (e.from === e.to) continue;
    const openIssue = OPEN_ISSUES[`${e.type}/${outcome}`]?.(name);
    if (e.to === key) found.push({ plan: e.from, removeRelation: e.relation, ...(openIssue && { openIssue }) });
    else if (e.from === key && e.type === "conflicts" && !graph.edges.some((f) => f.from === e.to && f.to === key && f.type === "conflicts"))
      found.push({ plan: e.to, ...(openIssue && { openIssue }) });
  }
  for (const e of graph.needs.resolved)
    if (e.to === key && e.from !== key)
      found.push({ plan: e.from, removeNeed: { change: e.change, need: e.need }, ...(outcome === "drop" && { openIssue: NEED_DROPPED(name) }) });
  return found;
}
