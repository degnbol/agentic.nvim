// Analyses each row of `corpus.jsonl` over the row's own file system, held in
// memory, and compares its effects and unknowns with the row's.
//
// A row: `cmd`; `cwd` (default `/w`, null when not known); `searchPath`
// (default none); `fs`, each absolute path and its file's text, a path that
// ends in `/` for a directory (default empty); `effects`, each as
// `<kind>[/<mode>] <via> <target or ?>` and the names of its true flags;
// `unknowns`, their codes; `why`, a note for the reader.
//
// The expected values are a snapshot of the analysis: UPDATE_CORPUS=1 writes
// the analysis of each row into the file instead, and each changed row of its
// diff needs a reader's check. A behaviour with a reason belongs in a named
// test (`shell/walk.test.ts`). `make` reads its built-in rules from the host's
// `make`.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import bundledCommands from "./commands/commands.json" with { type: "json" };
import { classify } from "./commands/classify.ts";
import { commandsFrom } from "./commands/load.ts";
import { memoryFileAccess } from "./shell/memory-fs.ts";
import { loadPython, loadZsh } from "./shell/parse.ts";
import { READERS, runsCode } from "./shell/readers/index.ts";
import { type Analysis, analyse, type Effect } from "./shell/walk.ts";

type Row = {
  cmd: string;
  cwd?: string | null;
  searchPath?: string[];
  fs?: Record<string, string>;
  effects: string[];
  unknowns: string[];
  why?: string;
};

const CORPUS = join(import.meta.dirname, "corpus.jsonl");
const parser = await loadZsh(join(import.meta.dirname, "../dist"));
const pythonParser = await loadPython(join(import.meta.dirname, "../dist"));
const commands = commandsFrom(bundledCommands);
/** `just` parses the justfile on disk itself, so no row's file system can hold it. */
const readers = new Map([...READERS].filter(([name]) => name !== "just"));

/** An effect as `<kind>[/<mode>] <via> <target or ?>`, then the name of each flag that is set. */
function effectText(e: Effect): string {
  const flags = Object.entries(e).flatMap(([key, value]) => (value === true ? [key] : []));
  return [`${e.kind}${e.mode ? `/${e.mode}` : ""}`, e.via, e.path ?? e.dir ?? e.url ?? e.host ?? "?", ...flags].join(" ");
}

/** The analysis of a row's command over its file system. */
function analyseRow(row: Row): Analysis {
  return analyse(row.cmd, {
    parser,
    classify: (leaf) => classify(leaf, commands),
    cwd: row.cwd === undefined ? "/w" : (row.cwd ?? undefined),
    readers,
    searchPath: row.searchPath ?? [],
    runsCode,
    fs: memoryFileAccess(row.fs ?? {}),
    pythonParser,
  });
}

const rows: Row[] = readFileSync(CORPUS, "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line));

if (process.env.UPDATE_CORPUS) {
  const updated = rows.map((row) => {
    const a = analyseRow(row);
    return JSON.stringify({ ...row, effects: a.effects.map(effectText), unknowns: a.unknowns.map((u) => u.code) });
  });
  writeFileSync(CORPUS, `${updated.join("\n")}\n`);
} else {
  for (const [i, row] of rows.entries()) {
    test(`${i + 1}: ${row.cmd}`, () => {
      const a = analyseRow(row);
      assert.deepEqual({ effects: a.effects.map(effectText), unknowns: a.unknowns.map((u) => u.code) }, { effects: row.effects, unknowns: row.unknowns });
    });
  }
}
