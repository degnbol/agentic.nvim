import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { git, makeRepo } from "../../test/git-fixture.ts";
import { type Entry, entryPath, gitFacts, liveEntries, removeEntry, socketPath, writeEntry } from "./directory.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "directory-")));
after(() => rmSync(tmp, { recursive: true }));

/** The pid of a process that has exited. */
const deadPid = spawnSync("true").pid!;

function entry(id: string, pid: number, started = 0): Entry {
  return { id, cwd: tmp, state: "idle", host: "tui", pid, started, active: started };
}

describe("liveEntries", () => {
  test("lists the entries whose pid lives and whose socket answers", async () => {
    const dir = join(tmp, "live");
    await writeEntry(dir, entry("a", process.pid));
    writeFileSync(join(dir, "x.json.123.tmp"), "{");
    assert.deepEqual(await liveEntries(dir, async () => true), [entry("a", process.pid)]);
  });

  test("removes an entry whose process is gone", async () => {
    const dir = join(tmp, "dead");
    await writeEntry(dir, entry("a", deadPid));
    writeFileSync(socketPath(dir, deadPid), "");
    assert.deepEqual(await liveEntries(dir, async () => true), []);
    assert.equal(existsSync(entryPath(dir, deadPid)), false);
    assert.equal(existsSync(socketPath(dir, deadPid)), false);
  });

  test("skips and keeps an entry whose pid lives but whose socket refuses", async () => {
    const dir = join(tmp, "refusing");
    await writeEntry(dir, entry("a", process.pid));
    assert.deepEqual(await liveEntries(dir, async () => false), []);
    assert.equal(existsSync(entryPath(dir, process.pid)), true);
  });

  test("keeps the earliest entry of one session id", async () => {
    const dir = join(tmp, "twice");
    await writeEntry(dir, entry("a", process.pid, 2));
    await writeEntry(dir, entry("a", process.ppid, 1));
    assert.deepEqual(
      (await liveEntries(dir, async () => true)).map((e) => e.pid),
      [process.ppid],
    );
  });

  test("a missing directory has no entries", async () => {
    assert.deepEqual(await liveEntries(join(tmp, "missing"), async () => true), []);
  });

  test("removeEntry removes the entry and its socket", async () => {
    const dir = join(tmp, "remove");
    await writeEntry(dir, entry("a", process.pid));
    writeFileSync(socketPath(dir, process.pid), "");
    await removeEntry(dir, process.pid);
    assert.equal(existsSync(entryPath(dir, process.pid)), false);
    assert.equal(existsSync(socketPath(dir, process.pid)), false);
  });
});

describe("gitFacts", () => {
  test("the work tree, the main work tree and the branch", async () => {
    const repo = join(tmp, "repo");
    makeRepo(repo);
    const linked = join(tmp, "linked");
    git(repo, "worktree", "add", "-q", "-b", "side", linked);
    assert.deepEqual(await gitFacts(linked), { root: linked, main: repo, branch: "side" });
  });

  test("none outside a work tree", async () => {
    assert.deepEqual(await gitFacts(tmp), { root: undefined, main: undefined, branch: undefined });
  });
});
