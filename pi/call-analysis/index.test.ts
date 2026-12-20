import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createAnalyser } from "./index.ts";

const distDir = join(import.meta.dirname, "../dist");
const dir = mkdtempSync(join(tmpdir(), "call-analysis-"));
after(() => rmSync(dir, { recursive: true }));

/** Writes a file with a new mtime, so a reader of its version sees a change. */
let tick = 0;
function write(path: string, text: string) {
  writeFileSync(path, text);
  tick += 5000;
  utimesSync(path, new Date(), new Date(Date.now() + tick));
}

const shell = { shellPath: "/bin/zsh" };
const codes = (a: { unknowns: { code: string }[] }) => a.unknowns.map((u) => u.code);

test("the analyser loads the parsers and the bundled command data from pi/dist", async () => {
  const analyser = await createAnalyser({ distDir, ...shell });
  const a = analyser.analyse("cat a | frob", "/w");
  assert.deepEqual(
    a.effects.map((e) => [e.kind, e.path]),
    [["read", "/w/a"]],
  );
  assert.deepEqual(
    a.unknowns.map((u) => [u.code, u.leaf]),
    [["unknown-command", 1]],
  );
  assert.deepEqual(analyser.userErrors, []);
});

test("a user entry overrides a bundled one; the file is read again when it changes", async () => {
  const userCommandsPath = join(dir, "override.json");
  write(userCommandsPath, JSON.stringify({ frob: {}, cat: null }));
  const analyser = await createAnalyser({ distDir, userCommandsPath, ...shell });
  assert.deepEqual(codes(analyser.analyse("frob", "/w")), []);
  assert.deepEqual(codes(analyser.analyse("cat a", "/w")), ["unknown-command"]);
  write(userCommandsPath, "{}");
  assert.deepEqual(codes(analyser.analyse("frob", "/w")), ["unknown-command"]);
  assert.deepEqual(codes(analyser.analyse("cat a", "/w")), []);
});

test("an invalid user file gives its errors, and the bundled data still load; a missing one is no user data", async () => {
  const userCommandsPath = join(dir, "invalid.json");
  for (const [text, error] of [
    ["{", /invalid\.json: /],
    [JSON.stringify({ cat: { read_only: [{}] } }), /invalid\.json\/cat\/read_only: .*`calls`/],
  ] as const) {
    write(userCommandsPath, text);
    const analyser = await createAnalyser({ distDir, userCommandsPath, ...shell });
    assert.match(analyser.userErrors.join("\n"), error);
    assert.deepEqual(codes(analyser.analyse("cat a", "/w")), []);
  }
  const missing = await createAnalyser({ distDir, userCommandsPath: join(dir, "missing.json"), ...shell });
  assert.deepEqual(missing.userErrors, []);
});

test("under a shell other than zsh, a command is one structure unknown", async () => {
  for (const shellPath of ["/bin/bash", undefined]) {
    const analyser = await createAnalyser({ distDir, ...(shellPath ? { shellPath } : {}) });
    assert.match(analyser.shellMismatch!, shellPath ? /bash/ : /default shell/);
    assert.deepEqual(analyser.analyse("ls", "/w"), { leaves: [], effects: [], unknowns: [{ code: "structure", subject: "ls", detail: analyser.shellMismatch, cwds: ["/w"] }] });
  }
  assert.equal((await createAnalyser({ distDir, ...shell })).shellMismatch, undefined);
});

test("pi's shell prefix is analysed with the command and left out; ranges and leaf indices follow", async () => {
  const analyser = await createAnalyser({ distDir, ...shell, shellPrefix: "frob; echo x > pre" });
  const a = analyser.analyse("cat a | frob", "/w");
  assert.deepEqual(
    a.leaves.map((l) => [l.name, l.range]),
    [
      ["cat", [0, 5]],
      ["frob", [8, 12]],
    ],
  );
  assert.deepEqual(
    a.unknowns.map((u) => [u.code, u.range, u.leaf]),
    [["unknown-command", [8, 12], 1]],
  );
  assert.deepEqual(
    a.effects.map((e) => [e.path, e.leaf]),
    [["/w/a", 0]],
  );
});

test("no file of the call analysis imports from the permission extension", () => {
  const files = readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  const importing = files.filter((f) => /from "(\.\.\/)+permissions\//.test(readFileSync(join(import.meta.dirname, f), "utf8")));
  assert.deepEqual(importing, []);
});
