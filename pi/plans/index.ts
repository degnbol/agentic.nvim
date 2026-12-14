// The plan store tools: `plan_query` reads and `plan_edit` writes the plans.
// An `edit` or `write` of a file in a plan store is blocked, so every write
// is validated.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import Type from "typebox";
import { registerGate } from "../permissions/gate.ts";
import { canonical, gitRoots, toolPath } from "../lib/paths.ts";
import { checkAll, formatIssue } from "./check.ts";
import type { Issue } from "./graph.ts";
import { add, brief, complete, create, drop, list, read, remove, review, type Row, set, tree, update } from "./ops.ts";
import { registerRepo } from "./repos.ts";
import { Fields, ITEMS, type ListName, Plan } from "./schema.ts";
import { inPlanStore } from "./store.ts";

/**
 * Returns a deep copy of a schema without the `pattern`s that have a
 * `patternErrorMessage`. Pi checks tool arguments against the parameter
 * schema and reports a failed pattern as the regex; the store validation
 * reports the message instead.
 *
 * @param schema A TypeBox schema.
 */
function withoutMessagePatterns<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(withoutMessagePatterns) as T;
  if (typeof schema !== "object" || schema === null) return schema;
  const descriptors = Object.getOwnPropertyDescriptors(schema);
  if ("patternErrorMessage" in descriptors) {
    delete descriptors.pattern;
    delete descriptors.patternErrorMessage;
  }
  for (const descriptor of Object.values(descriptors)) if ("value" in descriptor) descriptor.value = withoutMessagePatterns(descriptor.value);
  return Object.defineProperties({}, descriptors) as T;
}

const PLAN_ARG = "A plan: its id, or <repo>:<id> for a plan in the store of another repo.";

const QueryParams = Type.Object({
  op: Type.Enum(["list", "brief", "read", "tree", "check"], {
    description:
      "list: one row of computed values for each plan visible from the cwd. brief: one plan's row, relations, open decisions, stale paths, change states (ready, blocked with what each waits on, done) and change order. read: fields of one plan as YAML. For a plan that fails the schema: its fields as stored, and its issues. tree: the tracks, which are groups of plans connected by after and only_with relations and by the needs of changes on changes of other plans, or with id the relations of one plan. check: the issues of the visible plans.",
  }),
  id: Type.Optional(Type.String({ description: `${PLAN_ARG} Needed by brief and read.` })),
  filter: Type.Optional(
    Type.Object(
      {
        kind: Type.Optional(Plan.properties.kind),
        priority: Type.Optional(Plan.properties.priority),
        stage: Type.Optional(
          Type.Enum(["problem", "draft", "settled", "spec"], {
            description:
              "problem: no changes. draft: an open decision or a change without path. settled: no open decision and every change has a path, but an add change with a symbol has no signature. spec: no open decision, every change has a path, and every add change with a symbol has a signature.",
          }),
        ),
        ready: Type.Optional(
          Type.Boolean({
            description:
              "Whether the plan has a ready change: one that is not done, of a plan with no after relation of its own and no conflicts relation in either direction, that needs no open decision and no undone change of another plan.",
          }),
        ),
        reviewed: Type.Optional(Type.Boolean({ description: "Whether the plan is unchanged since its review." })),
        store: Type.Optional(Type.Enum(["repo", "global"])),
        touches: Type.Optional(Type.String({ description: "A file or directory: the plan names it or a path under it." })),
      },
      { description: "For list: the values a plan must have." },
    ),
  ),
  sort: Type.Optional(Type.Enum(["priority", "dependents", "size"], { description: "For list. priority: 1 first. dependents: most first. size: fewest changes, then fewest paths, first." })),
  sections: Type.Optional(
    Type.Array(Type.String(), { description: "For read: the top-level fields. Default: all but review. The alternatives of settled decisions are left out unless `alternatives` is given. For a plan that fails the schema, any field it stores." }),
  ),
});

const EditParams = Type.Object({
  op: Type.Enum(["create", "set", "add", "update", "remove", "review", "complete", "drop"], {
    description:
      "create: a new plan from fields. set: scalar fields. add: an item to a list; returns its id. update: replace one item. remove: one item. review: record that the plan was reviewed as it is. complete: archive a done plan (remove it with the pi flag --plans-remove-completed) and update the plans that relate to it. drop: remove an abandoned plan and update the plans that relate to it.",
  }),
  id: Type.String({ description: `${PLAN_ARG} For create: the new id, a kebab-case slug.` }),
  store: Type.Optional(Type.Enum(["repo", "global"], { description: "For create. Default: repo in a git repo, else global." })),
  fields: Type.Optional({ ...Fields, description: "For create and set. null removes an optional field." }),
  list: Type.Optional(Type.Enum(Object.keys(ITEMS), { description: "For add." })),
  parent: Type.Optional(Type.String({ description: "For add to changes or alternatives: the id of the decision." })),
  item_id: Type.Optional(
    Type.String({
      description: "For update and remove. For add, optional: the id of the new item, which later calls can name; it need not describe the item, e.g. d-1. Default: the list prefix and a number.",
    }),
  ),
  item: Type.Optional(
    Type.Union(Object.values(ITEMS), {
      description:
        "For add and update: the item without id, in the shape of its list (in list order: decisions, changes, alternatives, outcome, non_goals, relations). A decision without what is open and needs issue. To settle it, update it with what, giving issue again to keep it, and remove the chosen alternative; the reasons of the other alternatives say why they were rejected. update replaces the whole item. A path is relative to the repo root, a unique path suffix, <repo>:<path>, absolute or ~/.",
    }),
  ),
});

/** The fields each op needs besides those its schema requires. */
const NEEDS: Record<string, string[]> = {
  brief: ["id"],
  read: ["id"],
  create: ["fields"],
  set: ["fields"],
  add: ["list", "item"],
  update: ["item_id", "item"],
  remove: ["item_id"],
};

/** Throws when `params` lacks a field that its `op` needs. */
function requireFields(tool: string, params: { op: string } & Record<string, unknown>): void {
  const missing = (NEEDS[params.op] ?? []).filter((field) => params[field] === undefined);
  if (missing.length) throw new Error(`${tool} op "${params.op}" needs ${missing.join(", ")}`);
}

/** Returns rows as tab-separated lines under a header line. */
function table(rows: Row[]): string {
  const header = ["id", "kind", "priority", "stage", "reviewed", "decisions", "changes", "done", "ready", "paths", "dependents", "affected", "title", "summary"];
  const lines = rows.map((row) =>
    [
      row.id,
      row.kind ?? "",
      row.priority ?? "",
      row.stage,
      row.reviewed,
      row.size.decisions,
      row.size.changes,
      row.progress.done,
      row.progress.ready,
      row.size.paths,
      row.influence.dependents,
      row.influence.affected,
      row.title,
      row.summary,
    ].join("\t"),
  );
  return [header.join("\t"), ...lines].join("\n");
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: undefined });
const issueLines = (issues: Issue[]) => issues.map(formatIssue).join("\n");

const REMOVE_COMPLETED_FLAG = "plans-remove-completed";

/** Throws `error` with a note that a failed complete or drop may have updated related plans, and that a repeat of the call finishes it. */
function repeatable(error: Error): never {
  throw new Error(`${error.message}\nRelated plans may already be updated. Repeat the same call to finish it.`, { cause: error });
}

export default function (pi: ExtensionAPI) {
  pi.registerFlag(REMOVE_COMPLETED_FLAG, { description: "plan_edit complete removes the plan, as drop does, in place of archiving it.", type: "boolean", default: false });

  pi.on("session_start", async (_event, ctx) => {
    if (!(await gitRoots(ctx.cwd))) return;
    await registerRepo(ctx.cwd).catch((error: Error) => ctx.ui.notify(`Plans: ${error.message}`, "error"));
  });

  registerGate(pi, (event, ctx) => {
    if (event.toolName !== "edit" && event.toolName !== "write") return;
    const { path } = event.input as { path?: unknown };
    if (typeof path !== "string") return;
    const target = canonical(toolPath(path, ctx.cwd));
    if (inPlanStore(target)) return { block: true, reason: `${path} is in a plan store. Change plans with the plan_edit tool.` };
  });

  pi.registerTool({
    name: "plan_query",
    label: "Plan query",
    description:
      "Read the plan store: list plans with computed values (stage, size, dependents, progress: done and ready changes), or get the brief, the fields, the relation tree or the issues of plans. A change is done when a commit in the history of HEAD has the trailer `Plan-Change: <repo>:<plan>/<change id>` (`<plan>/<change id>` for a plan of the global store).",
    promptSnippet: "Query the plan store: list, brief, read, tree, check",
    promptGuidelines: [
      "Plans live in the plan store. Read them with plan_query and change them with plan_edit; never edit plan files directly.",
      "Use plan_query before reading code for a planned change.",
    ],
    parameters: QueryParams,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      requireFields("plan_query", params);
      switch (params.op) {
        case "list": {
          const rows = await list(ctx.cwd, params.filter, params.sort);
          return text(rows.length ? table(rows) : "No plans match.");
        }
        case "brief":
          return text(await brief(ctx.cwd, params.id!));
        case "read":
          return text(await read(ctx.cwd, params.id!, params.sections));
        case "tree":
          return text((await tree(ctx.cwd, params.id)) || "No tracks.");
        default:
          return text(issueLines(await checkAll(ctx.cwd)) || "No issues.");
      }
    },
  });

  pi.registerTool({
    name: "plan_edit",
    label: "Plan edit",
    description:
      "Change the plan store: create a plan, set its fields, add, update or remove list items, record a review, complete or drop a plan. A write that introduces an error fails with the issues and changes nothing. Calls in one message run in call order, so a call can refer to an id that an earlier call adds.",
    promptSnippet: "Create and change plans in the plan store",
    promptGuidelines: ["When adding a decision with plan_edit, record its `provenance`."],
    parameters: withoutMessagePatterns(EditParams),
    executionMode: "sequential",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      requireFields("plan_edit", params);
      const { op, id } = params;
      // The union of an array of item schemas has no static type of its own; requireFields checks that add and update have an item.
      const item = params.item as Record<string, unknown> | undefined;
      const result = await {
        create: () => create(ctx.cwd, id, params.fields!, { store: params.store }),
        set: () => set(ctx.cwd, id, params.fields!),
        add: () => add(ctx.cwd, id, params.list as ListName, item!, params.parent, params.item_id),
        update: () => update(ctx.cwd, id, params.item_id!, item!),
        remove: () => remove(ctx.cwd, id, params.item_id!),
        review: () => review(ctx.cwd, id),
        complete: () => complete(ctx.cwd, id, { remove: pi.getFlag(REMOVE_COMPLETED_FLAG) === true }).catch(repeatable),
        drop: () => drop(ctx.cwd, id).catch(repeatable),
      }[op]();
      if (!result.ok) throw new Error(`Nothing was written.\n${issueLines(result.issues)}`);
      const done = `${op} ${id}: done${result.itemId === undefined ? "" : `, item ${result.itemId}`}`;
      return text([done, ...result.issues.map(formatIssue)].join("\n"));
    },
  });
}
