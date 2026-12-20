import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { editableText } from "./lib/edits.ts";
import { type FileRecord, ownedLines, type UnknownRecord } from "./lib/ledger.ts";
import { git, makeRepo } from "./test/git-fixture.ts";
import { ledgerCalls } from "./test/ledger-fixture.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "ledger-ext-")));
after(() => rmSync(tmp, { recursive: true }));
process.env.GIT_CONFIG_GLOBAL = join(tmp, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = t\n\temail = t@t\n");

let n_repos = 0;
/** Creates a repository with one commit of `files`, and returns its root. */
function repo(files: Record<string, string>): string {
  const root = join(tmp, `repo${++n_repos}`);
  makeRepo(root, files);
  return root;
}

let n_sessions = 0;
/** A session's calls in `cwd`, with the records and unknown records it appends. */
function session(cwd: string) {
  const records: FileRecord[] = [];
  const unknown: UnknownRecord[] = [];
  const calls = ledgerCalls(cwd, `s${++n_sessions}`, (type, data) => {
    if (type === "file-access") records.push(data as FileRecord);
    if (type === "file-access-unknown") unknown.push(data as UnknownRecord);
  });
  return { ...calls, records, unknown };
}

/** The records of bash calls as `op path` pairs, with whether each has a snapshot. */
const bashOps = (records: FileRecord[]) => records.filter((r) => r.tool === "bash").map((r) => [r.op, r.path, r.commit !== undefined]);

/** The number of loose objects of a repository. */
const looseObjects = (root: string) => git(root, "count-objects").split(" ")[0];

describe("ledger of bash calls", () => {
  test("a read-only call runs no git and records nothing", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    const trace = join(tmp, "trace");
    process.env.GIT_TRACE = trace;
    try {
      await s.bash("cat a.txt; ls");
    } finally {
      delete process.env.GIT_TRACE;
    }
    assert.equal(existsSync(trace), false);
    assert.deepEqual([s.records, s.unknown], [[], []]);
  });

  test("a redirect outside a repository: a record with hashes and no snapshot", async () => {
    const dir = join(tmp, "plain");
    mkdirSync(dir);
    writeFileSync(join(dir, "f.txt"), "1\n");
    const s = session(dir);
    await s.bash("echo 2 >> f.txt");
    assert.deepEqual(s.records, [
      {
        toolCallId: s.records[0].toolCallId,
        tool: "bash",
        path: join(dir, "f.txt"),
        op: "edit",
        source: "observed",
        // `printf '1\n' | git hash-object --stdin`
        beforeHash: "d00491fd7e5bb6fa28c517a0bb32b8b506539d4d",
        afterHash: git(tmp, "hash-object", join(dir, "f.txt")),
      },
    ]);
  });

  test("rm of a clean tracked file: a delete record with a snapshot", async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "b\n" });
    const s = session(root);
    await s.bash("rm a.txt");
    assert.deepEqual(bashOps(s.records), [["delete", join(root, "a.txt"), true]]);
    assert.equal(git(root, "ls-tree", "--name-only", s.records[0].commit!), "b.txt");
  });

  test("an unknown command in a work tree: records of its changes, and an unknown record that names the root", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    await s.bash("touch new.txt");
    assert.deepEqual(bashOps(s.records), [["create", join(root, "new.txt"), true]]);
    assert.deepEqual(
      s.unknown.map((u) => [u.items.map((i) => i.code), u.checked.git, u.capped]),
      [[["unknown-command"], [{ root }], []]],
    );
  });

  test("a dynamic command name in a work tree: records of the files it changes", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    await s.bash("CMD=rm; [[ -n $X ]] && CMD=touch; $CMD a.txt");
    assert.deepEqual(bashOps(s.records), [["delete", join(root, "a.txt"), true]]);
    assert.deepEqual(
      s.unknown.map((u) => [u.items.map((i) => i.code), u.checked.git]),
      [[["structure", "dynamic"], [{ root }]]],
    );
  });

  test("an edit, then an in-place bash edit in one turn: both own their lines", async () => {
    const root = repo({ "a.txt": "a\nb\nc\n" });
    const s = session(root);
    await (await s.ran("edit", { path: "a.txt", edits: [{ oldText: "a", newText: "A" }] })).finish();
    await (await s.ran("bash", { command: "perl -pi -e 's/c/C/' a.txt" })).finish();
    await s.endTurn();
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "A\nb\nC\n");
    assert.deepEqual(
      s.records.map((r) => [r.tool, r.commit !== undefined]),
      [
        ["edit", true],
        ["bash", true],
      ],
    );
    const text = editableText(readFileSync(join(root, "a.txt"), "utf8"));
    assert.deepEqual([...(await ownedLines(s.records, root, join(root, "a.txt"), text))].sort(), [1, 3]);
  });

  test("sibling calls: one record per file, from the first text before to the last text after; a sibling edit's file is unknown", async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "b\n" });
    const s = session(root);
    const first = await s.prepare("bash", { command: "echo 1 >> a.txt" });
    const second = await s.prepare("bash", { command: "echo 2 >> a.txt" });
    const ranFirst = await first();
    await ranFirst.finish();
    const ranSecond = await second();
    await ranSecond.finish();
    await s.endTurn();
    assert.deepEqual(
      s.records.map((r) => [r.toolCallId, r.siblings, r.afterHash]),
      [[ranFirst.id, [ranSecond.id], git(root, "hash-object", "a.txt")]],
    );
    const edit = await s.prepare("edit", { path: "b.txt", edits: [{ oldText: "b", newText: "B" }] });
    const bash = await s.prepare("bash", { command: "echo x >> b.txt" });
    const calls = [await edit(), await bash()];
    await Promise.all(calls.map((call) => call.finish()));
    await s.endTurn();
    assert.deepEqual(
      s.records.slice(1).map((r) => r.tool),
      ["edit"],
    );
    assert.deepEqual(
      s.unknown.flatMap((u) => u.items),
      [{ code: "concurrent", subject: join(root, "b.txt") }],
    );
  });

  test("records stop at 200 a call; the rest are counted per directory", async () => {
    // Outside git, so that no snapshot is made.
    const dir = join(tmp, "many");
    mkdirSync(dir);
    const s = session(dir);
    await s.bash(Array.from({ length: 201 }, (_, k) => `echo > f${k}`).join("; "));
    assert.equal(s.records.length, 200);
    assert.deepEqual(s.unknown[0].unrecorded, { [dir]: 1 });
  });

  test("a call without a result is dropped at the end of the turn; a call that changes nothing writes no git object", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    await s.start("bash", { command: "echo x > a.txt" });
    await s.endTurn();
    assert.deepEqual([s.records, s.unknown], [[], []]);
    const objects = looseObjects(root);
    await s.bash("touch -c missing; echo a > a.txt");
    assert.equal(looseObjects(root), objects);
    assert.equal(s.records.length, 0);
  });
});
