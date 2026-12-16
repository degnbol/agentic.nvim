import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { git, makeRepo } from "../test/git-fixture.ts";
import { ledgerCalls } from "../test/ledger-fixture.ts";
import { editableText } from "./edits.ts";
import { formatPatch, structuredPatch } from "diff";
import { type FileRecord, ownedLines, removedLines, soleWriter, turnSnapshots } from "./ledger.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "ledger-")));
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
/** A session's calls in `cwd`, and the lines its records own. */
function session(cwd: string) {
  const records: FileRecord[] = [];
  const calls = ledgerCalls(cwd, `s${++n_sessions}`, (type, data) => type === "file-access" && records.push(data as FileRecord));
  return {
    ...calls,
    records,
    /** The owned lines of a file under `root`, read now. */
    owned: async (root: string, path: string) => [...(await ownedLines(records, root, join(root, path), editableText(readFileSync(join(root, path), "utf8"))))].sort(),
    /** The lines of HEAD's version of a file under `root` that the session removed. */
    removed: async (root: string, path: string) => [...(await removedLines(records, root, join(root, path)))].sort(),
    /** Whether only the calls of `ledgers` changed a file under `root` since HEAD, read from this session's chain. */
    sole: (root: string, path: string, ledgers: FileRecord[][] = [records]) =>
      soleWriter(records, ledgers, root, join(root, path), editableText(readFileSync(join(root, path), "utf8"))),
  };
}

/** Rewrites a file under `root` as another writer. */
function rewrite(root: string, path: string, change: (text: string) => string): void {
  writeFileSync(join(root, path), change(readFileSync(join(root, path), "utf8")));
}

describe("ledger", () => {
  test("an edit of a CRLF or BOM file owns its line and its removal", async () => {
    const root = repo({ "crlf.txt": "a\r\nb\r\nc\r\n", "bom.txt": "\uFEFFa\nb\nc\n" });
    const s = session(root);
    await s.edit("crlf.txt", "b", "B");
    await s.edit("bom.txt", "b", "B");
    assert.equal(readFileSync(join(root, "crlf.txt"), "utf8"), "a\r\nB\r\nc\r\n");
    for (const file of ["crlf.txt", "bom.txt"]) {
      assert.deepEqual(await s.owned(root, file), [2], file);
      assert.deepEqual(await s.removed(root, file), [2], file);
    }
  });

  test("owned lines move with another writer's insert above; its deletion and changes are not the session's", async () => {
    const root = repo({ "a.txt": "1\n2\n3\n4\n" });
    const s = session(root);
    rewrite(root, "a.txt", (text) => text.replace("1\n", ""));
    await s.edit("a.txt", "3", "three");
    await s.edit("a.txt", "4", "four");
    rewrite(root, "a.txt", (text) => `0\n${text.replace("four", "FOUR")}`);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "0\n2\nthree\nFOUR\n");
    assert.deepEqual(await s.owned(root, "a.txt"), [3]);
    assert.deepEqual(await s.removed(root, "a.txt"), [3, 4]);
  });

  test("another writer's copy of an owned line is not owned", async () => {
    const root = repo({ "a.txt": "a\nb\nc\n" });
    const s = session(root);
    await s.edit("a.txt", "b", "mine");
    rewrite(root, "a.txt", (text) => `${text}mine\n`);
    assert.deepEqual(await s.owned(root, "a.txt"), [2]);
  });

  test("a write owns the lines that differ from the file before it, and no removals", async () => {
    const root = repo({ "a.txt": "a\nb\nc\n" });
    const s = session(root);
    await s.write("a.txt", "a\nB\n");
    await s.write("new.txt", "n\n");
    assert.deepEqual(await s.owned(root, "a.txt"), [2]);
    assert.deepEqual(await s.removed(root, "a.txt"), []);
    assert.deepEqual(await s.owned(root, "new.txt"), [1]);
    assert.deepEqual(
      s.records.map((r) => r.op),
      ["edit", "create"],
    );
  });

  test("removals stay owned after HEAD moves, and an edit after it links the new HEAD", async () => {
    const root = repo({ "a.txt": "a\nb\nc\nd\n", "o.txt": "o\n" });
    const s = session(root);
    await s.edit("a.txt", "a\nb\n", "a\n");
    writeFileSync(join(root, "o.txt"), "O\n");
    git(root, "commit", "-qm", "other", "o.txt");
    assert.deepEqual(await s.removed(root, "a.txt"), [2]);
    await s.edit("a.txt", "c", "C");
    assert.deepEqual(await s.removed(root, "a.txt"), [2, 3]);
    assert.deepEqual(await s.owned(root, "a.txt"), [2]);
    git(root, "commit", "-qam", "both");
    rewrite(root, "a.txt", (text) => text.replace("d", "D"));
    assert.deepEqual(await s.removed(root, "a.txt"), []);
    assert.deepEqual(await s.owned(root, "a.txt"), [2]);
  });

  test("the chains of two worktrees of one repository stay apart", async () => {
    const root = repo({ "a.txt": "a\nb\n" });
    const worktree = join(tmp, "worktree");
    git(root, "worktree", "add", "-q", "-b", "side", worktree);
    const s = session(root);
    await s.edit(join(root, "a.txt"), "a", "A");
    await s.edit(join(worktree, "a.txt"), "b", "B");
    await s.edit(join(root, "a.txt"), "b", "b2");
    assert.deepEqual(await s.owned(root, "a.txt"), [1, 2]);
    assert.deepEqual(await s.owned(worktree, "a.txt"), [2]);
    assert.equal(git(root, "for-each-ref", "--format=%(refname)", "refs/agentic/").split("\n").length, 2);
  });

  test("calls of one turn own their lines and removals, also when a result comes after a later call changed the file", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line${i + 1}`);
    const root = repo({ "a.txt": `${lines.join("\n")}\n`, "b.txt": "x\ny\n" });
    const s = session(root);
    const ran = [
      await s.ran("edit", { path: "a.txt", edits: [{ oldText: "line1\n", newText: "first\n" }] }),
      await s.ran("edit", { path: "a.txt", edits: [{ oldText: "line20", newText: "last" }] }),
      await s.ran("edit", { path: "b.txt", edits: [{ oldText: "x", newText: "X" }] }),
      await s.ran("edit", { path: "b.txt", edits: [{ oldText: "y", newText: "Y" }] }),
    ];
    await Promise.all(ran.map((call) => call.finish()));
    await s.endTurn();
    assert.deepEqual(
      s.records.map((r) => [r.toolCallId, r.commit !== undefined]),
      ran.map((call) => [call.id, true]),
    );
    for (const file of ["a.txt", "b.txt"]) {
      const lines = file === "a.txt" ? [1, 20] : [1, 2];
      assert.deepEqual(await s.owned(root, file), lines, file);
      assert.deepEqual(await s.removed(root, file), lines, file);
    }
  });

  test("in a turn, an edit before a write or before an edit whose patch does not undo has no snapshot", () => {
    const edit = (from: string, to: string) => ({ tool: "edit" as const, patch: formatPatch(structuredPatch("f", "f", from, to)) });
    assert.deepEqual(turnSnapshots("a\nB\n", [edit("a\nb\n", "A\nb\n"), { tool: "write", content: "a\nb\n" }, edit("a\nb\n", "a\nB\n")]), [
      undefined,
      { after: "a\nb\n" },
      { after: "a\nB\n", before: "a\nb\n" },
    ]);
    assert.deepEqual(turnSnapshots("x\n", [edit("a\n", "b\n"), edit("b\n", "c\n")]), [undefined, undefined]);
    assert.deepEqual(turnSnapshots("c\n", [edit("a\n", "b\n"), { tool: "bash", before: "b\n", after: "c\n" }]), [
      { after: "b\n", before: "a\n" },
      { after: "c\n", before: "b\n" },
    ]);
    assert.deepEqual(turnSnapshots(undefined, [edit("a\n", "b\n"), { tool: "bash", before: null, after: "c\n" }]), [undefined, { after: "c\n", before: null }]);
  });

  test("a bash change of an edited file owns its lines and removals, and keeps the session the sole writer", async () => {
    const root = repo({ "a.txt": "1\n2\n3\n" });
    const s = session(root);
    await s.edit("a.txt", "1", "one");
    await s.bash(() => rewrite(root, "a.txt", (text) => text.replace("3\n", "")));
    assert.deepEqual(
      s.records.map((r) => [r.tool, r.op, r.commit !== undefined]),
      [
        ["edit", "edit", true],
        ["bash", "edit", true],
      ],
    );
    assert.deepEqual(await s.owned(root, "a.txt"), [1]);
    assert.deepEqual(await s.removed(root, "a.txt"), [1, 3]);
    assert.equal(await s.sole(root, "a.txt"), true);
  });

  test("bash creations and deletions are snapshots with and without the file", async () => {
    const root = repo({ "gone.txt": "g\n" });
    const s = session(root);
    await s.bash(() => {
      writeFileSync(join(root, "new.txt"), "n\n");
      rmSync(join(root, "gone.txt"));
    });
    assert.deepEqual(
      s.records.map((r) => [r.path, r.op]),
      [
        [join(root, "gone.txt"), "delete"],
        [join(root, "new.txt"), "create"],
      ],
    );
    const [gone, created] = s.records.map((r) => r.commit!);
    assert.equal(git(root, "ls-tree", "--name-only", gone, "gone.txt"), "");
    assert.equal(git(root, "cat-file", "blob", `${gone}^:gone.txt`), "g");
    assert.equal(git(root, "cat-file", "blob", `${created}:new.txt`), "n");
    assert.deepEqual(await s.owned(root, "new.txt"), [1]);
  });

  test("an edit whose patch does not reverse on the file gives a record without a snapshot", async () => {
    const root = repo({ "a.txt": "a\nb\n" });
    const s = session(root);
    const call = await s.ran("edit", { path: "a.txt", edits: [{ oldText: "a", newText: "A" }] });
    rewrite(root, "a.txt", () => "other\n");
    await call.finish();
    await s.endTurn();
    assert.equal(s.records.length, 1);
    assert.equal(s.records[0].commit, undefined);
  });

  test("a child's call between the parent's calls is no other writer; foreign lines with it are", async () => {
    const root = repo({ "a.txt": "1\n2\n3\n4\n", "b.txt": "1\n2\n3\n" });
    const parent = session(root);
    const child = session(root);
    const both = [parent.records, child.records];
    await parent.edit("a.txt", "1", "one");
    await child.edit("a.txt", "2", "two");
    await parent.edit("a.txt", "3", "three");
    assert.equal(await parent.sole(root, "a.txt", both), true);
    assert.equal(await parent.sole(root, "a.txt"), false);
    await parent.edit("b.txt", "1", "one");
    await child.edit("b.txt", "2", "two");
    rewrite(root, "b.txt", (text) => `${text}foreign\n`);
    await parent.edit("b.txt", "3", "three");
    assert.equal(await parent.sole(root, "b.txt", both), false);
  });

  test("a merge link that holds a split commit's leftover has another writer", async () => {
    const root = repo({ "a.txt": "1\n2\n3\n4\n" });
    const s = session(root);
    await s.edit("a.txt", "1", "one");
    writeFileSync(join(root, "a.txt"), "one\n2\n3\n4\n");
    git(root, "commit", "-qam", "one");
    writeFileSync(join(root, "a.txt"), "one\n2\n3\nF\n");
    await s.edit("a.txt", "2", "two");
    assert.equal(await s.sole(root, "a.txt"), false);
  });

  test("HEAD moved since the last call: still the sole writer unless the move changed the file", async () => {
    const root = repo({ "a.txt": "1\n2\n", "o.txt": "o\n" });
    const s = session(root);
    await s.edit("a.txt", "1", "one");
    writeFileSync(join(root, "o.txt"), "O\n");
    git(root, "commit", "-qm", "other", "o.txt");
    assert.equal(await s.sole(root, "a.txt"), true);
    writeFileSync(join(root, "a.txt"), "1\nF\n");
    git(root, "commit", "-qam", "foreign");
    writeFileSync(join(root, "a.txt"), "one\nF\n");
    assert.equal(await s.sole(root, "a.txt"), false);
  });

  test("calls of other paths in the link, also a merge for another path, leave the sole writer", async () => {
    const root = repo({ "a.txt": "1\n2\n3\n", "b.txt": "b\n" });
    const s = session(root);
    await s.edit("a.txt", "1", "one");
    await s.edit("b.txt", "b", "B");
    assert.equal(await s.sole(root, "a.txt"), true);
    rewrite(root, "a.txt", (text) => text.replace("3", "F"));
    git(root, "commit", "-qam", "by hand");
    await s.edit("b.txt", "B", "BB");
    await s.edit("a.txt", "2", "two");
    assert.equal(await s.sole(root, "a.txt"), true);
  });

  test("an edit of a CRLF file after a chain of another path is the sole writer", async () => {
    const root = repo({ "crlf.txt": "a\r\nb\r\n", "o.txt": "o\n" });
    const s = session(root);
    await s.edit("o.txt", "o", "O");
    await s.edit("crlf.txt", "b", "B");
    assert.equal(await s.sole(root, "crlf.txt"), true);
  });

  test("an ignored file and a file outside a repository give records without a snapshot", async () => {
    const root = repo({ ".gitignore": ".env\n" });
    const outside = join(tmp, "outside");
    mkdirSync(outside);
    const s = session(root);
    await s.write(".env", "SECRET=1\n");
    await s.write(join(outside, "f.txt"), "f\n");
    assert.deepEqual(
      s.records.map((r) => r.commit),
      [undefined, undefined],
    );
    assert.equal(git(root, "for-each-ref", "refs/agentic/"), "");
    assert.equal(git(root, "rev-list", "--all", "--objects").includes(git(root, "hash-object", ".env")), false);
  });
});
