import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { git, makeRepo } from "../test/git-fixture.ts";
import { doneChanges } from "./done.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "done-")));
after(() => rmSync(tmp, { recursive: true }));

/** Commits a new file `subject` with message `subject` and one `Plan-Change` trailer per value, and returns the sha. */
function commit(repo: string, subject: string, ...values: string[]): string {
  writeFileSync(join(repo, subject), "");
  git(repo, "add", subject);
  git(repo, "commit", "-q", "-m", subject, ...values.flatMap((value) => ["--trailer", `Plan-Change: ${value}`]));
  return git(repo, "rev-parse", "HEAD");
}

describe("doneChanges", () => {
  const app = join(tmp, "app");
  const lib = join(tmp, "lib");
  makeRepo(app);
  makeRepo(lib);

  test("the trailers of each commit, and of a second repo, join the set", async () => {
    commit(app, "one", "app:p/c1");
    commit(app, "two", "app:p/c2", "q/c1");
    commit(lib, "three", "lib:r/c1");
    assert.deepEqual(await doneChanges([app, lib]), new Set(["app:p/c1", "app:p/c2", "q/c1", "lib:r/c1"]));
  });
  test("a reset drops the trailers of the commits it removes; a new HEAD refreshes the set", async () => {
    commit(app, "four", "app:p/c4");
    assert.ok((await doneChanges([app])).has("app:p/c4"));
    git(app, "reset", "-q", "--hard", "HEAD~1");
    assert.equal((await doneChanges([app])).has("app:p/c4"), false);
  });
  test("a revert removes the trailers of the reverted commit; a revert of the revert restores them", async () => {
    const sha = commit(app, "five", "app:p/c5");
    git(app, "revert", "--no-edit", sha);
    assert.equal((await doneChanges([app])).has("app:p/c5"), false);
    git(app, "revert", "--no-edit", "HEAD");
    assert.ok((await doneChanges([app])).has("app:p/c5"));
  });
  test("a message with two revert lines removes the trailers of both commits", async () => {
    const first = commit(app, "six", "app:p/c6");
    const second = commit(app, "seven", "app:p/c7");
    git(app, "commit", "-q", "--allow-empty", "-m", "Squash", "-m", `This reverts commit ${first}.\nThis reverts commit ${second}.`);
    const done = await doneChanges([app]);
    assert.deepEqual([done.has("app:p/c6"), done.has("app:p/c7")], [false, false]);
  });
  test("a repo without commits, and a directory outside a repo, give nothing", async () => {
    const empty = join(tmp, "empty");
    const plain = join(tmp, "plain");
    mkdirSync(empty);
    mkdirSync(plain);
    git(empty, "init", "-q");
    assert.deepEqual(await doneChanges([empty, plain]), new Set());
  });
});
