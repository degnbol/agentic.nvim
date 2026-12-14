import assert from "node:assert/strict";
import type { ExecFileException } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { removeFile } from "./remove-file.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "remove-file-")));
const bin = join(tmp, "bin");
const log = join(tmp, "trash.log");
const file = join(tmp, "plan.yaml");
const path = process.env.PATH;
mkdirSync(bin);
after(() => {
  process.env.PATH = path;
  rmSync(tmp, { recursive: true });
});

/** Installs a `trash` script in `bin` that logs its arguments and runs `body`. */
function stubTrash(body: string): void {
  writeFileSync(join(bin, "trash"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\n${body}\n`);
  chmodSync(join(bin, "trash"), 0o755);
}

describe("removeFile", () => {
  beforeEach(() => {
    rmSync(log, { force: true });
    writeFileSync(file, "x");
  });
  test("calls trash with the path", async () => {
    stubTrash('/bin/rm "$1"');
    process.env.PATH = bin;
    assert.equal(await removeFile(file), "trash");
    assert.equal(readFileSync(log, "utf8"), `${file}\n`);
    assert.ok(!existsSync(file));
  });
  test("a failed trash throws and keeps the file", async () => {
    stubTrash("exit 5");
    process.env.PATH = bin;
    await assert.rejects(removeFile(file), (error: ExecFileException) => error.code === 5);
    assert.ok(existsSync(file));
  });
  test("without trash on PATH, the file is deleted", async () => {
    process.env.PATH = "";
    assert.equal(await removeFile(file), "rm");
    assert.ok(!existsSync(file));
  });
  test("a missing file fails once, in trash", async () => {
    stubTrash('/bin/rm "$1"');
    process.env.PATH = bin;
    const missing = join(tmp, "missing.yaml");
    await assert.rejects(removeFile(missing), (error: ExecFileException) => error.code === 1);
    assert.equal(readFileSync(log, "utf8"), `${missing}\n`);
  });
});
