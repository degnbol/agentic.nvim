import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { type ExtensionToolContext, SessionManager, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { git, makeRepo } from "../../test/git-fixture.ts";
import { ledgerCalls } from "../../test/ledger-fixture.ts";
import { assistant, toolCall, toolResult, user } from "../../test/session-fixture.ts";
import { stubPi } from "../../test/stub-pi.ts";
import { beginActivity } from "../../lib/activity.ts";
import { add, create } from "../../plans/ops.ts";
import { registerRepo } from "../../plans/repos.ts";
import commitExtension from "./index.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "commit-")));
after(() => rmSync(tmp, { recursive: true }));
process.env.HOME = join(tmp, "home");
process.env.XDG_STATE_HOME = join(tmp, "state");
process.env.XDG_DATA_HOME = join(tmp, "data");
process.env.GIT_CONFIG_GLOBAL = join(tmp, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = t\n\temail = t@t\n");
const sessionDir = join(tmp, "sessions");

let n_repos = 0;
/** Creates a repository with one commit of `files`, and returns its root. */
function repo(files: Record<string, string>): string {
  const root = join(tmp, `repo${++n_repos}`);
  makeRepo(root, files);
  return root;
}

/** A session of the commit tool, with pi's edit and write tools recorded by the ledger. */
function session(cwd: string) {
  const manager = SessionManager.create(cwd, sessionDir);
  manager.appendMessage(user("go"));
  const stub = stubPi(cwd);
  const ctx = { ...stub.ctx, sessionManager: manager } as unknown as ExtensionToolContext;
  const append = (type: string, data: unknown) => void manager.appendCustomEntry(type, data);
  stub.pi.appendEntry = append;
  commitExtension(stub.pi);
  const tool = stub.tools.get("commit") as ToolDefinition;
  const calls = ledgerCalls(cwd, manager.getSessionId(), append);
  return {
    manager,
    /** Runs an edit of one replacement of `path` (relative to `cwd`). */
    edit: calls.edit,
    /** Runs a write of `path` (relative to `cwd`). */
    write: calls.write,
    /** Runs a call and leaves its result to `finish`, as in a batch whose turn has not ended. */
    ran: calls.ran,
    /** Runs a function as a bash call in a turn of its own. */
    bash: calls.bash,
    /** Runs a function as a bash call and leaves its result to `finish`. */
    ranBash: calls.ranBash,
    /** Emits the start of a call of any tool without running it. */
    start: calls.start,
    /** Ends the turn of the calls that `ran` ran. */
    endTurn: calls.endTurn,
    /** Runs edits of one turn one after the other, then gives their results, as pi does for a parallel batch. */
    async batch(edits: [path: string, oldText: string, newText: string][]): Promise<void> {
      const ran = [];
      for (const [path, oldText, newText] of edits) ran.push(await calls.ran("edit", { path, edits: [{ oldText, newText }] }));
      await Promise.all(ran.map((call) => call.finish()));
      await calls.endTurn();
    },
    /** Runs the commit tool and returns its text. */
    async commit(params: { message?: string; only?: string[]; include?: string[]; amend?: boolean; trailer?: string[] }): Promise<string> {
      await calls.start("commit", params);
      const result = await tool.execute("commit-call", params as never, undefined, undefined, ctx);
      return (result.content[0] as { text: string }).text;
    },
  };
}

/** Writes `text` to `path` under `root`. */
function put(root: string, path: string, text: string): void {
  writeFileSync(join(root, path), text);
}

const show = (root: string, rev: string) => git(root, "show", rev);
const head = (root: string) => git(root, "rev-parse", "HEAD");

describe("commit", () => {
  test("commits only the session's hunks; other writers' changes and staged files stay out", async () => {
    const root = repo({ "a.txt": "one\ntwo\nthree\n", "b.txt": "b\n" });
    const s = session(root);
    await s.edit("a.txt", "one", "ONE");
    put(root, "a.txt", readFileSync(join(root, "a.txt"), "utf8").replace("three", "THREE"));
    put(root, "b.txt", "foreign\n");
    git(root, "add", "b.txt");
    const text = await s.commit({ message: "Upper one" });
    assert.equal(show(root, "HEAD:a.txt"), "ONE\ntwo\nthree");
    assert.equal(git(root, "show", "--name-only", "--format=", "HEAD"), "a.txt");
    assert.match(text, /Changes left in the work tree.*a\.txt/);
    // b.txt stays staged; a.txt is not staged in reverse.
    assert.equal(git(root, "diff", "--cached", "--name-only"), "b.txt");
  });

  test("an edit of a CRLF file commits with the file's line ends", async () => {
    const root = repo({ "a.txt": "one\r\ntwo\r\n" });
    const s = session(root);
    await s.edit("a.txt", "two", "TWO");
    await s.commit({ message: "x" });
    assert.equal(git(root, "cat-file", "blob", "HEAD:a.txt"), "one\r\nTWO");
  });

  test("the owned new lines of a hunk with another writer's lines commit; a mixed removal leaves the file out", async () => {
    const root = repo({ "a.txt": "1\n2\n3\n", "b.txt": "1\n2\n3\n", "c.txt": "c\n" });
    const s = session(root);
    await s.edit("a.txt", "2\n", "2\nmine\n");
    put(root, "a.txt", "1\n2\nmine\nforeign\n3\n");
    await s.edit("b.txt", "2", "two");
    put(root, "b.txt", "1\ntwo\n");
    await s.edit("c.txt", "c", "C");
    const text = await s.commit({ message: "x" });
    assert.equal(show(root, "HEAD:a.txt"), "1\n2\nmine\n3");
    assert.match(text, /b\.txt: a hunk's removed lines are in part yours/);
    assert.equal(show(root, "HEAD:b.txt"), "1\n2\n3");
  });

  test("an owned line keeps its place under another writer's insertion above", async () => {
    const root = repo({ "a.txt": "1\n2\n3\n" });
    const s = session(root);
    await s.edit("a.txt", "3", "three");
    put(root, "a.txt", "0\n1\n2\nthree\n");
    await s.commit({ message: "x" });
    assert.equal(show(root, "HEAD:a.txt"), "1\n2\nthree");
  });

  test("a file with an eol attribute commits its stored form; a file whose changed lines are all another writer's is reported", async () => {
    const root = repo({ ".gitattributes": "*.txt text eol=crlf\n", "a.txt": "one\ntwo\nthree\n", "b.txt": "b\n" });
    rmSync(join(root, "a.txt"));
    git(root, "checkout", "--", "a.txt");
    const s = session(root);
    await s.edit("a.txt", "two", "TWO");
    await s.edit("b.txt", "b\n", "b\nmine\n");
    put(root, "b.txt", "b\r\nother\r\n");
    const text = await s.commit({ message: "x" });
    assert.equal(git(root, "cat-file", "blob", "HEAD:a.txt"), "one\nTWO\nthree");
    assert.equal(git(root, "status", "--porcelain", "a.txt"), "");
    assert.match(text, /b\.txt: none of its changed lines are attributed to you/);
  });

  test("edits of one file in one turn commit their changes and removals", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line${i + 1}`);
    const root = repo({ "a.txt": `${lines.join("\n")}\n` });
    const s = session(root);
    await s.batch([
      ["a.txt", "line1\n", "first\n"],
      ["a.txt", "line20", "last"],
    ]);
    const text = await s.commit({ message: "x" });
    assert.equal(git(root, "cat-file", "blob", "HEAD:a.txt"), ["first", ...lines.slice(1, 19), "last"].join("\n"));
    assert.doesNotMatch(text, /Changes left/);
  });

  test("an insertion that repeats the lines around it commits whole, also beside another writer's line", async () => {
    const block = (key: string) => ["    {", `      "unless": ["${key}"]`, "    },"];
    const root = repo({ "a.json": ['{\n  "r": [', ...block("a"), ...block("b"), "  ]\n}\n"].join("\n"), "b.lua": "x\n  end\nend\n" });
    const s = session(root);
    await s.edit("a.json", block("a").slice(1).join("\n"), [...block("a"), ...block("c")].slice(1).join("\n"));
    await s.edit("b.lua", "x\n", "x\n  if a\n  end\n");
    put(root, "b.lua", `-- foreign\n${readFileSync(join(root, "b.lua"), "utf8")}`);
    const text = await s.commit({ message: "x" });
    assert.match(text, /Changes left in the work tree.*: b\.lua$/m);
    assert.equal(git(root, "status", "--porcelain"), "M b.lua");
    assert.equal(show(root, "HEAD:b.lua"), "x\n  if a\n  end\n  end\nend");
  });

  test("a removal of lines that repeat the lines around them commits whole", async () => {
    const block = (key: string) => ["    {", `      "unless": ["${key}"]`, "    },"];
    const root = repo({ "a.json": ['{\n  "r": [', ...block("a"), ...block("c"), ...block("b"), "  ]\n}\n"].join("\n"), "b.lua": "x\n  if a\n  end\n  end\nend\n" });
    const s = session(root);
    await s.edit("a.json", `${block("c").join("\n")}\n`, "");
    await s.edit("b.lua", "  if a\n  end\n", "");
    const text = await s.commit({ message: "x" });
    assert.doesNotMatch(text, /Changes left|Left out/);
    assert.equal(git(root, "status", "--porcelain"), "");
  });

  test("a pure deletion commits", async () => {
    const root = repo({ "a.txt": "1\n2\n3\n" });
    const s = session(root);
    await s.edit("a.txt", "1\n2\n", "1\n");
    await s.commit({ message: "x" });
    assert.equal(show(root, "HEAD:a.txt"), "1\n3");
  });

  test("nothing to commit is an error", async () => {
    const root = repo({ "a.txt": "one\n" });
    const s = session(root);
    put(root, "a.txt", "foreign\n");
    await assert.rejects(s.commit({ message: "x" }), /Nothing to commit/);
  });

  test("a second commit after HEAD moved holds the later changes", async () => {
    const root = repo({ "a.txt": "one\ntwo\nthree\n" });
    const s = session(root);
    await s.edit("a.txt", "one", "ONE");
    await s.commit({ message: "First" });
    assert.equal(show(root, "HEAD:a.txt"), "ONE\ntwo\nthree");
    await s.edit("a.txt", "ONE\ntwo\n", "ONE\n");
    await s.commit({ message: "Second" });
    assert.equal(show(root, "HEAD:a.txt"), "ONE\nthree");
  });

  test("a write creates a file; paths commit whole files and deletions", async () => {
    const root = repo({ "a.txt": "a\n", "gone.txt": "g\n" });
    const s = session(root);
    await s.write("new.txt", "new\n");
    put(root, "a.txt", "by bash\n");
    rmSync(join(root, "gone.txt"));
    await s.commit({ message: "Files", include: ["a.txt", "gone.txt"] });
    assert.deepEqual(git(root, "show", "--name-status", "--format=", "HEAD").split("\n").sort(), ["A\tnew.txt", "D\tgone.txt", "M\ta.txt"]);
  });

  test("edits in a second repository give a second commit", async () => {
    const root = repo({ "a.txt": "a\n" });
    const other = repo({ "o.txt": "o\n" });
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    await s.edit(join(other, "o.txt"), "o", "O");
    const text = await s.commit({ message: "Both" });
    assert.equal(show(root, "HEAD:a.txt"), "A");
    assert.equal(show(other, "HEAD:o.txt"), "O");
    assert.equal(text.split("\n").filter((line) => / in \//.test(line)).length, 2);
  });

  test("commits in the work tree of a linked worktree", async () => {
    const root = repo({ "a.txt": "a\n" });
    const worktree = join(tmp, "worktree");
    git(root, "worktree", "add", "-q", "-b", "side", worktree);
    const s = session(worktree);
    await s.edit("a.txt", "a", "A");
    const before = head(root);
    await s.commit({ message: "In worktree" });
    assert.equal(show(worktree, "side:a.txt"), "A");
    assert.equal(head(root), before);
  });

  test("a failing hook stops the commit with its output", async () => {
    const root = repo({ "a.txt": "a\n" });
    const hook = join(root, ".git/hooks/pre-commit");
    writeFileSync(hook, "#!/bin/sh\necho 'hook says no' >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    const before = head(root);
    await assert.rejects(s.commit({ message: "x" }), /hook says no/);
    assert.equal(head(root), before);
    assert.equal(s.manager.getEntries().filter((entry) => entry.type === "custom" && entry.customType === "commit").length, 0);
  });

  test("a hook that changes the staged content undoes the commit", async () => {
    const root = repo({ "a.txt": "a\n" });
    const hook = join(root, ".git/hooks/pre-commit");
    writeFileSync(hook, "#!/bin/sh\necho formatted > a.txt\ngit add a.txt\n");
    chmodSync(hook, 0o755);
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    const before = head(root);
    await assert.rejects(s.commit({ message: "x" }), /hook changed the staged content of: a\.txt/);
    assert.equal(head(root), before);
  });

  test("the edits of a spawned agent are committed", async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "b\n" });
    const child = session(root);
    await child.edit("b.txt", "b", "B");
    const s = session(root);
    s.manager.appendMessage(assistant(toolCall("spawn1", "spawn_agent", { prompt: "p" })));
    s.manager.appendMessage({ ...toolResult("spawn1", "spawn_agent"), details: { id: child.manager.getSessionId() } } as never);
    await s.edit("a.txt", "a", "A");
    await s.commit({ message: "Both agents" });
    assert.equal(show(root, "HEAD:b.txt"), "B");
    assert.equal(show(root, "HEAD:a.txt"), "A");
  });

  test("plan changes: canonical trailers, a hint for an unnamed change, completion at the last change", async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "b\n" });
    await registerRepo(root);
    const name = root.split("/").pop();
    assert.equal((await create(root, "p", { title: "T", summary: "s" })).ok, true);
    assert.equal((await add(root, "p", "decisions", { what: "w", provenance: "agent" })).itemId, "d1");
    assert.equal((await add(root, "p", "changes", { kind: "modify", path: "a.txt", what: "w" }, "d1")).itemId, "c1");
    assert.equal((await add(root, "p", "changes", { kind: "modify", path: "b.txt", what: "w" }, "d1")).itemId, "c2");
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    await s.edit("b.txt", "b", "B");
    const first = await s.commit({ message: "First", trailer: ["Plan-Change: p/c1"] });
    assert.equal(git(root, "log", "-1", "--format=%(trailers:key=Plan-Change,valueonly)"), `${name}:p/c1`);
    assert.match(first, new RegExp(`Not done, and their paths are in this commit: ${name}:p/c2`));
    assert.ok(existsSync(join(root, ".agents/plans/p.yaml")));
    await s.edit("b.txt", "B", "BB");
    const second = await s.commit({ message: "Second", trailer: [`Plan-Change: ${name}:p/c2`] });
    assert.match(second, new RegExp(`Completed plan ${name}:p`));
    assert.ok(!existsSync(join(root, ".agents/plans/p.yaml")));
    assert.equal(readdirSync(join(root, ".agents/plans/completed")).length, 1);
  });

  test("an edit committed another way leaves nothing to commit", async () => {
    const root = repo({ "a.txt": "import x;\n" });
    const s = session(root);
    await s.edit("a.txt", "import x;", "import x;\nimport y;");
    git(root, "commit", "-qam", "by hand");
    await assert.rejects(s.commit({ message: "x" }), /Nothing to commit/);
    assert.equal(show(root, "HEAD:a.txt"), "import x;\nimport y;");
  });

  test("a new file commits whole when all its lines are yours", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    await s.write("new.txt", "one\ntwo\n");
    await s.write("mixed.txt", "mine\n");
    put(root, "mixed.txt", "mine\nforeign\n");
    const text = await s.commit({ message: "x" });
    assert.equal(show(root, "HEAD:new.txt"), "one\ntwo");
    assert.match(text, /mixed\.txt: untracked, and not all its lines are yours/);
  });

  test("a new ignored file is left out unless paths names it", async () => {
    const root = repo({ ".gitignore": ".env\n", "a.txt": "a\n" });
    const s = session(root);
    await s.write(".env", "SECRET=1\n");
    await s.edit("a.txt", "a", "A");
    const text = await s.commit({ message: "x" });
    assert.match(text, /\.env: ignored by git/);
    assert.equal(git(root, "show", "--name-only", "--format=", "HEAD"), "a.txt");
  });

  test("another writer's mode change of an edited file stays out; paths commit a symlink as a link", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    chmodSync(join(root, "a.txt"), 0o755);
    symlinkSync("a.txt", join(root, "link"));
    await s.commit({ message: "x", include: ["link"] });
    assert.match(git(root, "ls-tree", "HEAD", "a.txt"), /^100644 /);
    assert.match(git(root, "ls-tree", "HEAD", "link"), /^120000 /);
  });

  test("a plan store file is left out", async () => {
    const root = repo({ "a.txt": "a\n" });
    mkdirSync(join(root, ".agents/plans"), { recursive: true });
    put(root, ".agents/plans/p.yaml", "title: T\n");
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    const text = await s.commit({ message: "x", include: [".agents/plans/p.yaml"] });
    assert.match(text, /p\.yaml: in a plan store/);
    assert.equal(git(root, "show", "--name-only", "--format=", "HEAD"), "a.txt");
  });

  test("a merge in progress refuses the commit", async () => {
    const root = repo({ "a.txt": "a\n", "m.txt": "m\n" });
    git(root, "checkout", "-q", "-b", "other");
    put(root, "m.txt", "other\n");
    git(root, "commit", "-qam", "other");
    git(root, "checkout", "-q", "main");
    put(root, "m.txt", "main\n");
    git(root, "commit", "-qam", "main");
    assert.throws(() => git(root, "merge", "-q", "other"));
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    const before = head(root);
    await assert.rejects(s.commit({ message: "x" }), /MERGE_HEAD/);
    assert.equal(head(root), before);
  });

  test("interleaved changes of a parent and its agent commit together", async () => {
    const root = repo({ "a.txt": "one\n" });
    const child = session(root);
    const s = session(root);
    s.manager.appendMessage(assistant(toolCall("spawn1", "spawn_agent", { prompt: "p" })));
    s.manager.appendMessage({ ...toolResult("spawn1", "spawn_agent"), details: { id: child.manager.getSessionId() } } as never);
    await child.edit("a.txt", "one", "two");
    await s.edit("a.txt", "two", "three");
    await s.commit({ message: "x" });
    assert.equal(show(root, "HEAD:a.txt"), "three");
  });

  test("only limits the commit to the named paths", async () => {
    const root = repo({ "a.txt": "a\n", "d/b.txt": "b\n" });
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    await s.edit("d/b.txt", "b", "B");
    await s.commit({ message: "B", only: ["d"] });
    assert.equal(git(root, "show", "--name-only", "--format=", "HEAD"), "d/b.txt");
    await s.commit({ message: "A" });
    assert.equal(git(root, "show", "--name-only", "--format=", "HEAD"), "a.txt");
    put(root, "c.txt", "c\n");
    const before = head(root);
    await assert.rejects(
      s.commit({ message: "C", only: ["c.txt"] }),
      /No edit, write or bash changes of yours under these only paths \(relative paths resolve against [^)]+\)[\s\S]*c\.txt/,
    );
    assert.equal(head(root), before);
  });

  test("only and include of one unedited path commit only that path", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    put(root, "c.txt", "c\n");
    await s.commit({ message: "C", only: ["c.txt"], include: ["c.txt"] });
    assert.equal(git(root, "show", "--name-only", "--format=", "HEAD"), "c.txt");
  });

  test("a file that only the sessions changed commits as the work tree has it, with a write's removals", async () => {
    const root = repo({ "a.txt": "a\nb\nc\n", "b.txt": "1\n2\n3\n" });
    const child = session(root);
    const s = session(root);
    s.manager.appendMessage(assistant(toolCall("spawn1", "spawn_agent", { prompt: "p" })));
    s.manager.appendMessage({ ...toolResult("spawn1", "spawn_agent"), details: { id: child.manager.getSessionId() } } as never);
    await s.write("a.txt", "a\nB\n");
    await s.write("b.txt", "1\n2\n");
    await child.edit("b.txt", "1", "one");
    const text = await s.commit({ message: "x" });
    assert.doesNotMatch(text, /Changes left|Left out/);
    assert.equal(show(root, "HEAD:a.txt"), "a\nB");
    assert.equal(show(root, "HEAD:b.txt"), "one\n2");
  });

  test("a file that only the session changed commits whole also after a commit of another file", async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "1\n2\n3\n" });
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    await s.write("b.txt", "1\n");
    await s.commit({ message: "A", only: ["a.txt"] });
    const text = await s.commit({ message: "B" });
    assert.doesNotMatch(text, /Changes left|Left out/);
    assert.equal(show(root, "HEAD:b.txt"), "1");
  });

  test("an edit in the batch of the commit, before it, is in the commit", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    const edit = await s.ran("edit", { path: "a.txt", edits: [{ oldText: "a", newText: "A" }] });
    await edit.finish();
    await s.commit({ message: "x" });
    assert.equal(show(root, "HEAD:a.txt"), "A");
    const write = await s.ran("write", { path: "new.txt", content: "n\n" });
    await write.finish();
    const records = () =>
      s.manager
        .getEntries()
        .flatMap((entry) => (entry.type === "custom" && entry.customType === "file-access" ? [entry.data as { toolCallId: string; op: string }] : []));
    // A commit that another tool calls records nothing: the batch of the calling tool may still run.
    await s.start("commit", {}, "codemode1");
    assert.equal(records().length, 1);
    await s.endTurn();
    assert.deepEqual(
      records().map((r) => [r.toolCallId, r.op]),
      [
        [edit.id, "edit"],
        [write.id, "create"],
      ],
    );
  });

  test("amend replaces the session's last commit, and keeps its message without one", async () => {
    const root = repo({ "a.txt": "one\n" });
    const before = head(root);
    const s = session(root);
    await s.edit("a.txt", "one", "two");
    await s.commit({ message: "Two", trailer: ["Co-authored-by: X <x@example.com>"] });
    await s.edit("a.txt", "two", "three");
    const text = await s.commit({ amend: true });
    assert.match(text, /amends/);
    assert.equal(git(root, "rev-parse", "HEAD^"), before);
    assert.equal(show(root, "HEAD:a.txt"), "three");
    assert.equal(git(root, "log", "-1", "--format=%s|%(trailers:key=Co-authored-by,valueonly)"), "Two|X <x@example.com>");
    await s.commit({ message: "Three", amend: true });
    assert.equal(git(root, "log", "-1", "--format=%s"), "Three");
    assert.equal(git(root, "rev-parse", "HEAD^"), before);
  });

  test("amend is refused for a commit the session did not make, or one on a remote branch", async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "b\n" });
    const s = session(root);
    await assert.rejects(s.commit({ amend: true }), /Nothing to amend/);
    await s.edit("a.txt", "a", "A");
    await s.commit({ message: "A" });
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    await s.edit("a.txt", "A", "AA");
    await assert.rejects(s.commit({ amend: true }), /HEAD is on origin\/main/);
    put(root, "b.txt", "B\n");
    git(root, "commit", "-qam", "by hand");
    const byHand = head(root);
    await assert.rejects(s.commit({ amend: true }), /not the last commit this session made/);
    assert.equal(head(root), byHand);
  });

  test("an include path in neither the work tree nor HEAD is refused", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    const before = head(root);
    await assert.rejects(s.commit({ message: "x", include: ["sub/a.txt"] }), /No such file in the work tree or HEAD \(relative paths resolve against [^)]+\):\n- .*sub\/a\.txt/);
    assert.equal(head(root), before);
  });

  test("a trailer not of the form key: value is refused", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    await assert.rejects(s.commit({ message: "x", trailer: ["no colon"] }), /Not a trailer/);
  });

  test("an unknown plan change is refused before any commit", async () => {
    const root = repo({ "a.txt": "a\n" });
    const s = session(root);
    await s.edit("a.txt", "a", "A");
    const before = head(root);
    await assert.rejects(s.commit({ message: "x", trailer: ["Plan-Change: nope/c1"] }), /nope/);
    assert.equal(head(root), before);
  });

  test("a formatter run through bash on an edited file commits with the edit", async () => {
    const root = repo({ "a.txt": "one\ntwo\n" });
    const s = session(root);
    await s.edit("a.txt", "one", "ONE  ");
    await s.bash(() => put(root, "a.txt", "ONE\ntwo\n"));
    const text = await s.commit({ message: "x" });
    assert.equal(show(root, "HEAD:a.txt"), "ONE\ntwo");
    assert.doesNotMatch(text, /Changes left/);
  });

  test("bash creations and deletions commit; a file the session changed before commits only the sessions' lines", async () => {
    const root = repo({ "gone.txt": "g\n", "a.txt": "1\n2\n3\n" });
    const s = session(root);
    put(root, "a.txt", "0\n1\n2\n3\n");
    await s.edit("a.txt", "1", "one");
    await s.bash(() => {
      put(root, "new.txt", "n\n");
      rmSync(join(root, "gone.txt"));
      put(root, "a.txt", "0\none\n2\nthree\n");
    });
    await s.commit({ message: "x" });
    assert.equal(git(root, "show", "--name-status", "--format=", "HEAD"), "M\ta.txt\nD\tgone.txt\nA\tnew.txt");
    assert.equal(show(root, "HEAD:a.txt"), "one\n2\nthree");
  });

  test("a file another session or Neovim changed during the bash call is left out; its other files commit", async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n" });
    const s = session(root);
    const other = session(root);
    const call = await s.ranBash(() => {
      put(root, "a.txt", "A\n");
      put(root, "b.txt", "B\n");
      put(root, "c.txt", "C\n");
    });
    await other.edit("b.txt", "B", "BB");
    const end = await beginActivity(join(root, ".git"), "nvim-1", "w1", [join(root, "c.txt")]);
    await end();
    await call.finish();
    await s.endTurn();
    const text = await s.commit({ message: "x" });
    assert.equal(git(root, "show", "--name-only", "--format=", "HEAD"), "a.txt");
    assert.match(text, new RegExp(`b\\.txt: changed by pi-${other.manager.getSessionId()} while your bash call ran`));
    assert.match(text, /c\.txt: changed by nvim-1 while your bash call ran/);
  });

  test("a bash call that overlaps another session's bash call is left out until its text is committed", async () => {
    const root = repo({ "a.txt": "a\nb\n" });
    const s = session(root);
    const other = session(root);
    const running = await other.ranBash(() => {});
    await s.bash(() => put(root, "a.txt", "A\nb\n"));
    await running.finish();
    await other.endTurn();
    await assert.rejects(s.commit({ message: "x" }), /a\.txt: changed by pi-.* while your bash call ran/);
    await s.commit({ message: "x", include: ["a.txt"] });
    await s.edit("a.txt", "b", "B");
    await s.commit({ message: "y" });
    assert.equal(show(root, "HEAD:a.txt"), "A\nB");
  });

  test("an edit and a bash call of one file in one batch commit together; a spawned agent's call during the bash call is no other writer", async () => {
    const root = repo({ "a.txt": "1\n2\n", "b.txt": "b\n" });
    const child = session(root);
    const s = session(root);
    s.manager.appendMessage(assistant(toolCall("spawn1", "spawn_agent", { prompt: "p" })));
    s.manager.appendMessage({ ...toolResult("spawn1", "spawn_agent"), details: { id: child.manager.getSessionId() } } as never);
    const edit = await s.ran("edit", { path: "a.txt", edits: [{ oldText: "1", newText: "one " }] });
    const bash = await s.ranBash(() => put(root, "a.txt", "one\n2\n"));
    await child.edit("b.txt", "b", "B");
    await edit.finish();
    await bash.finish();
    await s.endTurn();
    const text = await s.commit({ message: "x" });
    assert.equal(show(root, "HEAD:a.txt"), "one\n2");
    assert.equal(show(root, "HEAD:b.txt"), "B");
    assert.doesNotMatch(text, /Left out/);
  });

  test("bash changes of a file that another writer changed before are not the session's; a stash pop's are left out unless they equal HEAD", async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n", "d.txt": "d\n" });
    const s = session(root);
    put(root, "c.txt", "stashed\n");
    git(root, "stash", "-q");
    put(root, "a.txt", "foreign\n");
    await s.edit("d.txt", "d", "D");
    await s.bash(() => {
      put(root, "a.txt", "foreign\nmine\n");
      put(root, "b.txt", "B\n");
    });
    await s.bash(() => {
      git(root, "stash", "pop", "-q");
      git(root, "checkout", "--", "d.txt");
    });
    const text = await s.commit({ message: "x" });
    assert.equal(git(root, "show", "--name-only", "--format=", "HEAD"), "b.txt");
    assert.match(text, /c\.txt: changed by git \(HEAD or refs\/stash moved\) while your bash call ran/);
    assert.doesNotMatch(text, /a\.txt|d\.txt/);
  });
});
