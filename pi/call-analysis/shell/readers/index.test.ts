import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { READERS } from "./index.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "just-reader-")));
after(() => rmSync(dir, { recursive: true }));

const JUSTFILE = "lint:\n    ls\n";
// `just --dump --dump-format json` (just 1.60.0) of JUSTFILE, with `source` set below.
const DUMP = {
  assignments: {},
  first: "lint",
  doc: null,
  groups: [],
  module_path: "",
  modules: {},
  aliases: {},
  recipes: {
    lint: { attributes: [], body: [["ls"]], dependencies: [], doc: null, name: "lint", parameters: [], priors: 0, private: false, quiet: false, namepath: "lint", shebang: false },
  },
  settings: JSON.parse(
    '{"allow_duplicate_recipes":false,"allow_duplicate_variables":false,"default_list":false,"default_script":false,"dotenv_command":[],"dotenv_filename":null,"dotenv_load":false,"dotenv_override":false,"dotenv_path":null,"dotenv_required":false,"dry_run":"all","export":false,"fallback":false,"guards":false,"ignore_comments":false,"indentation":null,"lazy":false,"lists":false,"no_cd":false,"no_exit_message":false,"positional_arguments":false,"quiet":false,"shell":null,"tempdir":null,"unstable":false,"windows_powershell":false,"windows_shell":null,"working_directory":null}',
  ),
  source: join(dir, "justfile"),
  unexports: [],
  warnings: [],
};
writeFileSync(join(dir, "justfile"), JUSTFILE);
writeFileSync(join(dir, "dump.json"), JSON.stringify(DUMP));

/**
 * Runs the just reader on `just lint` in `dir`, with a `just` on PATH that
 * gives the dump of JUSTFILE and lists `dryRun` for `--dry-run`.
 *
 * @param dryRun The stderr of the fake `just --dry-run`.
 *
 * @returns The reader's code.
 */
function readLint(dryRun: string) {
  writeFileSync(
    join(dir, "just"),
    `#!/bin/sh\ncase "$1" in\n  --version) echo "just 1.60.0" ;;\n  --dump) cat "${dir}/dump.json" ;;\n  --dry-run) printf '%b' '${dryRun.replaceAll("\n", "\\n")}' >&2 ;;\nesac\n`,
  );
  chmodSync(join(dir, "just"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  try {
    const read = (p: string) => {
      try {
        return readFileSync(p, "utf8");
      } catch {
        return undefined;
      }
    };
    return READERS.get("just")!([{ text: "lint", knowledge: "static" }], dir, read, new Map(), []);
  } finally {
    process.env.PATH = path;
  }
}

test("the just reader gives the commands that just --dry-run lists too", () => {
  assert.deepEqual(readLint("ls\n"), { dir, commands: ["ls"] });
});

test("the just reader declines when just --dry-run lists other commands", () => {
  assert.equal(readLint("rm -r x\n"), undefined);
  assert.equal(readLint(""), undefined);
});
