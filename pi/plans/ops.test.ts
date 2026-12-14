import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { parse } from "yaml";
import { git, makeRepo } from "../test/git-fixture.ts";
import { order } from "./derive.ts";
import { add, brief, complete, create, drop, list, read, remove, resolveChangeKeys, review, set, tree, update } from "./ops.ts";
import { registerRepo } from "./repos.ts";
import type { Plan } from "./schema.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "ops-")));
after(() => rmSync(tmp, { recursive: true }));
process.env.HOME = join(tmp, "home");
process.env.XDG_STATE_HOME = join(tmp, "state");
process.env.XDG_DATA_HOME = join(tmp, "data");
// A `trash` that logs its argument and deletes it, or fails while TRASH_FAILS is set.
const bin = join(tmp, "bin");
const trashLog = join(tmp, "trash.log");
mkdirSync(bin);
writeFileSync(join(bin, "trash"), `#!/bin/sh\n[ -n "$TRASH_FAILS" ] && exit 1\nprintf '%s\\n' "$1" >> '${trashLog}'\n/bin/rm "$1"\n`);
chmodSync(join(bin, "trash"), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
const trashed = () => (existsSync(trashLog) ? readFileSync(trashLog, "utf8").split("\n").filter(Boolean) : []);
const today = new Date().toLocaleDateString("sv-SE");

const app = join(tmp, "app");
const lib = join(tmp, "lib");
const outside = join(tmp, "outside");
makeRepo(app, { "src/a.ts": "", "src/b.ts": "", "test/a.test.ts": "" });
makeRepo(lib, { "util.ts": "" });
mkdirSync(outside);
await registerRepo(lib);

const globalFile = (id: string) => join(tmp, "data/agents/plans", `${id}.yaml`);
const repoFile = (repo: string, id: string) => join(repo, ".agents/plans", `${id}.yaml`);
const load = (file: string): Plan => parse(readFileSync(file, "utf8"));
const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const base = { title: "T", summary: "s" };
/** Creates plan `id` in the store of `app` with decision `d1`. */
async function planWithDecision(id: string): Promise<void> {
  assert.equal((await create(app, id, base)).ok, true);
  assert.equal((await add(app, id, "decisions", { what: "w" })).itemId, "d1");
}

describe("create", () => {
  test("the store is the repo store in a git repo, the global store outside", async () => {
    assert.deepEqual(await create(join(app, "src"), "in-repo", { ...base, kind: "bug", priority: 2 }), { ok: true, issues: [] });
    assert.deepEqual(load(repoFile(app, "in-repo")), { ...base, kind: "bug", priority: 2 });
    assert.equal((await create(outside, "in-global", base)).ok, true);
    assert.deepEqual(load(globalFile("in-global")), base);
    assert.equal((await create(app, "forced-global", base, { store: "global" })).ok, true);
    assert.ok(existsSync(globalFile("forced-global")));
  });
  test("refusals: the repo store outside a repo, a bad id, a taken id, a schema error", async () => {
    const refused = async (result: Promise<{ ok: boolean; issues: { message: string }[] }>, message: RegExp) => {
      const { ok, issues } = await result;
      assert.equal(ok, false);
      assert.match(issues[0].message, message);
    };
    await refused(create(outside, "nowhere", base, { store: "repo" }), /git/);
    await refused(create(app, "Not_Kebab", base), /kebab/);
    await refused(create(app, "in-repo", base), /in-repo/);
    await refused(create(app, "in-repo", base, { store: "global" }), /in-repo/);
    await refused(create(app, "in-global", base), /in-global/);
    await refused(create(app, "two-lines", { title: "T", summary: "a\nb" }), /one line/);
    assert.ok(!existsSync(repoFile(app, "two-lines")));
  });
});

describe("add", () => {
  test("a path is stored relative to the repo in a repo plan, with the repo name in a global plan", async () => {
    await planWithDecision("paths");
    const added = await add(app, "paths", "changes", { kind: "modify", path: "a.ts" }, "d1");
    assert.deepEqual(added, { ok: true, issues: [], itemId: "c1" });
    await add(app, "paths", "outcome", { behaviour: "b", test: join(app, "test/a.test.ts") });
    const plan = load(repoFile(app, "paths"));
    assert.deepEqual(plan.decisions, [{ id: "d1", what: "w", changes: [{ id: "c1", kind: "modify", path: "src/a.ts" }] }]);
    assert.deepEqual(plan.outcome, [{ id: "o1", behaviour: "b", test: "test/a.test.ts" }]);

    await add(app, "in-global", "decisions", { what: "w" });
    await add(app, "in-global", "changes", { kind: "add", path: "src/new.ts" }, "d1");
    await add(app, "in-global", "changes", { kind: "modify", path: "lib:util.ts" }, "d1");
    assert.deepEqual(load(globalFile("in-global")).decisions![0].changes!.map((c) => c.path), ["app:src/new.ts", "lib:util.ts"]);
  });
  test("a rejected write leaves the file unchanged", async () => {
    const before = readFileSync(repoFile(app, "paths"), "utf8");
    const missing = await add(app, "paths", "changes", { kind: "modify", path: "src/nope.ts" }, "d1");
    assert.equal(missing.ok, false);
    assert.deepEqual(missing.issues.map((i) => [i.plan, i.pointer]), [["app:paths", "/decisions/d1/changes/c2/path"]]);
    const relation = await add(app, "paths", "relations", { type: "after", plan: "no-such-plan" });
    assert.deepEqual(relation.issues.map((i) => i.pointer), ["/relations/r1"]);
    const long = await add(app, "paths", "decisions", { issue: "x ".repeat(51) });
    assert.deepEqual(long.issues.map((i) => i.pointer), ["/decisions/d2/issue"]);
    const open = await add(app, "paths", "changes", { what: "x" }, "d2");
    assert.equal(open.ok, false);
    assert.equal(readFileSync(repoFile(app, "paths"), "utf8"), before);
  });
  test("a modify change of a symbol that the file does not define fails with the closest names", async () => {
    writeFileSync(join(app, "src/s.ts"), "export function parse() {}\nexport function parseAll() {}\n");
    await planWithDecision("symbols");
    const missing = await add(app, "symbols", "changes", { kind: "modify", path: "src/s.ts", symbol: "pars" }, "d1");
    assert.equal(missing.ok, false);
    assert.deepEqual(missing.issues.map((i) => [i.pointer, i.candidates]), [["/decisions/d1/changes/c1/symbol", ["parse", "parseAll"]]]);
    assert.equal((await add(app, "symbols", "changes", { kind: "modify", path: "src/s.ts", symbol: "parse" }, "d1")).ok, true);
  });
  test("changes and alternatives need a decision as parent, other lists take none", async () => {
    assert.equal((await add(app, "paths", "changes", { what: "x" })).ok, false);
    assert.equal((await add(app, "paths", "alternatives", { option: "x" }, "d9")).ok, false);
    assert.equal((await add(app, "paths", "decisions", { issue: "x" }, "d1")).ok, false);
    assert.equal((await add(app, "no-such-plan", "decisions", { issue: "x" })).ok, false);
  });
  test("an item id is the list prefix plus one more than the highest number in use", async () => {
    write(repoFile(app, "ids"), "title: T\nsummary: s\ndecisions:\n  - id: d1\n    what: w\n    changes:\n      - {id: c10, what: x}\n      - {id: cache, what: x}\n");
    assert.equal((await add(app, "ids", "changes", { what: "y" }, "d1")).itemId, "c11");
    assert.equal((await remove(app, "ids", "c11")).ok, true);
    assert.equal((await add(app, "ids", "changes", { what: "y" }, "d1")).itemId, "c11");
    assert.equal((await remove(app, "ids", "c10")).ok, true);
    assert.equal((await add(app, "ids", "changes", { what: "y" }, "d1")).itemId, "c12");
    const ids = await Promise.all(
      (["alternatives", "outcome", "non_goals", "relations", "decisions"] as const).map(async (name) => {
        const item = { alternatives: { option: "o" }, outcome: { behaviour: "b" }, non_goals: { text: "t" }, relations: { type: "after", plan: "paths" }, decisions: { what: "w" } }[name];
        return (await add(app, "ids", name, item, name === "alternatives" ? "d1" : undefined)).itemId;
      }),
    );
    assert.deepEqual(ids, ["a1", "o1", "n1", "r1", "d2"]);
    assert.equal((await add(app, "ids", "decisions", { what: "w" }, undefined, `d${"9".repeat(20)}`)).ok, true);
    assert.equal((await add(app, "ids", "decisions", { what: "w" })).itemId, "d3");
  });
  test("item_id is the id of the new item, and later items can refer to it", async () => {
    await create(app, "named", base);
    assert.equal((await add(app, "named", "decisions", { what: "w" }, undefined, "tuning-terms")).itemId, "tuning-terms");
    assert.equal((await add(app, "named", "changes", { kind: "modify", path: "src/a.ts" }, "tuning-terms", "edit-a")).itemId, "edit-a");
    assert.equal((await add(app, "named", "changes", { kind: "modify", path: "src/b.ts", needs: ["edit-a"] }, "tuning-terms")).ok, true);
    const before = readFileSync(repoFile(app, "named"), "utf8");
    for (const taken of ["edit-a", "tuning-terms", ""]) assert.equal((await add(app, "named", "non_goals", { text: "t" }, undefined, taken)).ok, false, taken);
    assert.equal(readFileSync(repoFile(app, "named"), "utf8"), before);
  });
  test("concurrent writes serialise", async () => {
    await create(app, "many", base);
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => add(app, "many", "non_goals", { text: `non-goal ${i}` })));
    assert.deepEqual(results.map((r) => r.itemId).sort(), ["n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"]);
    assert.equal(load(repoFile(app, "many")).non_goals!.length, 8);
  });
});

describe("set, update, remove, review", () => {
  test("set changes scalar fields, and null removes one", async () => {
    await create(app, "scalars", { ...base, kind: "bug", evidence: "observed", motivation: "m" });
    assert.equal((await set(app, "scalars", { title: "New", motivation: null, priority: 1 })).ok, true);
    assert.deepEqual(load(repoFile(app, "scalars")), { title: "New", summary: "s", kind: "bug", evidence: "observed", priority: 1 });
    const result = await set(app, "scalars", { kind: "feature" });
    assert.deepEqual(result.issues.map((i) => i.pointer), ["/evidence"]);
    assert.equal((await set(app, "scalars", { summary: null })).ok, false);
  });
  test("update replaces an item; a decision keeps its changes and alternatives", async () => {
    await planWithDecision("updates");
    await add(app, "updates", "changes", { what: "first" }, "d1");
    await add(app, "updates", "alternatives", { option: "other" }, "d1");
    assert.equal((await update(app, "updates", "d1", { what: "new", provenance: "user" })).ok, true);
    assert.deepEqual(load(repoFile(app, "updates")).decisions, [
      { id: "d1", what: "new", provenance: "user", changes: [{ id: "c1", what: "first" }], alternatives: [{ id: "a1", option: "other" }] },
    ]);
    assert.equal((await update(app, "updates", "c1", { kind: "modify", path: "b.ts" })).ok, true);
    assert.deepEqual(load(repoFile(app, "updates")).decisions![0].changes, [{ id: "c1", kind: "modify", path: "src/b.ts" }]);
    assert.equal((await update(app, "updates", "c9", { what: "x" })).ok, false);
  });
  test("update of a change without needs clears its order", async () => {
    await planWithDecision("needs");
    await add(app, "needs", "changes", { what: "first" }, "d1");
    await add(app, "needs", "changes", { what: "second", needs: ["c1"] }, "d1");
    assert.deepEqual(order(load(repoFile(app, "needs"))), [["c1", "c2"]]);
    await update(app, "needs", "c2", { what: "second" });
    assert.deepEqual(order(load(repoFile(app, "needs"))), []);
  });
  test("settling a decision unblocks the changes that need it", async () => {
    await planWithDecision("settling");
    await add(app, "settling", "decisions", { issue: "which?" });
    await add(app, "settling", "changes", { what: "a", needs: ["d2"] }, "d1");
    assert.deepEqual(parse(await brief(app, "settling")).changes, { blocked: { c1: ["d2"] } });
    assert.equal((await update(app, "settling", "d2", { what: "this", issue: "which?" })).ok, true);
    assert.deepEqual(parse(await brief(app, "settling")).changes, { ready: ["c1"] });
    assert.deepEqual(load(repoFile(app, "settling")).decisions![0].changes, [{ id: "c1", what: "a", needs: ["d2"] }]);
  });
  test("remove of a decision clears it from needs lists", async () => {
    await planWithDecision("answered");
    await add(app, "answered", "decisions", { issue: "which?" });
    await add(app, "answered", "decisions", { issue: "why?" });
    await add(app, "answered", "changes", { what: "a", needs: ["d2", "d3"] }, "d1");
    await add(app, "answered", "changes", { what: "b", needs: ["d2"] }, "d1");
    assert.equal((await remove(app, "answered", "d2")).ok, true);
    const plan = load(repoFile(app, "answered"));
    assert.deepEqual(plan.decisions, [
      { id: "d1", what: "w", changes: [{ id: "c1", what: "a", needs: ["d3"] }, { id: "c2", what: "b" }] },
      { id: "d3", issue: "why?" },
    ]);
  });
  test("remove of a needed change fails and lists the transitive dependents", async () => {
    await planWithDecision("chain");
    await add(app, "chain", "decisions", { what: "second" });
    await add(app, "chain", "changes", { what: "a" }, "d1");
    await add(app, "chain", "changes", { what: "b", needs: ["c1"] }, "d2");
    await add(app, "chain", "changes", { what: "c", needs: ["c2"] }, "d2");
    await add(app, "chain", "changes", { what: "d" }, "d2");
    const before = readFileSync(repoFile(app, "chain"), "utf8");
    const result = await remove(app, "chain", "c1");
    assert.equal(result.ok, false);
    assert.match(result.issues[0].message, /c2, c3/);
    assert.doesNotMatch(result.issues[0].message, /c4/);
    assert.equal((await remove(app, "chain", "d1")).ok, false);
    assert.equal(readFileSync(repoFile(app, "chain"), "utf8"), before);
    assert.equal((await remove(app, "chain", "d2")).ok, true);
    assert.deepEqual(load(repoFile(app, "chain")).decisions, [{ id: "d1", what: "w", changes: [{ id: "c1", what: "a" }] }]);
    assert.equal((await remove(app, "chain", "d1")).ok, true);
    assert.deepEqual(load(repoFile(app, "chain")), base);
  });
  test("a write succeeds while another item of the plan has an error", async () => {
    write(repoFile(app, "flawed"), "title: T\nsummary: s\nkind: feature\nevidence: observed\nnon_goals:\n  - {id: n1, text: none}\n");
    assert.deepEqual(await remove(app, "flawed", "n1"), { ok: true, issues: [] });
    assert.deepEqual(load(repoFile(app, "flawed")), { ...base, kind: "feature", evidence: "observed" });
  });
  test("a plan file that does not parse is not written", async () => {
    const text = "title: Broken\nsummary: [unclosed\n";
    write(repoFile(app, "unparsed"), text);
    assert.equal((await set(app, "unparsed", { title: "X" })).ok, false);
    assert.equal(readFileSync(repoFile(app, "unparsed"), "utf8"), text);
    assert.equal((await drop(app, "unparsed")).ok, true);
  });
  test("review records the hash of the plan, which a later write makes stale", async () => {
    await create(app, "checked", base);
    assert.equal((await review(app, "checked")).ok, true);
    const { review: record } = load(repoFile(app, "checked"));
    assert.match(record!.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual((await list(app, { reviewed: true, store: "repo" })).map((r) => r.id), ["checked"]);
    await set(app, "checked", { title: "Other" });
    assert.deepEqual(await list(app, { reviewed: true, store: "repo" }), []);
  });
});

describe("complete and drop", () => {
  test("effects reach the plans of both stores, and the plan file moves to completed/", async () => {
    await create(app, "prereq", { title: "P", summary: "the base" }, { store: "global" });
    await create(app, "follower", base);
    await create(app, "watcher", base, { store: "global" });
    await add(app, "follower", "relations", { type: "after", plan: "prereq" });
    await add(app, "watcher", "relations", { type: "affected_by", plan: "prereq" });
    const text = readFileSync(globalFile("prereq"), "utf8");
    assert.deepEqual(await complete(app, "prereq"), { ok: true, issues: [] });
    assert.ok(!existsSync(globalFile("prereq")));
    assert.equal(readFileSync(globalFile(`completed/${today}-prereq`), "utf8"), text);
    assert.ok(!(await list(app)).some((row) => row.id === "prereq"));
    assert.deepEqual(load(repoFile(app, "follower")), base);
    assert.deepEqual(load(globalFile("watcher")), {
      ...base,
      decisions: [{ id: "d1", issue: "prereq (the base), which affects this plan, was completed. Does this plan need changes?" }],
    });
    await create(app, "prereq", { title: "P", summary: "again" }, { store: "global" });
    assert.equal((await complete(app, "prereq")).ok, true);
    assert.equal(load(globalFile(`completed/${today}-prereq-2`)).summary, "again");
    assert.ok(!trashed().includes(globalFile("prereq")));
  });
  test("complete with remove deletes the plan; a failed removal can be repeated", async () => {
    await create(app, "rival", base);
    await create(app, "winner", { title: "W", summary: "wins" });
    await add(app, "winner", "relations", { type: "conflicts", plan: "rival" });
    process.env.TRASH_FAILS = "1";
    await assert.rejects(complete(app, "winner", { remove: true }));
    delete process.env.TRASH_FAILS;
    assert.ok(existsSync(repoFile(app, "winner")));
    assert.equal((await complete(app, "winner", { remove: true })).ok, true);
    assert.ok(!existsSync(repoFile(app, "winner")));
    assert.ok(trashed().includes(repoFile(app, "winner")));
    assert.deepEqual(load(repoFile(app, "rival")).decisions, [{ id: "d1", issue: "Conflicting plan app:winner (wins) was completed. Does this plan need changes?" }]);
  });
  test("drop asks the plans that come after", async () => {
    await create(app, "dropped", { title: "D", summary: "not needed" });
    await add(app, "follower", "relations", { type: "after", plan: "dropped" });
    assert.equal((await drop(app, "dropped")).ok, true);
    assert.ok(!existsSync(repoFile(app, "dropped")));
    assert.ok(trashed().includes(repoFile(app, "dropped")));
    assert.ok(!readdirSync(join(app, ".agents/plans")).includes("completed"));
    assert.deepEqual(load(repoFile(app, "follower")), {
      ...base,
      decisions: [{ id: "d1", issue: "Prerequisite app:dropped (not needed) was dropped. Does this plan still apply?" }],
    });
  });
  test("complete updates a plan in another registered repo that relates to it", async () => {
    await create(app, "target", { title: "T", summary: "in app" });
    await create(lib, "user", base);
    assert.equal((await add(lib, "user", "relations", { type: "after", plan: "app:target" })).ok, true);
    assert.equal((await complete(app, "target")).ok, true);
    assert.deepEqual(load(repoFile(lib, "user")), base);
  });
});

describe("queries", async () => {
  const repo = join(tmp, "listed");
  makeRepo(repo, { "src/x.ts": "", "src/y.ts": "", "doc/z.md": "" });
  const plans: Record<string, string> = {
    base: "kind: feature\npriority: 2\ndecisions:\n  - id: d1\n    what: w\n    alternatives:\n      - {id: a1, option: other way}\n    changes:\n      - {id: c1, kind: modify, path: src/x.ts}\n",
    "bug-a": "kind: bug\npriority: 1\nrelations:\n  - {id: r1, type: after, plan: base}\n",
    "bug-b": "kind: bug\npriority: 3\ndecisions:\n  - id: d1\n    what: w\n    changes:\n      - {id: c1, kind: modify, path: src/y.ts}\n      - {id: c2, what: later, needs: [c1, d2]}\n  - id: d2\n    issue: how?\n    alternatives:\n      - {id: a1, option: quick}\nrelations:\n  - {id: r1, type: after, plan: bug-a}\n",
    "bug-c": "kind: bug\npriority: 2\n",
    "bug-d": "kind: bug\npriority: 1\ndecisions:\n  - id: d1\n    what: w\n    changes:\n      - {id: c1, kind: remove, path: doc/gone.md}\n",
  };
  for (const [id, text] of Object.entries(plans)) write(repoFile(repo, id), `title: ${id}\nsummary: about ${id}\n${text}`);
  write(repoFile(repo, "outdated"), "title: outdated\nsummary: old shape\nquestions:\n  - {id: q1, text: how?}\ndecisions:\n  - id: d1\n    what: w\n    rejected:\n      - {id: x1, option: o}\n");
  await review(repo, "base");
  const ids = async (filter: Parameters<typeof list>[1], sort?: Parameters<typeof list>[2]) => (await list(repo, { store: "repo", ...filter }, sort)).map((r) => r.id);

  test("list filters", async () => {
    assert.deepEqual(await ids({}), ["base", "bug-a", "bug-b", "bug-c", "bug-d"]);
    assert.deepEqual(await ids({ kind: "feature" }), ["base"]);
    assert.deepEqual(await ids({ priority: 3 }), ["bug-b"]);
    assert.deepEqual(await ids({ stage: "problem" }), ["bug-a", "bug-c"]);
    assert.deepEqual(await ids({ stage: "draft" }), ["bug-b"]);
    assert.deepEqual(await ids({ stage: "spec" }), ["base", "bug-d"]);
    assert.deepEqual(await ids({ ready: false }), ["bug-a", "bug-b", "bug-c"]);
    assert.deepEqual(await ids({ reviewed: true }), ["base"]);
    assert.deepEqual(await ids({ touches: "src" }), ["base", "bug-b"]);
    assert.deepEqual(await ids({ touches: "x.ts" }), ["base"]);
    assert.ok((await list(repo, { store: "global" })).some((r) => r.id === "in-global"));
    assert.ok(!(await list(repo)).some((r) => r.id === "paths"));
    await assert.rejects(list(repo, { touches: "no/such/path" }), /no\/such\/path/);
  });
  test("list sorts: priority, most dependents first, smallest first", async () => {
    assert.deepEqual(await ids({ kind: "bug" }, "priority"), ["bug-a", "bug-d", "bug-c", "bug-b"]);
    assert.deepEqual(await ids({}, "dependents"), ["base", "bug-a", "bug-b", "bug-c", "bug-d"]);
    assert.deepEqual(await ids({}, "size"), ["bug-a", "bug-c", "base", "bug-d", "bug-b"]);
  });
  test("a row has the computed values", async () => {
    const [row] = await list(repo, { kind: "feature", store: "repo" });
    assert.deepEqual(row, {
      id: "base",
      title: "base",
      summary: "about base",
      kind: "feature",
      priority: 2,
      stage: "spec",
      reviewed: true,
      size: { decisions: 1, changes: 1, paths: 1 },
      influence: { dependents: 2, affected: 0 },
      progress: { done: 0, ready: 1 },
    });
  });
  test("read leaves out review and the alternatives of settled decisions unless asked for", async () => {
    const plan = parse(await read(repo, "base"));
    assert.deepEqual(Object.keys(plan), ["title", "summary", "kind", "priority", "decisions"]);
    assert.deepEqual(plan.decisions, [{ id: "d1", what: "w", changes: [{ id: "c1", kind: "modify", path: "src/x.ts" }] }]);
    assert.deepEqual(parse(await read(repo, "base", ["summary", "priority"])), { summary: "about base", priority: 2 });
    assert.deepEqual(parse(await read(repo, "base", ["decisions", "alternatives"])).decisions[0].alternatives, [{ id: "a1", option: "other way" }]);
    assert.deepEqual(parse(await read(repo, "base", ["alternatives"])), { decisions: [{ id: "d1", what: "w", alternatives: [{ id: "a1", option: "other way" }] }] });
    assert.deepEqual(parse(await read(repo, "bug-b", ["decisions"])).decisions[1], { id: "d2", issue: "how?", alternatives: [{ id: "a1", option: "quick" }] });
    assert.ok("review" in parse(await read(repo, "base", ["review"])));
    await assert.rejects(read(repo, "base", ["status"]), /status/);
    await assert.rejects(read(repo, "outdated", ["status"]), /Sections: .*questions/);
    await assert.rejects(read(repo, "no-such-plan"), /no-such-plan/);
  });
  test("read gives a plan that fails the schema as stored, with its issues", async () => {
    const outdated = {
      title: "outdated",
      summary: "old shape",
      questions: [{ id: "q1", text: "how?" }],
      decisions: [{ id: "d1", what: "w", rejected: [{ id: "x1", option: "o" }] }],
      issues: ["/questions: Unknown field", "/decisions/d1/rejected: Unknown field"],
    };
    assert.deepEqual(parse(await read(repo, "outdated")), outdated);
    assert.deepEqual(parse(await read(repo, "outdated", ["questions", "alternatives"])), { questions: outdated.questions, issues: outdated.issues });
    await assert.rejects(brief(repo, "outdated"), /fails the schema/);
  });
  test("brief has the relations, open decisions, stale paths, change states and change order", async () => {
    const text = parse(await brief(repo, "bug-b"));
    assert.deepEqual(text.relations, [{ type: "after", plan: "bug-a", summary: "about bug-a" }]);
    assert.deepEqual(text.open_decisions, { d2: "how?" });
    assert.deepEqual(text.changes, { blocked: { c1: ["listed:bug-a"], c2: ["d2", "listed:bug-a"] } });
    assert.deepEqual(text.order, [["c1", "c2"]]);
    assert.equal(text.stage, "draft");
    assert.ok(!("stale" in text));
    const stale = parse(await brief(repo, "bug-d"));
    assert.match(stale.stale[0], /^\/decisions\/d1\/changes\/c1\/path: doc\/gone\.md/);
    assert.deepEqual(Object.keys(stale).filter((k) => ["relations", "open_decisions", "order"].includes(k)), []);
    assert.deepEqual(stale.changes, { ready: ["c1"] });
  });
  test("tree shows the tracks, or the relations of one plan both ways", async () => {
    const track = "listed:base: about base\n  after listed:bug-a: about bug-a\n    after listed:bug-b: about bug-b";
    assert.ok((await tree(repo)).split("\n\n").includes(track));
    assert.equal(await tree(repo, "bug-a"), "listed:bug-a: about bug-a\n  → after listed:base: about base\n  ← after listed:bug-b: about bug-b");
  });
});

describe("done changes and needs on other plans", async () => {
  const repo = join(tmp, "done");
  makeRepo(repo, { "src/x.ts": "" });
  /** Commits nothing with one `Plan-Change` trailer per value. */
  const commit = (...values: string[]) => git(repo, "commit", "-q", "--allow-empty", "-m", "work", ...values.flatMap((value) => ["--trailer", `Plan-Change: ${value}`]));
  const changesOf = async (id: string) => parse(await brief(repo, id)).changes;
  assert.equal((await create(repo, "lower", base)).ok, true);
  assert.equal((await add(repo, "lower", "decisions", { what: "w" })).ok, true);
  assert.equal((await add(repo, "lower", "changes", { kind: "modify", path: "src/x.ts" }, "d1")).ok, true);
  assert.equal((await add(repo, "lower", "changes", { what: "second" }, "d1")).ok, true);
  assert.equal((await create(repo, "upper", base)).ok, true);
  assert.equal((await add(repo, "upper", "decisions", { what: "w" })).ok, true);
  assert.equal((await add(repo, "upper", "changes", { what: "own" }, "d1")).ok, true);
  assert.equal((await add(repo, "upper", "changes", { what: "uses", needs: ["lower/c1", "upper/c1"] }, "d1")).ok, true);

  test("a need on the plan itself is stored as the bare id; a need on a missing change is refused", async () => {
    assert.deepEqual(load(repoFile(repo, "upper")).decisions![0].changes![1].needs, ["lower/c1", "c1"]);
    const refused = await add(repo, "upper", "changes", { what: "x", needs: ["lower/c9"] }, "d1");
    assert.deepEqual([refused.ok, refused.issues.map((i) => i.message)], [false, ["Plan done:lower has no change c9"]]);
  });
  test("a trailer marks a change done with no edit of the plan, and unblocks the changes that need it", async () => {
    assert.deepEqual(await changesOf("upper"), { ready: ["c1"], blocked: { c2: ["done:lower/c1"] } });
    const before = readFileSync(repoFile(repo, "lower"), "utf8");
    commit("done:lower/c1");
    assert.equal(readFileSync(repoFile(repo, "lower"), "utf8"), before);
    assert.deepEqual(await changesOf("lower"), { ready: ["c2"], done: ["c1"] });
    assert.deepEqual(await changesOf("upper"), { ready: ["c1", "c2"] });
    assert.deepEqual((await list(repo, { store: "repo" })).map((row) => [row.id, row.progress]), [
      ["lower", { done: 1, ready: 1 }],
      ["upper", { done: 0, ready: 2 }],
    ]);
  });
  test("tree and dependents count needs", async () => {
    assert.equal(await tree(repo, "lower"), "done:lower: s\n  ← needs done:upper: s");
    assert.deepEqual((await list(repo, { store: "repo" }, "dependents")).map((row) => [row.id, row.influence.dependents]), [["lower", 1], ["upper", 0]]);
  });
  test("remove of a change that another plan needs is refused", async () => {
    const refused = await remove(repo, "lower", "c1");
    assert.equal(refused.ok, false);
    assert.match(refused.issues[0].message, /done:upper\/c2 of other plans need it/);
  });
  test("an id that a commit records is not reused: create, the default item id, an explicit item id", async () => {
    commit("done:lower/c3", "done:gone/c1");
    assert.match((await create(repo, "gone", base)).issues[0].message, /commits record changes of done:gone/);
    assert.equal((await add(repo, "lower", "changes", { what: "third" }, "d1")).itemId, "c4");
    commit("done:upper/c9");
    assert.match((await add(repo, "upper", "changes", { what: "x" }, "d1", "c9")).issues[0].message, /Item id c9 is taken/);
    assert.equal((await add(repo, "upper", "changes", { what: "x" }, "d1", "c8")).ok, true);
  });
  test("resolveChangeKeys gives change keys, or one error for each bad input", async () => {
    assert.deepEqual(await resolveChangeKeys(repo, ["lower/c2", "done:upper/c1"]), ["done:lower/c2", "done:upper/c1"]);
    await assert.rejects(resolveChangeKeys(repo, ["lower", "nope/c1", "lower/c99"]), /lower is not <plan>\/<change id>\nNo plan "nope"\nPlan done:lower has no change c99/);
  });
  test("complete of the needed plan removes the needs on it", async () => {
    assert.equal((await complete(repo, "lower")).ok, true);
    assert.deepEqual(load(repoFile(repo, "upper")).decisions![0].changes![1].needs, ["c1"]);
  });
  test("drop of the needed plan puts an open decision in place of the needs on it", async () => {
    assert.equal((await create(repo, "dropped", base)).ok, true);
    assert.equal((await add(repo, "dropped", "decisions", { what: "w" })).ok, true);
    assert.equal((await add(repo, "dropped", "changes", { what: "x" }, "d1")).ok, true);
    assert.equal((await add(repo, "upper", "changes", { what: "waits", needs: ["dropped/c1", "c1"] }, "d1", "c20")).ok, true);
    assert.equal((await drop(repo, "dropped")).ok, true);
    const upper = load(repoFile(repo, "upper"));
    assert.match(upper.decisions![1].issue!, /done:dropped \(s\), whose changes/);
    assert.deepEqual(upper.decisions![0].changes!.find((c) => c.id === "c20")!.needs, ["d2", "c1"]);
    assert.deepEqual((await changesOf("upper")).blocked, { c20: ["d2"] });
  });
});

describe("a linked worktree", () => {
  const main = join(tmp, "wt-main");
  const linked = join(tmp, "wt-linked");
  makeRepo(main);
  git(main, "worktree", "add", "-q", linked);
  test("create writes to the main store; an edit writes the file the plan came from", async () => {
    assert.equal((await create(linked, "new-plan", base)).ok, true);
    assert.deepEqual(load(repoFile(main, "new-plan")), base);
    write(repoFile(linked, "branch-only"), "title: B\nsummary: s\n");
    assert.equal((await set(linked, "new-plan", { priority: 1 })).ok, true);
    assert.equal((await set(linked, "branch-only", { priority: 2 })).ok, true);
    assert.equal(load(repoFile(main, "new-plan")).priority, 1);
    assert.equal(load(repoFile(linked, "branch-only")).priority, 2);
    assert.ok(!existsSync(repoFile(linked, "new-plan")));
    assert.ok(!existsSync(repoFile(main, "branch-only")));
  });
  test("create refuses an id that a tracked plan of the main worktree has", async () => {
    write(repoFile(main, "tracked"), "title: T\nsummary: tracked\n");
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "tracked");
    const { ok, issues } = await create(linked, "tracked", base);
    assert.equal(ok, false);
    assert.match(issues[0].message, /taken/);
    assert.equal(load(repoFile(main, "tracked")).summary, "tracked");
  });
});
