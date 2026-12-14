import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { parseDocument } from "yaml";
import { git, makeRepo } from "../test/git-fixture.ts";
import { checkAll } from "./check.ts";
import { buildGraph, effects } from "./graph.ts";
import { registerRepo } from "./repos.ts";
import { loadAll, storeDirs, writePlan } from "./store.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "store-")));
after(() => rmSync(tmp, { recursive: true }));
process.env.HOME = join(tmp, "home");
process.env.XDG_STATE_HOME = join(tmp, "state");
process.env.XDG_DATA_HOME = join(tmp, "data");

const global = join(tmp, "data/agents/plans");
const app = join(tmp, "app");
const lib = join(tmp, "lib");
const gone = join(tmp, "gone");
makeRepo(app, { "src/a.ts": "" });
makeRepo(lib);
makeRepo(gone);
const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
write(join(global, "shared.yaml"), "title: Shared\nsummary: global plan\n");
write(join(global, "twice.yaml"), "title: Twice\nsummary: global copy\n");
write(join(app, ".agents/plans/fix.yaml"), "title: Fix\nsummary: app fix\nrelations:\n  - {id: r1, type: after, plan: shared}\n");
write(join(app, ".agents/plans/twice.yaml"), "title: Twice\nsummary: app copy\n");
write(join(app, ".agents/plans/broken.yaml"), "title: Broken\nsummary: [unclosed\n");
write(join(app, ".agents/plans/bad-schema.yaml"), "title: Bad\nsummary: s\npriority: 7\n");
write(join(app, ".agents/plans/empty.yaml"), "# nothing yet\n");
write(join(lib, ".agents/plans/fix.yaml"), "title: Fix\nsummary: lib fix\nrelations:\n  - {id: r1, type: affected_by, plan: app:fix}\n");
await registerRepo(app);
await registerRepo(lib);
await registerRepo(gone);
rmSync(gone, { recursive: true });

describe("loadAll", async () => {
  const { plans, issues, repos } = await loadAll(join(app, "src"));

  test("keys plans by store, so the same id in two repos does not collide", () => {
    assert.deepEqual([...plans.keys()].sort(), ["app:bad-schema", "app:broken", "app:empty", "app:fix", "app:twice", "lib:fix", "shared", "twice"]);
    assert.equal(plans.get("lib:fix")!.plan.summary, "lib fix");
    assert.equal(plans.get("lib:fix")!.visible, false);
    assert.equal(plans.get("app:fix")!.visible, true);
    assert.deepEqual(repos, new Set(["app", "lib"]));
  });

  test("files that fail to parse or fail the schema stay, invalid", () => {
    assert.equal(plans.get("app:broken")!.issues.length > 0, true);
    assert.equal(plans.get("app:bad-schema")!.issues.length > 0, true);
    assert.equal(plans.get("app:empty")!.issues.length > 0, true);
    assert.deepEqual(plans.get("app:empty")!.plan, {});
    assert.equal(plans.get("app:fix")!.issues.length, 0);
  });

  test("issues: parse, schema, an id in both visible stores, a missing registered root", () => {
    const brief = issues.map((i) => `${i.plan} ${i.pointer} ${i.severity}`).sort();
    assert.deepEqual(brief, ["app:bad-schema /priority error", "app:broken  error", "app:empty  error", "twice  error", "undefined  warning"]);
    assert.match(issues.find((i) => i.plan === undefined)!.message, new RegExp(gone));
  });

  test("an incoming relation from another repo's store gets an effect", () => {
    const graph = buildGraph(new Map([...plans].map(([k, s]) => [k, s.plan])), repos);
    assert.deepEqual(effects(graph, "app:fix", "complete"), [
      { plan: "lib:fix", removeRelation: "r1", openIssue: "app:fix (app fix), which affects this plan, was completed. Does this plan need changes?" },
    ]);
  });
});

describe("a linked worktree", () => {
  const linked = join(tmp, "app-wt");
  const store = (root: string, name = "") => join(root, ".agents/plans", name);
  let loaded: Awaited<ReturnType<typeof loadAll>>;
  before(async () => {
    write(store(app, "tracked.yaml"), "title: T\nsummary: tracked\n");
    git(app, "add", store(app, "tracked.yaml"));
    git(app, "commit", "-q", "-m", "tracked plan");
    git(app, "worktree", "add", "-q", linked);
    rmSync(store(linked, "tracked.yaml"));
    write(store(linked, "branch-only.yaml"), "title: B\nsummary: on the branch\n");
    write(store(linked, "fix.yaml"), "title: Fix\nsummary: branch fix\n");
    write(store(app, "completed/2026-01-01-old.yaml"), "title: Old\nsummary: archived\n");
    write(store(app, "ignored.yaml"), "title: I\nsummary: ignored\n");
    write(join(app, ".git/info/exclude"), ".agents/plans/ignored.yaml\n");
    loaded = await loadAll(linked);
  });

  test("storeDirs: new plans go to the main store, the worktree's store is the branch store", async () => {
    assert.deepEqual(await storeDirs(linked), { repo: store(app), branch: store(linked), global });
    assert.deepEqual(await storeDirs(app), { repo: store(app), global });
  });
  test("loads the branch store and the untracked, not ignored plans of the main store", () => {
    const { plans, registry } = loaded;
    assert.equal(plans.get("app:branch-only")!.file, store(linked, "branch-only.yaml"));
    assert.equal(plans.get("app:twice")!.file, store(app, "twice.yaml"));
    assert.ok(!plans.has("app:ignored"));
    assert.ok(![...plans.keys()].some((key) => key.includes("old")));
    assert.equal(registry.get("app"), linked);
  });
  test("a tracked plan comes from the branch only", () => {
    assert.ok(!loaded.plans.has("app:tracked"));
  });
  test("an id in both stores is an error, and the branch copy is kept", () => {
    const { plans, issues } = loaded;
    assert.equal(plans.get("app:fix")!.plan.summary, "branch fix");
    assert.ok(issues.some((i) => i.plan === "app:fix" && i.severity === "error"));
  });
});

describe("writePlan", () => {
  test("keeps comments of a manual edit", async () => {
    const file = join(tmp, "w/edited.yaml");
    write(file, "# why\ntitle: Old # inline\nsummary: s\nnon_goals:\n  # keep me\n  - id: q1\n    text: open?\n  - id: q2\n    text: gone?\n");
    const doc = parseDocument(readFileSync(file, "utf8"));
    await writePlan(file, { title: "New", summary: "s", non_goals: [{ id: "q1", text: "open?" }] }, doc);
    assert.equal(readFileSync(file, "utf8"), "# why\ntitle: New # inline\nsummary: s\nnon_goals:\n  # keep me\n  - id: q1\n    text: open?\n");
  });
  test("writes a new file", async () => {
    const file = join(tmp, "w/new/plan.yaml");
    await writePlan(file, { title: "T", summary: "s", priority: 2 });
    assert.equal(readFileSync(file, "utf8"), "title: T\nsummary: s\npriority: 2\n");
  });
});

describe("check", () => {
  test("checkAll reports the visible plans only", async () => {
    const plans = (await checkAll(app)).map((i) => i.plan);
    assert.ok(plans.includes("app:broken"));
    assert.ok(!plans.some((p) => p?.startsWith("lib:")));
  });
  test("checkAll keeps an after cycle whose first member is in another repo's store", async () => {
    write(join(lib, ".agents/plans/a-first.yaml"), "title: A\nsummary: s\nrelations:\n  - {id: r1, type: after, plan: app:cyc}\n");
    write(join(app, ".agents/plans/cyc.yaml"), "title: C\nsummary: s\nrelations:\n  - {id: r1, type: after, plan: lib:a-first}\n");
    const cycle = (await checkAll(lib)).find((i) => i.message.includes("cycle"));
    assert.deepEqual([cycle?.plan, cycle?.related], ["app:cyc", ["lib:a-first"]]);
    rmSync(join(lib, ".agents/plans/a-first.yaml"));
    rmSync(join(app, ".agents/plans/cyc.yaml"));
  });
  test("the CLI exits 1 on an error, 0 without", () => {
    const run = (cwd: string) => {
      try {
        execFileSync(join(import.meta.dirname, "check.ts"), [cwd], { env: process.env, encoding: "utf8" });
        return 0;
      } catch (error) {
        return (error as { status: number }).status;
      }
    };
    assert.equal(run(app), 1);
    rmSync(join(global, "twice.yaml"));
    assert.equal(run(lib), 0);
  });
});
