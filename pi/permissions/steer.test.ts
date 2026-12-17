import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import bundledCommands from "../call-analysis/commands/commands.json" with { type: "json" };
import { classify } from "../call-analysis/commands/classify.ts";
import { commandsFrom } from "../call-analysis/commands/load.ts";
import { loadPython, loadZsh } from "../call-analysis/shell/parse.ts";
import { nodeFileAccess } from "../call-analysis/shell/readers/index.ts";
import { analyse } from "../call-analysis/shell/walk.ts";
import { type SteerEnv, steerRejection } from "./steer.ts";

const dist = join(import.meta.dirname, "../dist");
const parser = await loadZsh(dist);
const pythonParser = await loadPython(dist);
const commands = commandsFrom(bundledCommands);
const dir = realpathSync(mkdtempSync(join(tmpdir(), "steer-")));
after(() => rmSync(dir, { recursive: true }));
writeFileSync(join(dir, "f"), "x\n");
writeFileSync(join(dir, "g"), "x\n");
symlinkSync(join(dir, "f"), join(dir, "link"));

/**
 * The steer verdict of `src` run in `dir`: `pass`, or the claimed keys with
 * `dir` written as `D`.
 */
function steer(src: string, over: Partial<SteerEnv> & { cwd?: string } = {}): string {
  const analysis = analyse(src, {
    parser,
    classify: (leaf) => classify(leaf, commands),
    cwd: "cwd" in over ? over.cwd : dir,
    fs: nodeFileAccess,
    pythonParser,
  });
  const env: SteerEnv = { editTool: "edit", tmpRoots: [], fs: nodeFileAccess, claimed: new Set(), ...over };
  const result = steerRejection(analysis, env);
  return result ? result.claims.map((k) => k.replaceAll(dir, "D").replace("\0", " ")).join(", ") : "pass";
}

test("a truncating redirect, tee and inline python steer once per target", () => {
  assert.equal(steer("echo x > f"), "file D/f");
  assert.equal(steer("echo x >| f; echo y &> g"), "file D/f, file D/g");
  assert.equal(steer("echo x | tee f g"), "file D/f, file D/g");
  assert.equal(steer(`python3 -c 'open("f", "w").write("x")'`), "file D/f");
  assert.equal(steer("cat > f <<'EOF'\nx\nEOF"), "file D/f");
});

test("in-place editors steer once per session", () => {
  assert.equal(steer("sed -i 's/a/b/' f g"), "inplace");
  assert.equal(steer("perl -pi -e 's/a/b/' *.txt"), "inplace");
  assert.equal(steer("sed -i 's/a/b/' $files"), "inplace");
  assert.equal(steer("sed -i 's/a/b/' f", { claimed: new Set(["inplace"]) }), "pass");
});

test("appends, deletes, new files, temp roots, devices, unknown directories and claimed keys pass", () => {
  assert.equal(steer("echo x >> f"), "pass");
  assert.equal(steer("echo x | tee -a f"), "pass");
  assert.equal(steer("rm f"), "pass");
  assert.equal(steer("echo x > new"), "pass");
  assert.equal(steer("echo x > f", { tmpRoots: [dir] }), "pass");
  assert.equal(steer("sed -i 's/a/b/' f", { tmpRoots: [dir] }), "pass");
  assert.equal(steer("echo x > /dev/stderr"), "pass");
  assert.equal(steer("echo x > f", { cwd: undefined }), "pass");
  assert.equal(steer(`echo x > ${dir}`), "pass");
  assert.equal(steer("echo x > f", { claimed: new Set([`file\0${dir}/f`]) }), "pass");
  assert.equal(steer("echo x | tee $out"), "pass");
});

test("a command that may not write in place passes: a word with no value until it runs may only look like -i", () => {
  for (const src of [`sed -n "\${n}p" f`, `sed 's/a/b/' "$f"`, "awk '{print}' $f", `ruby -e "$x"`]) assert.equal(steer(src), "pass", src);
});

test("a symlink claims the file it points to", () => {
  assert.equal(steer("echo x > link"), "file D/f");
  assert.equal(steer("echo x > link", { claimed: new Set([`file\0${dir}/f`]) }), "pass");
});

test("inline python with a target that is not a literal steers only when it reads a file", () => {
  assert.equal(steer(`python3 -c 'import sys; open(sys.argv[1], "w")'`), "pass");
  assert.equal(steer(`python3 -c 'import sys; t = open("f").read(); open(sys.argv[1], "w")'`), "python");
});

test("with no active edit tool nothing is steered", () => {
  assert.equal(steer("echo x > f", { editTool: undefined }), "pass");
  assert.equal(steer("sed -i 's/a/b/' f", { editTool: undefined }), "pass");
});

test("other writes of a command's data are not steered: a formatter, yq -i, a typst compile output", () => {
  for (const src of ["black f", "prettier --write f", "yq -i .a=1 f", "typst compile a.typ f", "sort -o f g", "git log --output=f"]) assert.equal(steer(src), "pass", src);
});

test("the cause names the active edit tool and the paths", () => {
  const analysis = analyse("echo x > f", { parser, classify: (leaf) => classify(leaf, commands), cwd: dir, fs: nodeFileAccess });
  const result = steerRejection(analysis, { editTool: "patch", tmpRoots: [], fs: nodeFileAccess, claimed: new Set() });
  assert.equal(result?.cause.code, "steer");
  assert.equal(result?.cause.subject, `${dir}/f`);
  assert.match(result?.cause.text ?? "", /^prefer the patch tool for editing existing files; retry/);
  assert.deepEqual(result?.cause.range, [7, 10]);
});
