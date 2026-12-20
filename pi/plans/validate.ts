// Validation of a plan: the schema, the rules across fields, `needs`, and
// the existence of the paths and symbols it names.
import { existsSync, statSync } from "node:fs";
import { Value } from "typebox/value";
import { changes, naturalOrder, openDecisions, pathRefs, proseFields } from "./derive.ts";
import { changeKey, type Graph, type Issue, ownerOf, resolveTarget, splitNeed, topoOrder } from "./graph.ts";
import { fromStored, type Registry, storedFormProblem } from "./repos.ts";
import { type Change, Plan } from "./schema.ts";
import type { Definition } from "./symbols.ts";
import { closest } from "../lib/closest.ts";
import { findTokens } from "../lib/markdown-paths.ts";

export interface ValidateCtx {
  /** The key of the plan. */
  key: string;
  /** The repo of the plan's store; undefined for the global store. */
  owner?: string;
  /** Repo name to the root its stored paths resolve against. */
  registry: Registry;
  /** The pointers of the items that the write adds or replaces. Path existence is checked on these items only. */
  changed: Set<string>;
  /** The relation graph of the loaded plans. */
  graph: Graph;
  /**
   * The definitions of source files by absolute path, undefined for a file
   * in an unsupported language. The symbols of a file not in the map are
   * not checked.
   */
  definitions: Map<string, Definition[] | undefined>;
  /** The change keys of the done changes. The paths and symbols of a done change are not checked. */
  done: Set<string>;
}

/**
 * Returns the JSON pointer of `path` in `value` with each list index replaced
 * by the item's `id`, or by the item itself for a list of strings.
 *
 * @param value A JSON value.
 * @param path A JSON pointer with list indices.
 *
 * @returns The pointer. A list index stays when its item has no string `id`.
 */
export function idPointer(value: unknown, path: string): string {
  let node = value;
  return path
    .split("/")
    .slice(1)
    .map((segment) => {
      const item = (node as Record<string, unknown> | undefined)?.[segment];
      const id = Array.isArray(node) ? (typeof item === "string" ? item : (item as { id?: unknown })?.id) : undefined;
      node = item;
      return `/${typeof id === "string" ? id : segment}`;
    })
    .join("");
}

/** Returns the schema errors of a plan as issues of plan `key`. */
export function schemaIssues(plan: unknown, key: string): Issue[] {
  return [...Value.Errors(Plan, plan)]
    .filter((e) => e.keyword !== "additionalProperties")
    .map((e) => {
      const custom = e.keyword === "pattern" ? (schemaAt(Plan, e.schemaPath) as { patternErrorMessage?: string }).patternErrorMessage : undefined;
      const value = valueAt(plan, e.instancePath);
      const counted = custom !== undefined && typeof value === "string" ? `${wordCount(value)}; ${custom.charAt(0).toLowerCase()}${custom.slice(1)}` : custom;
      const message = e.keyword === "boolean" ? "Unknown field" : (counted ?? e.message);
      return { plan: key, pointer: idPointer(plan, e.instancePath), severity: "error", message };
    });
}

/** Returns the value in `value` at the JSON pointer `path` (`/decisions/0/what`), or undefined. */
function valueAt(value: unknown, path: string): unknown {
  return path
    .split("/")
    .slice(1)
    .reduce((node, segment) => (node as Record<string, unknown> | undefined)?.[segment], value);
}

/**
 * Returns the size of a text as the word limits count it, so that an agent
 * over a limit knows how much to cut: "Has 47 words", with "on 2 lines"
 * when it has more than one line.
 */
function wordCount(text: string): string {
  const words = text.split(/\s+/).filter(Boolean).length;
  const lines = text.trim().split("\n").length;
  return `Has ${words} words${lines > 1 ? ` on ${lines} lines` : ""}`;
}

/** Returns the subschema of `schema` at the JSON pointer fragment `path` (`#/properties/a`). */
function schemaAt(schema: unknown, path: string): unknown {
  return path
    .replace(/^#\/?/, "")
    .split("/")
    .filter(Boolean)
    .reduce((node, segment) => (node as Record<string, unknown>)?.[segment], schema);
}

/** Returns the changes of a plan that are not in `ctx.done`, with their pointers. */
function undoneChanges(plan: Plan, ctx: ValidateCtx): ReturnType<typeof changes> {
  return changes(plan).filter(({ change }) => !ctx.done.has(changeKey(ctx.key, change.id)));
}

/** Whether the item at `pointer` is one of the `changed` items or inside one. */
function isChanged(pointer: string, changed: Set<string>): boolean {
  return [...changed].some((item) => pointer === item || pointer.startsWith(`${item}/`));
}

/**
 * Returns the absolute paths that file `add` changes create: changes of `add`
 * kind without a symbol, in `plan` and in the plans it comes after or whose
 * changes its changes need, transitively.
 *
 * @param plan The plan.
 * @param ctx The key of `plan`, its store, and the relation graph.
 */
function createdPaths(plan: Plan, ctx: ValidateCtx): Set<string> {
  const reached = new Set<string>();
  const targets = [
    ...(plan.relations ?? []).filter((r) => r.type === "after").map((r) => r.plan),
    ...changes(plan).flatMap(({ change }) => (change.needs ?? []).flatMap((need) => splitNeed(need)?.plan ?? [])),
  ];
  const stack = targets.flatMap((written) => {
    const target = resolveTarget(written, ctx.key, ctx.graph.plans, new Set());
    return "key" in target ? [target.key] : [];
  });
  while (stack.length) {
    const key = stack.pop()!;
    if (reached.has(key) || key === ctx.key) continue;
    reached.add(key);
    stack.push(
      ...ctx.graph.edges.filter((e) => e.from === key && e.type === "after").map((e) => e.to),
      ...ctx.graph.needs.resolved.filter((e) => e.from === key).map((e) => e.to),
    );
  }
  const plans: [string | undefined, Plan][] = [[ctx.owner, plan], ...[...reached].map((k): [string | undefined, Plan] => [ownerOf(k), ctx.graph.plans.get(k)!])];
  return new Set(
    plans.flatMap(([owner, p]) =>
      changes(p)
        .map(({ change }) => change)
        .filter((c) => c.kind === "add" && c.symbol === undefined && c.path !== undefined)
        .flatMap((c) => fromStored(c.path!, owner, ctx.registry) ?? []),
    ),
  );
}

/**
 * Returns an issue when a stored path neither exists nor is in `created`, or
 * a warning when its repo is not registered.
 *
 * @param stored The stored path.
 * @param pointer The pointer of the field that holds the path.
 * @param created Absolute paths that count as existing.
 * @param ctx The key and store of the plan.
 * @param severity The severity of a missing path.
 */
function existenceIssue(stored: string, pointer: string, created: Set<string>, ctx: ValidateCtx, severity: Issue["severity"]): Issue[] {
  if (storedFormProblem(stored, ctx.owner) !== undefined) return [];
  const path = fromStored(stored, ctx.owner, ctx.registry);
  if (path === undefined) return [{ plan: ctx.key, pointer, severity: "warning", message: `Unchecked: the repo of ${stored} is not registered` }];
  if (existsSync(path) || created.has(path)) return [];
  return [{ plan: ctx.key, pointer, severity, message: `${stored} does not exist, and no add change of this plan or of a plan it comes after creates it` }];
}

/**
 * Returns the existence issues of a change. A change with a symbol needs its
 * `path` and `to`. A `remove`, `modify` or `move` change of a file needs its
 * `path`.
 *
 * @param pointer The pointer of the change.
 * @param change The change.
 * @param created Absolute paths that count as existing.
 * @param ctx The key and store of the plan.
 * @param severity The severity of a missing path.
 */
function changeExistence(pointer: string, change: Change, created: Set<string>, ctx: ValidateCtx, severity: Issue["severity"]): Issue[] {
  const fields: ("path" | "to")[] =
    change.symbol !== undefined ? ["path", "to"]
    : changesExisting(change) ? ["path"]
    : [];
  return fields.flatMap((field) => (change[field] === undefined ? [] : existenceIssue(change[field], `${pointer}/${field}`, created, ctx, severity)));
}

/** Whether a change acts on something that exists: kind `remove`, `modify` or `move`. */
function changesExisting(change: Change): boolean {
  return change.kind === "remove" || change.kind === "modify" || change.kind === "move";
}

/** Whether a change names a symbol that must exist in its `path`: a `remove`, `modify` or `move` change with `path` and `symbol`. */
function needsSymbol(change: Change): boolean {
  return change.symbol !== undefined && change.path !== undefined && changesExisting(change);
}

/** Returns the definitions of the `path` of a change that {@link needsSymbol}: absent when not in `ctx.definitions`, `undefined` for an unsupported language. */
function definitionsOf(change: Change, ctx: ValidateCtx): { found: Definition[] | undefined } | undefined {
  if (!needsSymbol(change)) return undefined;
  const path = fromStored(change.path!, ctx.owner, ctx.registry);
  return path === undefined || !ctx.definitions.has(path) ? undefined : { found: ctx.definitions.get(path) };
}

/**
 * Returns the files in which the changes of a plan name a symbol: the `path`
 * of each `remove`, `modify` or `move` change with a `symbol`, when the path
 * is a file.
 *
 * @param plan The plan.
 * @param owner The repo of the plan's store; undefined for the global store.
 * @param registry Repo name to the root its stored paths resolve against.
 *
 * @returns Absolute paths, without repeats.
 */
export function symbolFiles(plan: Plan, owner: string | undefined, registry: Registry): string[] {
  const paths = changes(plan)
    .filter(({ change }) => needsSymbol(change) && storedFormProblem(change.path!, owner) === undefined)
    .flatMap(({ change }) => fromStored(change.path!, owner, registry) ?? []);
  return [...new Set(paths)].filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
}

/**
 * Returns an issue when a change's symbol is not a qualified name that its
 * `path` defines, with the 3 closest qualified names as candidates. Only a
 * `remove`, `modify` or `move` change with `path` and `symbol`, whose path
 * is in `ctx.definitions` with a supported language, can have an issue.
 *
 * @param pointer The pointer of the change.
 * @param change The change.
 * @param ctx The key and store of the plan, and the definitions.
 * @param severity The severity of a missing symbol.
 */
function symbolIssue(pointer: string, change: Change, ctx: ValidateCtx, severity: Issue["severity"]): Issue[] {
  const names = definitionsOf(change, ctx)?.found?.map((d) => d.qualified);
  if (names === undefined || names.includes(change.symbol!)) return [];
  return [{ plan: ctx.key, pointer: `${pointer}/symbol`, severity, message: `${change.path} does not define ${change.symbol}`, candidates: closest(change.symbol!, names, 3) }];
}

/** Returns a warning when the symbol of a change is unchecked because `ctx.definitions` has no parser for the language of its `path`. */
function uncheckedSymbol(pointer: string, change: Change, ctx: ValidateCtx): Issue[] {
  const definitions = definitionsOf(change, ctx);
  if (definitions === undefined || definitions.found !== undefined) return [];
  return [{ plan: ctx.key, pointer: `${pointer}/symbol`, severity: "warning", message: `Unchecked: no symbol parser for the language of ${change.path}` }];
}

/** Returns the issues of the rules that relate two or more fields of a plan or a change. */
function crossFieldIssues(plan: Plan, key: string): Issue[] {
  const issue = (pointer: string, message: string): Issue => ({ plan: key, pointer, severity: "error", message });
  const issues: Issue[] = [];
  if (plan.evidence === "hypothetical" && plan.priority !== 3) issues.push(issue("/priority", "evidence: hypothetical requires priority 3"));
  for (const d of openDecisions(plan)) {
    if (d.issue === undefined) issues.push(issue(`/decisions/${d.id}`, "An open decision (no what) needs issue"));
    if (d.changes !== undefined) issues.push(issue(`/decisions/${d.id}/changes`, "An open decision (no what) cannot hold changes: settle it (update it with what) or add the changes under a settled decision"));
  }
  for (const { pointer, change: c } of changes(plan)) {
    if (c.what === undefined && c.path === undefined && c.symbol === undefined) issues.push(issue(pointer, "A change needs what, path or symbol"));
    if (c.signature !== undefined && (c.symbol === undefined || (c.kind !== "add" && c.kind !== "modify")))
      issues.push(issue(`${pointer}/signature`, "signature is only for a change with symbol and kind add or modify"));
    if (c.to !== undefined && c.kind !== "move") issues.push(issue(`${pointer}/to`, "to is only for kind: move"));
    if (c.to === undefined && c.kind === "move") issues.push(issue(pointer, "kind: move requires to"));
  }
  return issues;
}

/** Returns an issue for each item id that an earlier item of the plan already has. */
function duplicateIdIssues(plan: Plan, key: string): Issue[] {
  const lists: [string, { id: string }[] | undefined][] = [
    ["/decisions", plan.decisions],
    ...(plan.decisions ?? []).flatMap((d): [string, { id: string }[] | undefined][] => [
      [`/decisions/${d.id}/alternatives`, d.alternatives],
      [`/decisions/${d.id}/changes`, d.changes],
    ]),
    ["/outcome", plan.outcome],
    ["/non_goals", plan.non_goals],
    ["/relations", plan.relations],
  ];
  const seen = new Set<string>();
  return lists.flatMap(([list, items]) =>
    (items ?? []).flatMap((item): Issue[] => {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        return [];
      }
      return [{ plan: key, pointer: list, severity: "error", message: `Item id ${item.id} is used more than once in the plan` }];
    }),
  );
}

/**
 * Returns the issues of the `needs` on items of the plan: self targets,
 * targets that are not a change or decision, and cycles among changes. Needs
 * on changes of other plans are not checked.
 */
function needsIssues(plan: Plan, key: string): Issue[] {
  const all = changes(plan);
  const changeIds = new Set(all.map(({ change }) => change.id));
  const decisionIds = new Set((plan.decisions ?? []).map((d) => d.id));
  const issues: Issue[] = all.flatMap(({ pointer, change }) =>
    (change.needs ?? []).flatMap((target): Issue[] => {
      if (splitNeed(target) !== undefined) return [];
      const at = { plan: key, pointer: `${pointer}/needs/${target}`, severity: "error" as const };
      if (target === change.id) return [{ ...at, message: "A change cannot need itself" }];
      if (!changeIds.has(target) && !decisionIds.has(target)) return [{ ...at, message: `${target} is not a change or decision of this plan` }];
      return [];
    }),
  );
  const edges = all.flatMap(({ change }) => (change.needs ?? []).filter((t) => changeIds.has(t)).map((t): [string, string] => [t, change.id]));
  const pointerOf = new Map(all.map(({ pointer, change }) => [change.id, pointer]));
  for (const cycle of topoOrder([...changeIds], edges, naturalOrder).cycles)
    issues.push({ plan: key, pointer: `${pointerOf.get(cycle[0])}/needs`, severity: "error", message: `needs cycle: ${cycle.join(", ")}` });
  return issues;
}

/** Returns an issue for each stored path of the plan whose form is wrong for its store. */
function storedFormIssues(plan: Plan, key: string, owner: string | undefined): Issue[] {
  return pathRefs(plan).flatMap((ref): Issue[] => {
    const problem = storedFormProblem(ref.path, owner);
    return problem === undefined ? [] : [{ plan: key, pointer: ref.pointer, severity: "error", message: problem }];
  });
}

/**
 * Validates a plan for a write: the schema, the rules across fields, unique
 * item ids, `needs`, stored path forms, and the existence of the paths of
 * the changed items. A change with a symbol needs its `path` and `to`. A
 * `remove`, `modify` or `move` change of a file needs its `path`. An outcome
 * test and a relative `@path` inclusion need their path. A path that an
 * `add` change of a file creates, in this plan, a plan it comes after, or a
 * plan whose changes its changes need, counts as existing. The symbol of a changed `remove`, `modify` or `move`
 * change must be defined in its `path`. A done change is not checked for
 * paths and symbols.
 *
 * @param plan The plan after the write.
 * @param ctx The plan's key and store, the changed items, and the definitions.
 *
 * @returns The issues; only the schema issues when the plan fails the schema.
 */
export function validateWrite(plan: Plan, ctx: ValidateCtx): Issue[] {
  const schema = schemaIssues(plan, ctx.key);
  if (schema.length) return schema;
  const created = createdPaths(plan, ctx);
  const existence = [
    ...undoneChanges(plan, ctx)
      .filter(({ pointer }) => isChanged(pointer, ctx.changed))
      .flatMap(({ pointer, change }) => [
        ...changeExistence(pointer, change, created, ctx, "error"),
        ...symbolIssue(pointer, change, ctx, "error"),
        ...uncheckedSymbol(pointer, change, ctx),
      ]),
    ...(plan.outcome ?? [])
      .filter((o) => o.test !== undefined && isChanged(`/outcome/${o.id}`, ctx.changed))
      .flatMap((o) => existenceIssue(o.test!, `/outcome/${o.id}/test`, created, ctx, "error")),
    ...proseFields(plan)
      .filter(({ pointer }) => isChanged(pointer, ctx.changed))
      .flatMap(({ pointer, text }) =>
        findTokens(text).flatMap((t) => (t.path === undefined ? [] : existenceIssue(t.path, pointer, created, ctx, "error"))),
      ),
  ];
  return [
    ...crossFieldIssues(plan, ctx.key),
    ...duplicateIdIssues(plan, ctx.key),
    ...needsIssues(plan, ctx.key),
    ...storedFormIssues(plan, ctx.key, ctx.owner),
    ...existence,
  ];
}

/**
 * Returns a warning for each `path` of an undone `remove`, `modify` or
 * `move` change that no longer exists and that no `add` change creates, and
 * for each symbol of such a change that its path no longer defines.
 *
 * @param plan A plan that passes the schema.
 * @param ctx The key and store of the plan, the definitions, and the done
 *            changes. `changed` is not used.
 */
export function checkStale(plan: Plan, ctx: ValidateCtx): Issue[] {
  const created = createdPaths(plan, ctx);
  return undoneChanges(plan, ctx)
    .filter(({ change: c }) => c.path !== undefined && changesExisting(c))
    .flatMap(({ pointer, change }) => [...existenceIssue(change.path!, `${pointer}/path`, created, ctx, "warning"), ...symbolIssue(pointer, change, ctx, "warning")]);
}
