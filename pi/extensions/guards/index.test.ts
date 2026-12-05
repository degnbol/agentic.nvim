import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";
import { stubPi } from "../../test/stub-pi.ts";
import guards from "./index.ts";

// The ast-grep CLI of the dev dependencies.
process.env.PATH = `${join(import.meta.dirname, "../../node_modules/.bin")}${delimiter}${process.env.PATH}`;

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "guards-")));
const scratch = realpathSync(mkdtempSync("/tmp/guards-"));
after(() => {
  rmSync(tmp, { recursive: true });
  rmSync(scratch, { recursive: true });
});

/** Writes `files` under `dir`, keyed by relative path. */
function put(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

// A rule set in a built-in language: `eval` anywhere, `source` only in a file
// with a bash shebang or a `.bash` name, `rm` outside /tmp, and `exec` with a
// shebang regex that is not valid.
const config = join(tmp, "rules", "sgconfig.yml");
put(join(tmp, "rules"), {
  "sgconfig.yml": "ruleDirs: [rules]\n",
  "rules/no-eval.yml": "id: no-eval\nlanguage: bash\nmessage: eval runs a string as code\nrule: { kind: command, has: { field: name, regex: '^eval$' } }\n",
  "rules/no-source.yml":
    "id: no-source\nlanguage: bash\nmessage: source\nmetadata: { when: { shebang: '\\bbash\\b', files: ['*.bash'] } }\nrule: { kind: command, has: { field: name, regex: '^source$' } }\n",
  "rules/no-rm.yml":
    "id: no-rm\nlanguage: bash\nmessage: rm\nmetadata: { skipPaths: ['/tmp/**', '/private/tmp/**'] }\nrule: { kind: command, has: { field: name, regex: '^rm$' } }\n",
  "rules/bad-when.yml": "id: bad-when\nlanguage: bash\nmessage: exec\nmetadata: { when: { shebang: '(' } }\nrule: { kind: command, has: { field: name, regex: '^exec$' } }\n",
});

const ORIGINAL = [{ type: "text", text: "Successfully wrote the file." }];

/** Returns a stub with the extension loaded under `settings` and a function that emits a `tool_result` for a file. */
function setup(settings: object = { guards: { astGrepConfigs: [config] } }) {
  const stub = stubPi(tmp, settings);
  guards(stub.pi);
  let id = 0;
  async function result(toolName: string, path: string, text: string, extra: object = {}) {
    writeFileSync(path, text);
    return stub.emit("tool_result", { toolName, toolCallId: `c${++id}`, input: { path }, content: ORIGINAL, isError: false, ...extra });
  }
  return { ...stub, result };
}

/** The text that a `tool_result` patch adds after the tool's own content. */
function added(patch: unknown): string {
  const content = (patch as { content?: { text: string }[] } | undefined)?.content ?? ORIGINAL;
  return content
    .slice(ORIGINAL.length)
    .map((c) => c.text)
    .join("\n");
}

describe("guards", () => {
  test("a write reports each rule once per context, with its lines", async () => {
    const s = setup();
    const file = join(tmp, "a.sh");
    assert.match(added(await s.result("write", file, "eval x\ny=1\neval z\n")), /no-eval.*lines 1, 3/);
    assert.equal(added(await s.result("write", file, "eval x\n")), "");
  });

  test("the patch keeps the tool's structured content", async () => {
    const s = setup();
    const structuredContent = { k: 1 };
    const patch = (await s.result("write", join(tmp, "s.sh"), "eval x\n", { structuredContent })) as { structuredContent: unknown; content: unknown[] };
    assert.deepEqual(patch.structuredContent, structuredContent);
    assert.deepEqual(patch.content.slice(0, 1), ORIGINAL);
  });

  test("an edit reports findings on the lines its patch adds only", async () => {
    const s = setup();
    const file = join(tmp, "e.sh");
    const text = "eval x\ny=2\n";
    const patch = ["--- e.sh", "+++ e.sh", "@@ -1,2 +1,2 @@", " eval x", "-y=1", "+y=2", ""].join("\n");
    assert.equal(added(await s.result("edit", file, text, { details: { diff: "", patch } })), "");
    const touching = ["--- e.sh", "+++ e.sh", "@@ -1,2 +1,2 @@", "-x=1", "+eval x", " y=2", ""].join("\n");
    assert.match(added(await s.result("edit", file, text, { details: { diff: "", patch: touching } })), /no-eval/);
  });

  test("a rule with `when` applies to a file that matches its shebang or its file globs", async () => {
    assert.doesNotMatch(added(await setup().result("write", join(tmp, "w1.sh"), "#!/bin/sh\nsource x\n")), /no-source/);
    assert.match(added(await setup().result("write", join(tmp, "w2.sh"), "#!/usr/bin/env bash\nsource x\n")), /no-source.*line 2/);
    assert.match(added(await setup().result("write", join(tmp, "w3.bash"), "source x\n")), /no-source/);
  });

  test("a rule with `skipPaths` skips the files it matches", async () => {
    const s = setup();
    const out = added(await s.result("write", join(scratch, "c.sh"), "rm x\neval y\n"));
    assert.doesNotMatch(out, /no-rm/);
    assert.match(out, /no-eval/);
    assert.match(added(await s.result("write", join(tmp, "c.sh"), "rm x\n")), /no-rm/);
  });

  test("files in a language that no rule targets, and failed calls, get nothing", async () => {
    const s = setup();
    assert.equal(await s.result("write", join(tmp, "a.py"), "eval x\n"), undefined);
    assert.equal(await s.result("write", join(tmp, "f.sh"), "eval x\n", { isError: true }), undefined);
  });

  test("without configs nothing is scanned", async () => {
    const s = setup({});
    (s.pi as { exec: unknown }).exec = async () => assert.fail("scanned");
    assert.equal(await s.result("write", join(tmp, "n.sh"), "eval x\n"), undefined);
  });

  test("a setting that is not a list of paths notifies once", async () => {
    const s = setup({ guards: { astGrepConfigs: "x" } });
    assert.equal(await s.result("write", join(tmp, "p.sh"), "eval x\n"), undefined);
    assert.equal(await s.result("write", join(tmp, "p.sh"), "eval x\n"), undefined);
    assert.equal(s.notes.length, 1);
  });

  test("a rule with a shebang regex that is not valid is skipped with one notification", async () => {
    const s = setup();
    assert.match(added(await s.result("write", join(tmp, "x.sh"), "#!/bin/sh\nexec a\neval b\n")), /no-eval/);
    assert.equal(added(await s.result("write", join(tmp, "x.sh"), "#!/bin/sh\nexec a\n")), "");
    assert.equal(s.notes.length, 1);
    assert.match(s.notes[0], /bad-when/);
  });

  test("a failed scan adds nothing and notifies once", async () => {
    const s = setup();
    (s.pi as { exec: unknown }).exec = async () => ({ stdout: "", stderr: "Error", code: 79, killed: false, truncated: false });
    assert.equal(added(await s.result("write", join(tmp, "g.sh"), "eval x\n")), "");
    assert.equal(added(await s.result("write", join(tmp, "g.sh"), "eval x\n")), "");
    assert.equal(s.notes.length, 1);
  });
});
