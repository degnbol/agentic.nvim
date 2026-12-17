// The plan store tools: `plan_query` reads and `plan_edit` writes the plans.
// An `edit` or `write` of a file in a plan store is blocked, so every write
// is validated. `plan_edit` declares its writes of the stores to the
// permission check (`editEffects`).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import Type from "typebox";
import { type DeclaredEffect, registerTarget } from "../lib/target.ts";
import { registerGate } from "../permissions/gate.ts";
import { canonical, gitRoots, toolPath } from "../lib/paths.ts";
import { checkAll, formatIssue } from "./check.ts";
import type { Issue } from "./graph.ts";
import { applyOps, brief, type EditOp, list, type OpIssue, read, REMOVE_COMPLETED_FLAG, type Row, tree } from "./ops.ts";
import { registerRepo, stateDir } from "./repos.ts";
import { Fields, ITEMS, Plan } from "./schema.ts";
import { inPlanStore, storeDirsSync } from "./store.ts";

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

/**
 * The effects of a plan_edit call: writes below the stores visible from the
 * cwd and the state directory (the repo registry, the lock), marked as the
 * plugin's stores; a delete when an op drops a plan. An op on a plan of
 * another repo (`<repo>:<id>`) also writes a store whose place the call
 * does not give: a write with no target.
 *
 * @param input The call's input.
 * @param cwd The directory the call runs in.
 *
 * @returns The effects.
 */
export function editEffects(input: Readonly<Record<string, unknown>>, cwd: string): DeclaredEffect[] {
  const ops: unknown[] = Array.isArray(input.ops) ? input.ops : [];
  const field = (op: unknown, name: string) => (typeof op === "object" && op !== null ? (op as Record<string, unknown>)[name] : undefined);
  const mode = ops.some((op) => field(op, "op") === "drop") ? "delete" : "modify";
  const { repo, global } = storeDirsSync(cwd);
  const effects: DeclaredEffect[] = [{ kind: "write", mode, dirs: [global, ...(repo ? [repo] : []), stateDir()], store: true }];
  const elsewhere = ops.some((op) => {
    const id = field(op, "id");
    return typeof id === "string" && id.includes(":");
  });
  return elsewhere ? [...effects, { kind: "write", mode }] : effects;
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

const EditOpParams = Type.Object({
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
      description:
        "For update and remove. For add, optional: the id of the new item, which other ops of the call and later calls can name; it need not describe the item, e.g. d-1. Default: the list prefix and a number.",
    }),
  ),
  item: Type.Optional(
    Type.Union(Object.values(ITEMS), {
      description:
        "For add and update: the item without id, in the shape of its list (in list order: decisions, changes, alternatives, outcome, non_goals, relations). A decision without what is open and needs issue. To settle it, update it with what, giving issue again to keep it, and remove the chosen alternative; the reasons of the other alternatives say why they were rejected. update replaces the whole item. A path is relative to the repo root, a unique path suffix, <repo>:<path>, absolute or ~/.",
    }),
  ),
});

const EditParams = Type.Object({
  ops: Type.Array(EditOpParams, { minItems: 1, description: "The ops, in any order." }),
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

/**
 * Returns the problem of an op that lacks fields it needs.
 *
 * @param label The tool, or the tool and the op, as the message names them.
 * @param params The parameters of the op.
 *
 * @returns `<label> <op> needs <fields>`, or undefined when no field is missing.
 */
function missingFields(label: string, params: { op: string } & Record<string, unknown>): string | undefined {
  const missing = (NEEDS[params.op] ?? []).filter((field) => params[field] === undefined);
  return missing.length ? `${label} ${params.op} needs ${missing.join(", ")}` : undefined;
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
/** Returns an issue as one line, after the op it belongs to as `ops[i]`. */
const opIssueLine = (issue: OpIssue) => `${issue.op === undefined ? "" : `ops[${issue.op}] `}${formatIssue(issue)}`;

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

  registerTarget(pi, import.meta.url, "plan_edit", editEffects);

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
      const missing = missingFields("plan_query", params);
      if (missing !== undefined) throw new Error(missing);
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
      "Change the plan store: create a plan, set its fields, add, update or remove list items, record a review, complete or drop a plan. One call applies a set of ops in any order: an op can name a plan, decision or item that another op of the call adds, and a review records the plan as the call leaves it. Two ops that change one item or field are refused. complete and drop must be the only op of their call. A call whose ops introduce an error fails with the issues, each after its op as ops[i], and changes nothing.",
    promptSnippet: "Create and change plans in the plan store",
    promptGuidelines: [
      "Put all plan_edit ops of one change to the plans in one call, in any order.",
      "When adding a decision with plan_edit, record its `provenance`.",
    ],
    parameters: withoutMessagePatterns(EditParams),
    executionMode: "sequential",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const missing = params.ops.flatMap((op, i) => missingFields(`plan_edit ops[${i}]`, op) ?? []);
      if (missing.length) throw new Error(missing.join("\n"));
      // missingFields checks the fields that each op needs, which the schema leaves optional.
      const ops = params.ops.map(({ item_id, ...op }) => ({ ...op, itemId: item_id }) as EditOp);
      const ending = ops.some((op) => op.op === "complete" || op.op === "drop");
      const call = applyOps(ctx.cwd, ops, { removeCompleted: pi.getFlag(REMOVE_COMPLETED_FLAG) === true });
      const result = await (ending ? call.catch(repeatable) : call);
      if (!result.ok) throw new Error(`Nothing was written.\n${result.issues.map(opIssueLine).join("\n")}`);
      const done = ops.map(({ op, id }, i) => `ops[${i}] ${op} ${id}: done${result.itemIds[i] === undefined ? "" : `, item ${result.itemIds[i]}`}`);
      return text([...done, ...result.issues.map(opIssueLine)].join("\n"));
    },
  });
}
