// The operations on the plan stores. A write holds one lock for every store,
// validates the plans it changes against all loaded plans, and writes only
// when it introduces no error.
import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import lockfile from "proper-lockfile";
import { type Document, stringify } from "yaml";
import { canonical, expandHome, fileIndex, gitRoots, isUnder, resolvePath } from "../lib/paths.ts";
import { removeFile } from "../lib/remove-file.ts";
import { type ChangeState, changes, changeStates, naturalOrder, openDecisions, order, pathRefs, planHash, reviewed, size, stage } from "./derive.ts";
import { doneChanges } from "./done.ts";
import {
  buildGraph,
  changeKey,
  effects,
  gates,
  type Graph,
  graphIssues,
  influence,
  type Issue,
  type NeedEdge,
  ownerOf,
  planKey,
  resolveTarget,
  splitNeed,
  tracks,
} from "./graph.ts";
import { fromStored, type PathCtx, readRegistry, registerRepo, stateDir, toStored } from "./repos.ts";
import { type Fields, ITEMS, type ListName, PLAN_ID, Plan } from "./schema.ts";
import { loadAll, type Stored, storeDirs, writePlan } from "./store.ts";
import { definitionsByPath } from "./symbols.ts";
import { checkStale, symbolFiles, type ValidateCtx, validateWrite } from "./validate.ts";

/** The outcome of a write. */
export interface Result {
  /** Whether the write was made. */
  ok: boolean;
  /** The issues the write introduces: the errors that stopped it, or the warnings of a write that was made. */
  issues: Issue[];
  /** The id of the item an `add` created. */
  itemId?: string;
}

/** A list item as a write takes it: without `id`. */
export type Item = Record<string, unknown>;

/** The computed values of a plan. */
export interface Row {
  id: string;
  title: string;
  summary: string;
  kind?: Plan["kind"];
  priority?: Plan["priority"];
  stage: ReturnType<typeof stage>;
  reviewed: boolean;
  size: ReturnType<typeof size>;
  influence: ReturnType<typeof influence>;
  /** The number of changes that are done and that are ready to start, see {@link changeStates}. */
  progress: { done: number; ready: number };
}

/** The values a plan must have. An absent field matches every plan. */
export interface Filter {
  kind?: Plan["kind"];
  priority?: Plan["priority"];
  stage?: Row["stage"];
  /** Whether the plan has a change that is ready to start, see {@link changeStates}. */
  ready?: boolean;
  reviewed?: boolean;
  store?: Stored["store"];
  /** A file or directory: the plan names it, or a path under it. */
  touches?: string;
}

/** `priority`: 1 first, none last. `dependents`: most first. `size`: fewest changes, then paths, first. */
export type Sort = "priority" | "dependents" | "size";

type Loaded = Awaited<ReturnType<typeof loadAll>>;
/** The loaded stores and the change keys of the done changes. */
type State = Loaded & { done: Set<string> };

/** Loads the stores visible from `cwd` and the done changes of the registered repos, see {@link doneChanges}. */
async function loadState(cwd: string): Promise<State> {
  const loaded = await loadAll(cwd);
  return { ...loaded, done: await doneChanges([...loaded.registry.values()]) };
}

/** Whether a commit records change `id` of plan `key` as done. */
function isDoneChange(state: State, key: string, id: string): boolean {
  return state.done.has(changeKey(key, id));
}

/** The new state of one plan in a write. */
interface Edit {
  file: string;
  /** The parsed document of an existing plan file. */
  doc?: Document;
  /** The plan to write; undefined moves the plan file to `archiveTo`, or without it removes the file. */
  plan?: Plan;
  /** The path that a plan file without `plan` moves to. */
  archiveTo?: string;
  /** The pointers of the items the write adds or replaces. */
  changed: Set<string>;
}

/** The edits of one write, by plan key. */
type Edits = Map<string, Edit>;

/** A write or query that cannot be made, with the reasons. */
class Refusal extends Error {
  issues: Issue[];
  constructor(issues: Issue[]) {
    super(issues.map((issue) => issue.message).join("\n"));
    this.issues = issues;
  }
}

/** Throws a `Refusal` with one error, of plan `plan` if given. */
function refuse(message: string, plan?: string): never {
  throw new Refusal([{ ...(plan !== undefined && { plan }), pointer: "", severity: "error", message }]);
}

const ID_PREFIX: Record<ListName, string> = { decisions: "d", changes: "c", alternatives: "a", outcome: "o", non_goals: "n", relations: "r" };
/** The lists that a decision holds. */
const NESTED = ["changes", "alternatives"] as const;
const PATH_FIELDS: Partial<Record<ListName, string[]>> = { changes: ["path", "to"], outcome: ["test"] };
const UNRESOLVED = { none: "names no file", ambiguous: "names more than one file", outside: "is outside the home directory and every repo" };

/** Returns the parsed plans by key. */
function parsedPlans(plans: Map<string, Stored>): Map<string, Plan> {
  return new Map([...plans].map(([key, stored]) => [key, stored.plan]));
}

/**
 * Returns the plan that an id argument names: `<repo>:<id>`, or a bare id,
 * which names the plan in the store of the cwd's repo if it holds one, else
 * the plan in the global store.
 *
 * @throws {Refusal} When no loaded store holds the plan.
 */
function resolvePlan(state: Loaded, id: string): Stored {
  // `resolveTarget` uses only the store of `from`, so a key with an empty id stands for the cwd's store.
  const target = resolveTarget(id, planKey("", state.repo), parsedPlans(state.plans), state.repos);
  if (!("key" in target)) refuse(`No plan "${id}"`);
  return state.plans.get(target.key)!;
}

/** Returns `stored`, or throws a `Refusal` when its file does not parse as YAML. */
function parsed(stored: Stored): Stored {
  if (stored.doc.errors.length) refuse(`${stored.file} does not parse: ${stored.doc.errors[0].message}`, stored.key);
  return stored;
}

/** Returns the edit of a plan in `edits`. The first call adds it, with a copy of the plan. */
function draft(edits: Edits, stored: Stored): Edit {
  if (!edits.has(stored.key)) edits.set(stored.key, { file: stored.file, doc: stored.doc, plan: structuredClone(stored.plan), changed: new Set() });
  return edits.get(stored.key)!;
}

/**
 * Opens the plan that `id` names for a change to its content. The first call
 * for a plan adds its edit to `edits`.
 *
 * @returns `stored`: the plan as loaded. `plan`: the plan of the edit, to change
 *          in place. `changed`: the pointers of the items that the edit adds or
 *          replaces, to add to.
 *
 * @throws {Refusal} For an unknown plan or a file that does not parse.
 */
function open(state: Loaded, edits: Edits, id: string): { stored: Stored; plan: Plan; changed: Set<string> } {
  const stored = parsed(resolvePlan(state, id));
  const edit = draft(edits, stored);
  return { stored, plan: edit.plan!, changed: edit.changed };
}

/** A list of items in a plan: `owner[list]`, which is absent when the list is empty. */
interface ItemList {
  list: ListName;
  /** The pointer of the list. */
  pointer: string;
  /** The plan, or the decision that holds a `changes` or `alternatives` list. */
  owner: Record<string, { id: string }[] | undefined>;
}

/** Returns the item lists of a plan and of its decisions, empty ones included. */
function itemLists(plan: Plan): ItemList[] {
  const top = (["decisions", "outcome", "non_goals", "relations"] as const).map((list) => ({ list, pointer: `/${list}`, owner: plan }));
  const nested = (plan.decisions ?? []).flatMap((decision) =>
    NESTED.map((list) => ({ list, pointer: `/decisions/${decision.id}/${list}`, owner: decision })),
  );
  return [...top, ...nested] as unknown as ItemList[];
}

/** Returns the list that holds item `itemId` and the index of the item, or throws a `Refusal`. */
function locate(plan: Plan, key: string, itemId: string): ItemList & { index: number } {
  for (const found of itemLists(plan)) {
    const index = (found.owner[found.list] ?? []).findIndex((item) => item.id === itemId);
    if (index >= 0) return { ...found, index };
  }
  return refuse(`No item ${itemId}`, key);
}

/**
 * Returns an unused item id: `prefix` plus the lowest number above the
 * highest safe integer that follows `prefix` in an item id of the plan, for
 * which `taken` is false.
 *
 * @param plan The plan.
 * @param prefix The prefix of the id.
 * @param taken Whether an id is unavailable although the plan does not hold it.
 */
function nextId(plan: Plan, prefix: string, taken: (id: string) => boolean): string {
  const numbers = itemLists(plan)
    .flatMap(({ list, owner }) => owner[list] ?? [])
    .flatMap(({ id }) => (id.startsWith(prefix) && /^\d+$/.test(id.slice(prefix.length)) ? [Number(id.slice(prefix.length))] : []))
    .filter(Number.isSafeInteger);
  let n = Math.max(0, ...numbers) + 1;
  while (taken(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

/** Removes the item at `at.index`, and the list when it was the last item. */
function removeAt(at: ItemList & { index: number }): void {
  at.owner[at.list]!.splice(at.index, 1);
  if (!at.owner[at.list]!.length) delete at.owner[at.list];
}

/**
 * Returns `item` in stored form: its path fields as `toStored` gives them,
 * and each need of a change on a change of its own plan, `<plan>/<id>`, as
 * the bare id. A path that does not exist is taken as written, relative to
 * the repo root.
 *
 * @param state The loaded stores. Mutated: a repo that a path registers is
 *              added to its registry.
 * @param stored The plan that gets the item.
 * @param list The list of the item.
 * @param item The item, with paths and needs as written.
 * @param pointer The pointer of the item.
 *
 * @throws {Refusal} With one issue for each path that does not resolve.
 */
async function storedItem(state: Loaded, stored: Stored, list: ListName, item: Item, pointer: string): Promise<Item> {
  const ctx: PathCtx = {
    root: state.repo === undefined ? undefined : state.registry.get(state.repo),
    repo: state.repo,
    registry: state.registry,
    store: stored.repo !== undefined && stored.repo === state.repo ? "repo" : "global",
  };
  const converted = { ...item };
  const issues: Issue[] = [];
  for (const field of PATH_FIELDS[list] ?? []) {
    const input = item[field];
    if (typeof input !== "string") continue;
    const resolved = await toStored(input, ctx, true);
    if (resolved.ok) converted[field] = resolved.path;
    else {
      const candidates = resolved.candidates.length ? { candidates: resolved.candidates } : {};
      issues.push({ plan: stored.key, pointer: `${pointer}/${field}`, severity: "error", message: `${input} ${UNRESOLVED[resolved.reason]}`, ...candidates });
    }
  }
  if (issues.length) throw new Refusal(issues);
  for (const [name, root] of await readRegistry()) if (!state.registry.has(name)) state.registry.set(name, root);
  if (list === "changes" && Array.isArray(item.needs)) {
    const plans = parsedPlans(state.plans);
    converted.needs = item.needs.map((need: unknown) => {
      const split = typeof need === "string" ? splitNeed(need) : undefined;
      if (split === undefined) return need;
      const target = resolveTarget(split.plan, stored.key, plans, state.repos);
      return "key" in target && target.key === stored.key ? split.id : need;
    });
  }
  return converted;
}

/**
 * Returns the write and graph issues of some plans.
 *
 * @param plans The parsed plans by key.
 * @param state The loaded stores.
 * @param changed The keys of the plans to validate, each with the pointers of
 *                its added or replaced items. A key not in `plans` is skipped.
 * @param definitions The definitions of source files by absolute path.
 */
function issuesOf(plans: Map<string, Plan>, state: State, changed: Map<string, Set<string>>, definitions: ValidateCtx["definitions"]): Issue[] {
  const graph = buildGraph(plans, state.repos);
  const own = [...changed].flatMap(([key, items]) => {
    const plan = plans.get(key);
    return plan ? validateWrite(plan, { key, owner: ownerOf(key), registry: state.registry, changed: items, graph, definitions, done: state.done }) : [];
  });
  return [...own, ...graphIssues(graph)];
}

/**
 * Takes the lock of the plan stores, waiting for a holder.
 *
 * @param onCompromised Called when the lock is lost while held: it went stale,
 *                      or another process took it.
 *
 * @returns The function that releases the lock.
 */
async function lockStores(onCompromised: (error: Error) => void): Promise<() => Promise<void>> {
  const file = join(stateDir(), "plans.lock");
  await mkdir(stateDir(), { recursive: true });
  // proper-lockfile resolves the real path of the file, so it must exist.
  await writeFile(file, "", { flag: "a" });
  return lockfile.lock(file, { retries: { retries: 200, factor: 1.2, minTimeout: 10, maxTimeout: 200 }, onCompromised });
}

/**
 * Makes one write to the plan stores under their lock: registers the cwd's
 * repo, loads every store and the done changes, applies `apply`, and writes
 * the edited plans when the edits introduce no error. An issue is introduced when no issue with its
 * plan, pointer and message was there before.
 *
 * @param cwd The current directory.
 * @param apply Fills the edits from the loaded stores. Returns the id of an
 *              added item, if any. A `Refusal` it throws becomes the result.
 */
async function write(cwd: string, apply: (state: State, edits: Edits) => Promise<string | undefined> | string | undefined): Promise<Result> {
  let lost: Error | undefined;
  const release = await lockStores((error) => (lost = error));
  try {
    if (await gitRoots(cwd)) await registerRepo(cwd);
    const state = await loadState(cwd);
    const edits: Edits = new Map();
    let itemId: string | undefined;
    try {
      itemId = await apply(state, edits);
    } catch (error) {
      if (error instanceof Refusal) return { ok: false, issues: error.issues };
      throw error;
    }
    const before = parsedPlans(state.plans);
    const after = new Map(before);
    for (const [key, edit] of edits) edit.plan ? after.set(key, edit.plan) : after.delete(key);
    const definitions = await definitionsByPath([...edits].flatMap(([key, edit]) => (edit.plan ? symbolFiles(edit.plan, ownerOf(key), state.registry) : [])));
    const issueId = (issue: Issue) => JSON.stringify([issue.plan, issue.pointer, issue.message]);
    const known = new Set(issuesOf(before, state, new Map([...edits.keys()].map((key) => [key, new Set<string>()])), definitions).map(issueId));
    const introduced = issuesOf(after, state, new Map([...edits].map(([key, edit]) => [key, edit.changed])), definitions).filter((issue) => !known.has(issueId(issue)));
    if (introduced.some((issue) => issue.severity === "error")) return { ok: false, issues: introduced };
    if (lost) throw lost;
    for (const edit of edits.values()) {
      if (edit.plan) await writePlan(edit.file, edit.plan, edit.doc);
      else if (edit.archiveTo !== undefined) {
        await mkdir(dirname(edit.archiveTo), { recursive: true });
        await rename(edit.file, edit.archiveTo);
      } else await removeFile(edit.file);
    }
    return { ok: true, issues: introduced, ...(typeof itemId === "string" && { itemId }) };
  } finally {
    if (!lost) await release();
  }
}

/** Sets the scalar fields of `plan` to the values of `fields`. `null` removes a field. */
function applyFields(plan: Plan, fields: Fields): void {
  for (const [field, value] of Object.entries(fields)) {
    if (value === null) delete (plan as Record<string, unknown>)[field];
    else (plan as Record<string, unknown>)[field] = value;
  }
}

/**
 * Creates a plan.
 *
 * @param cwd The current directory.
 * @param id The plan id, a kebab-case slug.
 * @param fields The scalar fields; `title` and `summary` are required.
 * @param opts `store`: the store of the plan. Default: the store of the cwd's
 *             repo, or the global store outside a git repo.
 *
 * @returns Not `ok` for a bad id, an id that is taken (in the store, or between
 *          the global store and any loaded store), an id whose
 *          changes commits record as done, the repo store outside a git
 *          repo, and fields that fail validation.
 */
export function create(cwd: string, id: string, fields: Fields, opts: { store?: Stored["store"] } = {}): Promise<Result> {
  return write(cwd, async (state, edits) => {
    const store = opts.store ?? (state.repo === undefined ? "global" : "repo");
    if (!PLAN_ID.test(id)) refuse(`"${id}" is not a kebab-case id`);
    if (store === "repo" && state.repo === undefined) refuse(`${cwd} is not in a git repo, so it has no repo store`);
    const key = planKey(id, store === "repo" ? state.repo : undefined);
    const file = join((await storeDirs(cwd))[store]!, `${id}.yaml`);
    const taken = [...state.plans.values()].filter((s) => s.key === key || (s.id === id && (store === "global" || s.store === "global"))).map((s) => s.file);
    if (taken.length) refuse(`Plan id ${id} is taken: ${taken.join(", ")}`);
    if ([...state.done].some((done) => done.startsWith(changeKey(key, ""))))
      refuse(`Plan id ${id} is taken: commits record changes of ${key} as done, which a new plan ${key} would get`);
    const plan = {} as Plan;
    applyFields(plan, fields);
    edits.set(key, { file, plan, changed: new Set([""]) });
  });
}

/**
 * Sets scalar fields of a plan.
 *
 * @param cwd The current directory.
 * @param id The plan: a bare id or `<repo>:<id>`.
 * @param fields The new values. `null` removes an optional field.
 */
export function set(cwd: string, id: string, fields: Fields): Promise<Result> {
  return write(cwd, (state, edits) => {
    const { plan, changed } = open(state, edits, id);
    applyFields(plan, fields);
    for (const field of Object.keys(fields)) changed.add(`/${field}`);
  });
}

/** Returns the pointers that mark item `id` of the list at `pointer` as added or replaced. A decision's own fields only, not its changes. */
function changedPointers(list: ListName, pointer: string, id: string): string[] {
  return list === "decisions" ? Object.keys(ITEMS.decisions.properties).map((field) => `${pointer}/${id}/${field}`) : [`${pointer}/${id}`];
}

/**
 * Adds an item to a list of a plan with id `itemId`, by default the prefix of
 * the list (`d` decisions, `c` changes, `a` alternatives, `o` outcome, `n`
 * non_goals, `r` relations) and a number. The id of a change of the plan
 * that a commit records as done is not used.
 *
 * @param cwd The current directory.
 * @param id The plan: a bare id or `<repo>:<id>`.
 * @param list The list.
 * @param item The item without `id`. Its paths are as written, see
 *             `toStored`. A decision has no `changes` or `alternatives`.
 * @param parent The id of the decision that gets the item, for `changes` and
 *               `alternatives` only.
 * @param itemId The id of the new item. A taken or invalid id, or the id of
 *               a change of the plan that a commit records as done, is
 *               refused.
 *
 * @returns `itemId`: the id of the new item.
 */
export function add(cwd: string, id: string, list: ListName, item: Item, parent?: string, itemId?: string): Promise<Result> {
  return write(cwd, async (state, edits) => {
    const { stored, plan, changed } = open(state, edits, id);
    const nested = NESTED.some((name) => name === list);
    if (nested && parent === undefined) refuse(`An item of ${list} needs parent: the id of its decision`, stored.key);
    if (!nested && parent !== undefined) refuse(`An item of ${list} takes no parent`, stored.key);
    const at = itemLists(plan).find((found) => found.list === list && (!nested || found.pointer === `/decisions/${parent}/${list}`));
    if (!at) return refuse(`No decision ${parent}`, stored.key);
    if (itemId !== undefined && isDoneChange(state, stored.key, itemId))
      refuse(`Item id ${itemId} is taken: a commit records ${changeKey(stored.key, itemId)} as done`, stored.key);
    const newId = itemId ?? nextId(plan, ID_PREFIX[list], (candidate) => isDoneChange(state, stored.key, candidate));
    const { id: _, ...fields } = await storedItem(state, stored, list, item, `${at.pointer}/${newId}`);
    at.owner[list] = [...(at.owner[list] ?? []), { id: newId, ...fields }];
    for (const pointer of changedPointers(list, at.pointer, newId)) changed.add(pointer);
    return newId;
  });
}

/**
 * Replaces one item of a plan. A decision keeps its `changes` and
 * `alternatives`.
 *
 * @param cwd The current directory.
 * @param id The plan: a bare id or `<repo>:<id>`.
 * @param itemId The id of the item.
 * @param item The new item without `id`. A field it leaves out is removed, the
 *             `needs` of a change included.
 */
export function update(cwd: string, id: string, itemId: string, item: Item): Promise<Result> {
  return write(cwd, async (state, edits) => {
    const { stored, plan, changed } = open(state, edits, id);
    const at = locate(plan, stored.key, itemId);
    const old = at.owner[at.list]![at.index] as Item;
    const kept = at.list === "decisions" ? Object.fromEntries(NESTED.flatMap((field) => (field in old ? [[field, old[field]]] : []))) : {};
    const { id: _, ...fields } = await storedItem(state, stored, at.list, item, `${at.pointer}/${itemId}`);
    at.owner[at.list]![at.index] = { id: itemId, ...fields, ...kept };
    for (const pointer of changedPointers(at.list, at.pointer, itemId)) changed.add(pointer);
  });
}

/** Returns the ids of the changes outside `removed` that need a change in `removed`, directly or through other changes, in natural order. */
function dependentChanges(plan: Plan, removed: Set<string>): string[] {
  const all = (plan.decisions ?? []).flatMap((decision) => decision.changes ?? []);
  const reached = new Set(removed);
  for (let grew = true; grew; ) {
    grew = false;
    for (const change of all)
      if (!reached.has(change.id) && (change.needs ?? []).some((id) => reached.has(id))) {
        reached.add(change.id);
        grew = true;
      }
  }
  return [...reached].filter((id) => !removed.has(id)).sort(naturalOrder);
}

/**
 * Removes one item of a plan. A decision goes with its changes and
 * alternatives, and from every `needs` list of the plan.
 *
 * @param cwd The current directory.
 * @param id The plan: a bare id or `<repo>:<id>`.
 * @param itemId The id of the item.
 *
 * @returns Not `ok` when a change that stays needs a removed change, directly or
 *          through other changes, or a change of another plan needs a
 *          removed change; the issue lists each such change.
 */
export function remove(cwd: string, id: string, itemId: string): Promise<Result> {
  return write(cwd, (state, edits) => {
    const { stored, plan } = open(state, edits, id);
    const at = locate(plan, stored.key, itemId);
    const item = at.owner[at.list]![at.index] as { id: string; changes?: { id: string }[] };
    const removedChanges = new Set(at.list === "changes" ? [itemId] : at.list === "decisions" ? (item.changes ?? []).map((change) => change.id) : []);
    const what = at.list === "changes" ? "it" : "its changes";
    const dependents = dependentChanges(plan, removedChanges);
    if (dependents.length)
      refuse(`${itemId} is not removed: ${dependents.join(", ")} need${dependents.length > 1 ? "" : "s"} ${what}, directly or through other changes. Update or remove those first`, stored.key);
    const outside = buildGraph(parsedPlans(state.plans), state.repos)
      .needs.resolved.filter((e) => e.to === stored.key && e.from !== stored.key && removedChanges.has(e.target))
      .map((e) => changeKey(e.from, e.change));
    if (outside.length)
      refuse(`${itemId} is not removed: ${[...new Set(outside)].sort(naturalOrder).join(", ")} of other plans need ${what}. Update or remove those needs first`, stored.key);
    removeAt(at);
    if (at.list === "decisions")
      for (const change of (plan.decisions ?? []).flatMap((decision) => decision.changes ?? [])) {
        const needs = change.needs?.filter((needed) => needed !== itemId);
        if (needs?.length) change.needs = needs;
        else delete change.needs;
      }
  });
}

/**
 * Records a review of a plan: the date and the hash of its content.
 *
 * @param cwd The current directory.
 * @param id The plan: a bare id or `<repo>:<id>`.
 */
export function review(cwd: string, id: string): Promise<Result> {
  return write(cwd, (state, edits) => {
    const { plan } = open(state, edits, id);
    plan.review = { date: localDate(), hash: planHash(plan) };
  });
}

/** Returns today's date in local time as YYYY-MM-DD. */
function localDate(): string {
  // The sv-SE locale formats a date as YYYY-MM-DD.
  return new Date().toLocaleDateString("sv-SE");
}

/** Returns `completed/<date>-<id>.yaml` in the directory of `file`, with `-2`, `-3`… before `.yaml` when the name exists. Date: today, local. */
function archivePath(file: string, id: string): string {
  const stem = join(dirname(file), "completed", `${localDate()}-${id}`);
  let path = `${stem}.yaml`;
  for (let n = 2; existsSync(path); n++) path = `${stem}-${n}.yaml`;
  return path;
}

/**
 * Ends plan `id` as completed or dropped: applies the `effects` of that to the
 * plans that relate to it, then archives or removes the plan file. A repeat
 * of a call that failed does not add an open decision a second time.
 *
 * @param cwd The current directory.
 * @param id The plan: a bare id or `<repo>:<id>`.
 * @param outcome Whether the plan was completed or dropped.
 * @param archive Whether the plan file moves to `completed/`; else it is removed.
 */
function finish(cwd: string, id: string, outcome: "complete" | "drop", archive: boolean): Promise<Result> {
  return write(cwd, (state, edits) => {
    const finished = resolvePlan(state, id);
    const graph = buildGraph(parsedPlans(state.plans), state.repos);
    for (const effect of effects(graph, finished.key, outcome)) {
      const { plan, changed } = draft(edits, state.plans.get(effect.plan)!);
      if (effect.removeRelation !== undefined) removeAt(locate(plan!, effect.plan, effect.removeRelation));
      let opened = effect.openIssue === undefined ? undefined : plan!.decisions?.find((decision) => decision.issue === effect.openIssue)?.id;
      if (effect.openIssue !== undefined && opened === undefined) {
        opened = nextId(plan!, ID_PREFIX.decisions, (candidate) => isDoneChange(state, effect.plan, candidate));
        plan!.decisions = [...(plan!.decisions ?? []), { id: opened, issue: effect.openIssue }];
        changed.add(`/decisions/${opened}`);
      }
      if (effect.removeNeed !== undefined) {
        // The open decision takes the place of the need, so the change stays blocked until the decision is settled.
        const { change, need } = effect.removeNeed;
        const needing = changes(plan!).find((found) => found.change.id === change)!.change;
        const needs = [...new Set(needing.needs!.map((n) => (n === need ? opened : n)).filter((n) => n !== undefined))];
        if (needs.length) needing.needs = needs;
        else delete needing.needs;
      }
    }
    // Last: `write` writes the edits in order, so after a failed write the plan still exists and the call can be repeated.
    const edit = draft(edits, finished);
    edit.plan = undefined;
    if (archive) edit.archiveTo = archivePath(finished.file, finished.id);
  });
}

/** The pi flag that makes {@link complete} remove a plan in place of archiving it. */
export const REMOVE_COMPLETED_FLAG = "plans-remove-completed";

/**
 * Ends a completed plan: moves its file to `completed/<date>-<id>.yaml` in its
 * store, outside the plans that the store reads (date: today, local; `-2`,
 * `-3`… before `.yaml` when the name exists), and applies the edits that
 * follow to the plans related to it, see {@link effects}.
 *
 * @param cwd The current directory.
 * @param id The plan: a bare id or `<repo>:<id>`.
 * @param opts `remove`: remove the plan file as {@link drop} does, in place of
 *             the move.
 *
 * @throws {Error} When the move or removal fails. The plan stays, and a repeat
 *                 of the call completes it.
 */
export function complete(cwd: string, id: string, opts: { remove?: boolean } = {}): Promise<Result> {
  return finish(cwd, id, "complete", !opts.remove);
}

/**
 * Removes a plan that will not be done, removes the relations to it, and adds
 * an open decision to some related plans, with an issue that depends on the
 * relation type, see {@link effects}. The file goes to the trash when a
 * `trash` command is on PATH, else it is deleted.
 *
 * @param cwd The current directory.
 * @param id The plan: a bare id or `<repo>:<id>`.
 *
 * @throws {Error} When the removal fails. The plan stays, and a repeat of the
 *                 call drops it.
 */
export function drop(cwd: string, id: string): Promise<Result> {
  return finish(cwd, id, "drop", false);
}

/** Returns the state of each change of a plan that passes the schema, see {@link changeStates}. */
function statesOf(stored: Stored, graph: Graph, done: Set<string>): Map<string, ChangeState> {
  const needKeys = new Map(graph.needs.resolved.filter((e) => e.from === stored.key).map((e) => [e.need, changeKey(e.to, e.target)]));
  return changeStates(stored.plan, { key: stored.key, gates: gates(graph, stored.key), isDone: (key) => done.has(key), needKey: (need) => needKeys.get(need) });
}

/** Returns the row of a plan that passes the schema. */
function rowOf(stored: Stored, graph: Graph, done: Set<string>): Row {
  const { title, summary, kind, priority } = stored.plan;
  const states = [...statesOf(stored, graph, done).values()];
  return {
    id: stored.id,
    title,
    summary,
    ...(kind !== undefined && { kind }),
    ...(priority !== undefined && { priority }),
    stage: stage(stored.plan),
    reviewed: reviewed(stored.plan),
    size: size(stored.plan),
    influence: influence(graph, stored.key),
    progress: {
      done: states.filter((s) => s.state === "done").length,
      ready: states.filter((s) => s.state === "ready").length,
    },
  };
}

/**
 * Returns the canonical path that a `touches` filter names: a file as
 * `resolvePath` resolves it, or a directory relative to the cwd or to the
 * root of its repo.
 *
 * @throws {Error} When the input names no path or more than one file.
 */
async function touchedPath(cwd: string, input: string): Promise<string> {
  const roots = await gitRoots(cwd);
  const resolved = resolvePath(roots && (await fileIndex(roots.root)), input);
  if (resolved.ok) return resolved.path;
  const directory = [cwd, ...(roots ? [roots.root] : [])].map((base) => resolve(base, expandHome(input))).find((path) => existsSync(path));
  if (resolved.reason === "none" && directory !== undefined) return canonical(directory);
  throw new Error(`${input} ${UNRESOLVED[resolved.reason]}${resolved.candidates.length ? ` (${resolved.candidates.join(", ")})` : ""}`);
}

/**
 * Returns the rows of the plans in the stores visible from `cwd` that pass
 * the schema. No stale check.
 *
 * @param cwd The current directory.
 * @param filter The values a row must have.
 * @param sort The order. Without it, and for ties, rows are in natural id order.
 */
export async function list(cwd: string, filter: Filter = {}, sort?: Sort): Promise<Row[]> {
  const state = await loadState(cwd);
  const graph = buildGraph(parsedPlans(state.plans), state.repos);
  const touched = filter.touches === undefined ? undefined : await touchedPath(cwd, filter.touches);
  const touches = (stored: Stored) =>
    pathRefs(stored.plan).some((ref) => {
      const path = fromStored(ref.path, stored.repo, state.registry);
      return path !== undefined && isUnder(canonical(path), touched!);
    });
  const rows = [...state.plans.values()]
    .filter((stored) => stored.visible && !stored.issues.length)
    .filter((stored) => filter.store === undefined || stored.store === filter.store)
    .filter((stored) => touched === undefined || touches(stored))
    .map((stored) => rowOf(stored, graph, state.done))
    .filter((row) => filter.ready === undefined || row.progress.ready > 0 === filter.ready)
    .filter((row) => (["kind", "priority", "stage", "reviewed"] as const).every((field) => filter[field] === undefined || row[field] === filter[field]));
  const compare: Record<Sort, (a: Row, b: Row) => number> = {
    priority: (a, b) => (a.priority ?? 4) - (b.priority ?? 4),
    dependents: (a, b) => b.influence.dependents - a.influence.dependents,
    size: (a, b) => a.size.changes - b.size.changes || a.size.paths - b.size.paths,
  };
  return rows.sort((a, b) => (sort ? compare[sort](a, b) : 0) || naturalOrder(a.id, b.id));
}

/**
 * Returns a summary of a plan as YAML: its row, its relations with the
 * summaries of their targets, the issues of its open decisions, its stale
 * paths, the state of each change (`changes`: the ids of the `ready`
 * changes, the `blocked` changes with what each waits on, and the ids of the
 * `done` changes, see {@link changeStates}), and the change order (`order`).
 * An empty part is left out.
 *
 * @param cwd The current directory.
 * @param id The plan: a bare id or `<repo>:<id>`.
 *
 * @throws {Error} For an unknown plan or one that fails the schema.
 */
export async function brief(cwd: string, id: string): Promise<string> {
  const state = await loadState(cwd);
  const stored = resolvePlan(state, id);
  if (stored.issues.length) refuse(`Plan ${stored.key} fails the schema`, stored.key);
  const graph = buildGraph(parsedPlans(state.plans), state.repos);
  const plan = stored.plan;
  const summaryOf = (target: string) => {
    const resolved = resolveTarget(target, stored.key, graph.plans, state.repos);
    return "key" in resolved ? graph.plans.get(resolved.key)!.summary : undefined;
  };
  const definitions = await definitionsByPath(symbolFiles(plan, stored.repo, state.registry));
  const stale = checkStale(plan, { key: stored.key, owner: stored.repo, registry: state.registry, changed: new Set(), graph, definitions, done: state.done });
  const states = [...statesOf(stored, graph, state.done)];
  const present = <T>(items: T[] | undefined) => (items?.length ? items : undefined);
  const ids = (kind: ChangeState["state"]) => present(states.filter(([, s]) => s.state === kind).map(([changeId]) => changeId));
  const blocked = present(states.filter(([, s]) => s.state === "blocked"));
  const changeParts = { ready: ids("ready"), blocked: blocked && Object.fromEntries(blocked.map(([changeId, s]) => [changeId, s.waits])), done: ids("done") };
  const open = openDecisions(plan);
  return stringify({
    ...rowOf(stored, graph, state.done),
    relations: present(plan.relations)?.map(({ type, plan: target, reason }) => ({ type, plan: target, summary: summaryOf(target), reason })),
    open_decisions: present(open) && Object.fromEntries(open.map((decision) => [decision.id, decision.issue])),
    stale: present(stale)?.map((issue) => `${issue.pointer}: ${issue.message}`),
    changes: states.length ? changeParts : undefined,
    order: present(order(plan)),
  });
}

/**
 * Returns the change keys, `<plan key>/<change id>`, of changes named as
 * `<plan>/<change id>`, where `<plan>` is an id argument: `<repo>:<id>`, or a
 * bare id, which names the plan in the store of the cwd's repo if it holds
 * one, else the plan in the global store.
 *
 * @param cwd The current directory.
 * @param inputs The changes as written.
 *
 * @returns The change keys, in input order.
 *
 * @throws {Error} With one line for each input that is not of that form, names
 *                 no plan or a plan that fails the schema, or names no change of
 *                 its plan.
 */
export async function resolveChangeKeys(cwd: string, inputs: string[]): Promise<string[]> {
  const state = await loadAll(cwd);
  const keys: string[] = [];
  const problems: Issue[] = [];
  for (const input of inputs) {
    const split = splitNeed(input);
    try {
      if (split === undefined) refuse(`${input} is not <plan>/<change id>`);
      const stored = resolvePlan(state, split.plan);
      if (stored.issues.length) refuse(`Plan ${stored.key} fails the schema`, stored.key);
      if (!changes(stored.plan).some(({ change }) => change.id === split.id)) refuse(`Plan ${stored.key} has no change ${split.id}`, stored.key);
      keys.push(changeKey(stored.key, split.id));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      problems.push(...error.issues);
    }
  }
  if (problems.length) throw new Refusal(problems);
  return keys;
}

/**
 * Returns top-level fields of a plan as YAML.
 *
 * @param cwd The current directory.
 * @param id The plan: a bare id or `<repo>:<id>`.
 * @param sections The fields. Default: all but `review`. The alternatives of
 *                 settled decisions are left out unless `alternatives` is a
 *                 section; `alternatives` without `decisions` gives the decisions
 *                 that have alternatives, with `id`, `what`, `issue` and
 *                 `alternatives` only. For a plan that fails the schema, the
 *                 fields are as stored, and any field that the plan stores can be
 *                 given as a section. `alternatives` has no effect.
 *
 * @returns The fields. For a plan that fails the schema, also `issues`, one
 *          `<pointer>: <message>` line for each load issue (see `Stored.issues`),
 *          in place of a stored field `issues`.
 *
 * @throws {Error} For an unknown plan, a file that does not parse, or an unknown
 *                 section.
 */
export async function read(cwd: string, id: string, sections?: string[]): Promise<string> {
  const stored = parsed(resolvePlan(await loadAll(cwd), id));
  const plan = stored.plan as Record<string, unknown> & Pick<Plan, "decisions">;
  const known = new Set([...Object.keys(Plan.properties), "alternatives", ...(stored.issues.length ? Object.keys(plan) : [])]);
  const unknown = (sections ?? []).filter((section) => !known.has(section));
  if (unknown.length) throw new Error(`Unknown sections: ${unknown.join(", ")}. Sections: ${[...known].join(", ")}`);
  const fields = sections ?? Object.keys(plan).filter((field) => field !== "review");
  const chosen: Record<string, unknown> = Object.fromEntries(fields.filter((field) => field in plan).map((field) => [field, plan[field]]));
  if (stored.issues.length) return stringify({ ...chosen, issues: stored.issues.map((issue) => `${issue.pointer}: ${issue.message}`) });
  if (!sections?.includes("alternatives"))
    chosen.decisions &&= plan.decisions!.map(({ alternatives, ...decision }) => (decision.what === undefined ? { ...decision, alternatives } : decision));
  else if (!("decisions" in chosen)) {
    const withAlternatives = (plan.decisions ?? []).filter((decision) => decision.alternatives?.length);
    if (withAlternatives.length) chosen.decisions = withAlternatives.map(({ id: decisionId, what, issue, alternatives }) => ({ id: decisionId, what, issue, alternatives }));
  }
  return stringify(chosen);
}

/**
 * Returns the relations of plans as indented text.
 *
 * @param cwd The current directory.
 * @param id A plan: a bare id or `<repo>:<id>`.
 *
 * @returns With `id`: the plan, then one line for each relation it stores (`→`)
 *          and each relation to it (`←`): `<type> <key>: <summary>`, and one
 *          `needs` line for each other plan that its changes need a change of
 *          or whose changes need a change of it. Without: the tracks with a plan
 *          visible from `cwd`, a blank line between them. A track starts with
 *          the plans that depend on no other; under each plan come the plans
 *          that depend on it, as `<type> <key>: <summary>`.
 */
export async function tree(cwd: string, id?: string): Promise<string> {
  const state = await loadAll(cwd);
  const graph = buildGraph(parsedPlans(state.plans), state.repos);
  const label = (key: string) => {
    const summary = graph.plans.get(key)?.summary;
    return summary === undefined ? key : `${key}: ${summary}`;
  };
  // One `needs` edge for each pair of plans that needs of changes connect.
  const needEdges = (all: NeedEdge[]) => [...new Map(all.filter((e) => e.from !== e.to).map((e) => [`${e.from}\0${e.to}`, { from: e.from, to: e.to, type: "needs" }])).values()];
  if (id !== undefined) {
    const { key } = resolvePlan(state, id);
    const stored = [...graph.edges, ...graph.external, ...graph.unknown, ...needEdges([...graph.needs.resolved, ...graph.needs.external, ...graph.needs.unknown])];
    const stores = stored.filter((edge) => edge.from === key).map((edge) => `  → ${edge.type} ${label(edge.to)}`);
    const targeted = [...graph.edges, ...needEdges(graph.needs.resolved)].filter((edge) => edge.to === key && edge.from !== key).map((edge) => `  ← ${edge.type} ${label(edge.from)}`);
    return [label(key), ...stores, ...targeted].join("\n");
  }
  const depends = [...graph.edges.filter((edge) => (edge.type === "after" || edge.type === "only_with") && edge.from !== edge.to), ...needEdges(graph.needs.resolved)];
  const lines = (key: string, above: string[], type?: string): string[] => [
    `${"  ".repeat(above.length)}${type === undefined ? "" : `${type} `}${label(key)}`,
    // A plan above this one is a cycle; it is not repeated.
    ...depends.filter((edge) => edge.to === key && !above.includes(edge.from)).flatMap((edge) => lines(edge.from, [...above, key], edge.type)),
  ];
  return tracks(graph)
    .filter((track) => track.some((key) => state.plans.get(key)!.visible))
    .map((track) => {
      const roots = track.filter((key) => !depends.some((edge) => edge.from === key));
      // A track that is one cycle has no root.
      return (roots.length ? roots : track.slice(0, 1)).flatMap((root) => lines(root, [])).join("\n");
    })
    .join("\n\n");
}

/** The progress of one plan, see {@link planProgress}. */
export interface PlanProgress {
  /** The plan key. */
  key: string;
  /** The number of open decisions. */
  open: number;
  /** Each change: its id, whether a commit records it as done, and the absolute paths of its `path` and `to`. */
  changes: { id: string; done: boolean; paths: string[] }[];
}

/**
 * Returns the progress of plans: their open decisions, and the done state and
 * paths of their changes.
 *
 * @param cwd The current directory.
 * @param keys The plan keys.
 *
 * @returns One entry per key, in input order. A key of no loaded plan, or of
 *          a plan that fails the schema, is left out. A path of a repo
 *          outside the registry is left out.
 */
export async function planProgress(cwd: string, keys: string[]): Promise<PlanProgress[]> {
  const state = await loadState(cwd);
  return keys.flatMap((key) => {
    const stored = state.plans.get(key);
    if (stored === undefined || stored.issues.length) return [];
    const absolute = (path: string | undefined) => (path === undefined ? [] : [fromStored(path, stored.repo, state.registry)].filter((p) => p !== undefined));
    return [
      {
        key,
        open: openDecisions(stored.plan).length,
        changes: changes(stored.plan).map(({ change }) => ({
          id: change.id,
          done: isDoneChange(state, key, change.id),
          paths: [...absolute(change.path), ...absolute(change.to)],
        })),
      },
    ];
  });
}
