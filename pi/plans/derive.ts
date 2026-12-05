// Values computed from a plan, never stored in it. Pointers are JSON pointers
// whose list segments are item ids: `/decisions/d2/changes/c5/path`.
import { createHash } from "node:crypto";
import { findTokens } from "../lib/markdown-paths.ts";
import { components, topoOrder } from "./graph.ts";
import type { Change, Decision, Plan } from "./schema.ts";

/** A path in a plan: a path field, or an `@path` inclusion in a prose field. */
export interface PathRef {
  /** The pointer of the field. */
  pointer: string;
  /** The stored path, without the `#` fragment of an inclusion. */
  path: string;
}

/** Compares two strings with runs of digits as numbers: `c2` before `c10`. */
export const naturalOrder = new Intl.Collator("en", { numeric: true }).compare;

/** Returns the changes of a plan, with their pointers. */
export function changes(plan: Plan): { pointer: string; change: Change }[] {
  return (plan.decisions ?? []).flatMap((d) =>
    (d.changes ?? []).map((change) => ({ pointer: `/decisions/${d.id}/changes/${change.id}`, change })),
  );
}

/** Returns the open decisions of a plan: those without `what`. */
export function openDecisions(plan: Plan): Decision[] {
  return (plan.decisions ?? []).filter((d) => d.what === undefined);
}

/** Returns the prose fields of a plan that have a value, with their pointers. */
export function proseFields(plan: Plan): { pointer: string; text: string }[] {
  const fields: { pointer: string; text?: string }[] = [
    { pointer: "/motivation", text: plan.motivation },
    { pointer: "/background", text: plan.background },
    ...(plan.decisions ?? []).flatMap((d) => [
      { pointer: `/decisions/${d.id}/what`, text: d.what },
      { pointer: `/decisions/${d.id}/issue`, text: d.issue },
      { pointer: `/decisions/${d.id}/reason`, text: d.reason },
      ...(d.alternatives ?? []).flatMap((a) => [
        { pointer: `/decisions/${d.id}/alternatives/${a.id}/option`, text: a.option },
        { pointer: `/decisions/${d.id}/alternatives/${a.id}/reason`, text: a.reason },
      ]),
    ]),
    ...changes(plan).map(({ pointer, change }) => ({ pointer: `${pointer}/what`, text: change.what })),
    ...(plan.outcome ?? []).map((o) => ({ pointer: `/outcome/${o.id}/behaviour`, text: o.behaviour })),
    ...(plan.non_goals ?? []).map((n) => ({ pointer: `/non_goals/${n.id}/text`, text: n.text })),
    ...(plan.relations ?? []).map((r) => ({ pointer: `/relations/${r.id}/reason`, text: r.reason })),
  ];
  return fields.filter((f): f is { pointer: string; text: string } => f.text !== undefined);
}

/**
 * Returns the stage of a plan: `problem` when no decision has changes; `draft`
 * when a decision is open or a change has no path; `spec` when every `add`
 * change with a symbol has a signature; `settled` otherwise.
 */
export function stage(plan: Plan): "problem" | "draft" | "settled" | "spec" {
  const all = changes(plan).map(({ change }) => change);
  if (!all.length) return "problem";
  if (openDecisions(plan).length || all.some((c) => c.path === undefined)) return "draft";
  return all.every((c) => !(c.kind === "add" && c.symbol !== undefined && c.signature === undefined)) ? "spec" : "settled";
}

/** Returns `value` with object keys sorted, lists of items sorted by id, and lists of strings sorted. */
function canonicalForm(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(canonicalForm);
    if (items.every((v) => typeof v === "string")) return items.sort();
    const id = (v: unknown) => String((v as { id?: unknown })?.id ?? "");
    return items.every((v) => typeof v === "object" && v !== null && "id" in v) ? items.sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0)) : items;
  }
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonicalForm((value as Record<string, unknown>)[k])]));
  return value;
}

/**
 * Returns the hex SHA-256 of a plan without its `review`. A change in the
 * order of keys, of items with an id, or of strings in a list does not change
 * the hash.
 */
export function planHash(plan: Plan): string {
  const { review: _, ...content } = plan;
  return createHash("sha256").update(JSON.stringify(canonicalForm(content))).digest("hex");
}

/** Whether the plan is unchanged since its review. */
export function reviewed(plan: Plan): boolean {
  return plan.review?.hash === planHash(plan);
}

/** Returns the paths of a plan: its path fields and the `@path` inclusions of its prose. */
export function pathRefs(plan: Plan): PathRef[] {
  const fields = [
    ...changes(plan).flatMap(({ pointer, change }) => [
      { pointer: `${pointer}/path`, path: change.path },
      { pointer: `${pointer}/to`, path: change.to },
    ]),
    ...(plan.outcome ?? []).map((o) => ({ pointer: `/outcome/${o.id}/test`, path: o.test })),
  ].filter((ref): ref is PathRef => ref.path !== undefined);
  const inclusions = proseFields(plan).flatMap(({ pointer, text }) =>
    findTokens(text).flatMap((token) => (token.path === undefined ? [] : [{ pointer, path: token.path }])),
  );
  return [...fields, ...inclusions];
}

/** Returns the number of decisions, of changes, and of distinct paths of a plan. */
export function size(plan: Plan): { decisions: number; changes: number; paths: number } {
  return {
    decisions: plan.decisions?.length ?? 0,
    changes: changes(plan).length,
    paths: new Set(pathRefs(plan).map((ref) => ref.path)).size,
  };
}

/**
 * Returns the changes that wait on an open decision: change id to the ids
 * of the open decisions it needs, directly or through the changes it needs,
 * transitively. Needs that name no change or open decision are ignored.
 */
export function blocked(plan: Plan): Map<string, string[]> {
  const open = new Set(openDecisions(plan).map((d) => d.id));
  const needs = new Map(changes(plan).map(({ change }) => [change.id, change.needs ?? []]));
  const found = new Map<string, string[]>();
  for (const id of needs.keys()) {
    const waits = new Set<string>();
    const seen = new Set([id]);
    const stack = [id];
    while (stack.length)
      for (const target of needs.get(stack.pop()!) ?? []) {
        if (open.has(target)) waits.add(target);
        else if (needs.has(target) && !seen.has(target)) {
          seen.add(target);
          stack.push(target);
        }
      }
    if (waits.size) found.set(id, [...waits].sort(naturalOrder));
  }
  return found;
}

/**
 * Returns the order of the changes that need or are needed by another change:
 * one list per connected group, needed changes first, ties in natural id
 * order. Needs that name no change are ignored.
 */
export function order(plan: Plan): string[][] {
  const all = changes(plan).map(({ change }) => change);
  const ids = new Set(all.map((c) => c.id));
  const edges = all.flatMap((c) => (c.needs ?? []).filter((t) => ids.has(t)).map((t): [string, string] => [t, c.id]));
  const nodes = [...ids].sort(naturalOrder);
  return components(nodes, edges).map((group) => topoOrder(group, edges, naturalOrder).order);
}
