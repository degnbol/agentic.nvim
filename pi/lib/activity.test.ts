import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { activityDir, beginActivity, overlappingEntries } from "./activity.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "activity-")));
after(() => rmSync(tmp, { recursive: true }));

let n_dirs = 0;
/** A new common git directory. */
const commonDir = () => join(tmp, `git${++n_dirs}`);

/** Writes the entries of a writer's file, one JSON line each. */
function writeLog(dir: string, writer: string, entries: object[]): void {
  mkdirSync(activityDir(dir), { recursive: true });
  writeFileSync(join(activityDir(dir), `${writer}.jsonl`), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
}

/** A pid of no process. */
const DEAD_PID = 2 ** 22 + 7;

describe("activity", () => {
  test("entries that meet the interval, with their paths; disjoint and excepted ones are left out", async () => {
    const dir = commonDir();
    writeLog(dir, "nvim-1", [
      { id: "before", pid: DEAD_PID, start: 10, end: 20, paths: ["/a"] },
      { id: "during", pid: DEAD_PID, start: 40, end: 45, paths: ["/b"] },
      { id: "after", pid: DEAD_PID, start: 70, end: 80, paths: ["/c"] },
    ]);
    writeLog(dir, "pi-s2", [{ id: "bash", pid: DEAD_PID, start: 20, end: 60 }]);
    writeLog(dir, "pi-own", [{ id: "own", pid: DEAD_PID, start: 30, end: 50, paths: ["/d"] }]);
    const found = await overlappingEntries(dir, 30, 60, "pi-own");
    assert.deepEqual(
      found.sort((a, b) => a.writer.localeCompare(b.writer)),
      [
        { writer: "nvim-1", paths: ["/b"] },
        { writer: "pi-s2" },
      ],
    );
  });

  test("an open entry overlaps while its process lives; a dead process's from its start only", async () => {
    const dir = commonDir();
    writeLog(dir, "live", [{ id: "l", pid: process.pid, start: 10 }]);
    writeLog(dir, "dead", [{ id: "d", pid: DEAD_PID, start: 10 }]);
    assert.deepEqual(await overlappingEntries(dir, 30, 60, "pi-own"), [{ writer: "live" }]);
  });

  test("an entry ends with a second line; ending it twice appends once", async () => {
    const dir = commonDir();
    const end = await beginActivity(dir, "pi-s", "call1", ["/p"]);
    assert.deepEqual(await overlappingEntries(dir, Date.now() + 1000, Date.now() + 2000, "pi-own"), [{ writer: "pi-s", paths: ["/p"] }]);
    await end();
    await end();
    assert.deepEqual(await overlappingEntries(dir, Date.now() + 1000, Date.now() + 2000, "pi-own"), []);
    assert.equal(readFileSync(join(activityDir(dir), "pi-s.jsonl"), "utf8").trim().split("\n").length, 2);
  });

  test("a new entry drops the writer's day-old entries and other writers' day-old files", async () => {
    const dir = commonDir();
    const old = Date.now() - 2 * 24 * 60 * 60 * 1000;
    writeLog(dir, "pi-s", [{ id: "stale", pid: DEAD_PID, start: old, end: old }]);
    writeLog(dir, "nvim-9", [{ id: "x", pid: DEAD_PID, start: old, end: old }]);
    writeLog(dir, "nvim-8", [{ id: "y", pid: DEAD_PID, start: old, end: old }]);
    utimesSync(join(activityDir(dir), "nvim-9.jsonl"), old / 1000, old / 1000);
    await beginActivity(dir, "pi-s", "new", undefined);
    assert.equal(existsSync(join(activityDir(dir), "nvim-9.jsonl")), false);
    assert.equal(existsSync(join(activityDir(dir), "nvim-8.jsonl")), true);
    const ids = readFileSync(join(activityDir(dir), "pi-s.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).id);
    assert.deepEqual(ids, ["new"]);
  });
});
