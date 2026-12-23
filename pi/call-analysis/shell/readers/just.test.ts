import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { JUST_MAJOR_MINOR, justMajorMinor, recipeCommands } from "./just.ts";

test("justMajorMinor gives MAJOR.MINOR of a release only", () => {
  assert.equal(justMajorMinor("just 1.60.0\n"), "1.60");
  assert.equal(justMajorMinor("just 1.60.12"), "1.60");
  assert.equal(justMajorMinor("just 1.60.0-rc1\n"), undefined);
  assert.equal(justMajorMinor("error: unknown\n"), undefined);
});

const hostJust = spawnSync("just", ["--version"], { encoding: "utf8" });

test("the just on PATH is of the modelled MAJOR.MINOR", { skip: hostJust.error !== undefined && "no just on PATH" }, () => {
  const version = hostJust.stdout.trim();
  assert.equal(
    justMajorMinor(hostJust.stdout),
    JUST_MAJOR_MINOR,
    `${version} is on PATH; the just reader models just ${JUST_MAJOR_MINOR}.x and declines every justfile of another just. Check the just changelog against just.ts, then set JUST_MAJOR_MINOR.`,
  );
});

// `just --dump --dump-format json` (just 1.60.0) of:
//
//     x := "hi"
//     y := x + "/" + 'q'
//
//     [default]
//     a: b && b c
//         echo a {{x}} {{y}}
//
//     b: c
//         echo b
//
//     c:
//         echo c
//
//     d: c && a
//         echo d
//
//     # documented
//     [private]
//     [group('g')]
//     [no-exit-message]
//     lines:
//         -@echo one \
//           two \
//         {{"three"}} four
//         @-echo {{{{lit}} {{ x + "!" }}
//
//         {{""}}
//         # comment
//
//     alias l := lines
//
//     shebang:
//         #!/bin/sh
//         echo sh
//
//     params arg:
//         echo {{arg}}
//
//     [confirm]
//     confirmed:
//         echo confirmed
//
//     dep-args: (params "1")
//         echo dep-args
//
//     fn-call:
//         echo {{shell('ls')}}
//
//     joined:
//         echo {{x / "sub"}}
//
//     uses-shebang: shebang
//         echo uses
const MAIN = String.raw`{"assignments":{"x":{"eager":false,"export":false,"name":"x","private":false,"value":"hi"},"y":{"eager":false,"export":false,"name":"y","private":false,"value":["concatenate",["variable","x"],["concatenate","/","q"]]}},"first":"a","doc":null,"groups":[],"module_path":"","modules":{},"aliases":{"l":{"attributes":[],"name":"l","target":"lines"}},"recipes":{"a":{"attributes":["default"],"body":[["echo a ",[["variable","x"]]," ",[["variable","y"]]]],"dependencies":[{"arguments":[],"recipe":"b","star":null},{"arguments":[],"recipe":"b","star":null},{"arguments":[],"recipe":"c","star":null}],"doc":null,"name":"a","parameters":[],"priors":1,"private":false,"quiet":false,"namepath":"a","shebang":false},"b":{"attributes":[],"body":[["echo b"]],"dependencies":[{"arguments":[],"recipe":"c","star":null}],"doc":null,"name":"b","parameters":[],"priors":1,"private":false,"quiet":false,"namepath":"b","shebang":false},"c":{"attributes":[],"body":[["echo c"]],"dependencies":[],"doc":null,"name":"c","parameters":[],"priors":0,"private":false,"quiet":false,"namepath":"c","shebang":false},"confirmed":{"attributes":[{"confirm":null}],"body":[["echo confirmed"]],"dependencies":[],"doc":null,"name":"confirmed","parameters":[],"priors":0,"private":false,"quiet":false,"namepath":"confirmed","shebang":false},"d":{"attributes":[],"body":[["echo d"]],"dependencies":[{"arguments":[],"recipe":"c","star":null},{"arguments":[],"recipe":"a","star":null}],"doc":null,"name":"d","parameters":[],"priors":1,"private":false,"quiet":false,"namepath":"d","shebang":false},"dep-args":{"attributes":[],"body":[["echo dep-args"]],"dependencies":[{"arguments":["1"],"recipe":"params","star":null}],"doc":null,"name":"dep-args","parameters":[],"priors":1,"private":false,"quiet":false,"namepath":"dep-args","shebang":false},"fn-call":{"attributes":[],"body":[["echo ",[["call","shell","ls"]]]],"dependencies":[],"doc":null,"name":"fn-call","parameters":[],"priors":0,"private":false,"quiet":false,"namepath":"fn-call","shebang":false},"joined":{"attributes":[],"body":[["echo ",[["join",["variable","x"],"sub"]]]],"dependencies":[],"doc":null,"name":"joined","parameters":[],"priors":0,"private":false,"quiet":false,"namepath":"joined","shebang":false},"lines":{"attributes":[{"group":"g"},"no-exit-message","private"],"body":[["-@echo one \\"],["  two \\"],[["three"]," four"],["@-echo {{{{lit}} ",[["concatenate",["variable","x"],"!"]]],[],[[""]],["# comment"]],"dependencies":[],"doc":"documented","name":"lines","parameters":[],"priors":0,"private":true,"quiet":false,"namepath":"lines","shebang":false},"params":{"attributes":[],"body":[["echo ",[["variable","arg"]]]],"dependencies":[],"doc":null,"name":"params","parameters":[{"default":null,"export":false,"flag":false,"help":null,"kind":"singular","long":null,"max":null,"min":null,"multiple":false,"name":"arg","pattern":null,"short":null,"value":null}],"priors":0,"private":false,"quiet":false,"namepath":"params","shebang":false},"shebang":{"attributes":[],"body":[["#!/bin/sh"],["echo sh"]],"dependencies":[],"doc":null,"name":"shebang","parameters":[],"priors":0,"private":false,"quiet":false,"namepath":"shebang","shebang":true},"uses-shebang":{"attributes":[],"body":[["echo uses"]],"dependencies":[{"arguments":[],"recipe":"shebang","star":null}],"doc":null,"name":"uses-shebang","parameters":[],"priors":1,"private":false,"quiet":false,"namepath":"uses-shebang","shebang":false}},"settings":{"allow_duplicate_recipes":false,"allow_duplicate_variables":false,"default_list":false,"default_script":false,"dotenv_command":[],"dotenv_filename":null,"dotenv_load":false,"dotenv_override":false,"dotenv_path":null,"dotenv_required":false,"dry_run":"all","export":false,"fallback":false,"guards":false,"ignore_comments":false,"indentation":null,"lazy":false,"lists":false,"no_cd":false,"no_exit_message":false,"positional_arguments":false,"quiet":false,"shell":null,"tempdir":null,"unstable":false,"windows_powershell":false,"windows_shell":null,"working_directory":null},"source":"/private/tmp/jr/fx/main/justfile","unexports":[],"warnings":[]}`;

type Dump = Record<string, unknown> & { recipes: Record<string, Record<string, unknown>> };

/** A fresh decoded MAIN. */
const main = (): Dump => JSON.parse(MAIN);

/**
 * MAIN with top-level fields replaced by fragments of other real dumps.
 *
 * @param fields The JSON of each replaced field.
 *
 * @returns The decoded dump.
 */
function mainWith(fields: Record<string, string>): Dump {
  const dump = main();
  for (const [key, json] of Object.entries(fields)) dump[key] = JSON.parse(json);
  return dump;
}

// Expected commands below are `just --dry-run` output for the same names.
const A = ["echo c", "echo b", "echo a hi hi/q", "echo c", "echo b"];

test("recipeCommands runs the first recipe when no recipe is named", () => {
  assert.deepEqual(recipeCommands(main(), []), A);
});

test("recipeCommands runs a named recipe with its dependencies around the body", () => {
  assert.deepEqual(recipeCommands(main(), ["a"]), A);
});

test("recipeCommands runs a recipe once, unless only a subsequent ran it", () => {
  const dump = main();
  assert.deepEqual(recipeCommands(dump, ["a", "a"]), A);
  assert.deepEqual(recipeCommands(dump, ["b", "a"]), A);
  assert.deepEqual(recipeCommands(dump, ["c", "d", "a"]), [
    "echo c",
    "echo d",
    "echo c",
    "echo b",
    "echo a hi hi/q",
    "echo c",
    "echo b",
    "echo b",
    "echo a hi hi/q",
    "echo c",
    "echo b",
  ]);
});

test("recipeCommands joins continuations, strips sigils and skips empty lines", () => {
  assert.deepEqual(recipeCommands(main(), ["lines"]), ["echo one two three four", "echo {{lit}} hi!", "# comment"]);
});

test("recipeCommands resolves an alias", () => {
  assert.deepEqual(recipeCommands(main(), ["l"]), recipeCommands(main(), ["lines"]));
});

test("recipeCommands declines an unknown recipe name", () => {
  for (const name of ["nope", "x=1", "constructor", "__proto__"]) assert.equal(recipeCommands(main(), [name]), undefined, name);
});

test("recipeCommands declines a shebang recipe, also as a dependency", () => {
  assert.equal(recipeCommands(main(), ["shebang"]), undefined);
  assert.equal(recipeCommands(main(), ["uses-shebang"]), undefined);
});

test("recipeCommands declines parameters and dependency arguments", () => {
  assert.equal(recipeCommands(main(), ["params"]), undefined);
  assert.equal(recipeCommands(main(), ["dep-args"]), undefined);
});

test("recipeCommands declines an attribute that may change what runs", () => {
  assert.equal(recipeCommands(main(), ["confirmed"]), undefined);
});

test("recipeCommands declines a function call or path join in a body", () => {
  assert.equal(recipeCommands(main(), ["fn-call"]), undefined);
  assert.equal(recipeCommands(main(), ["joined"]), undefined);
});

test("recipeCommands declines an assignment that is not a literal", () => {
  // z := `echo hi`
  const backtick = mainWith({
    assignments: '{"z":{"eager":false,"export":false,"name":"z","private":false,"value":["evaluate","echo hi"]}}',
  });
  // x := env("HOME")
  const call = mainWith({
    assignments: '{"x":{"eager":false,"export":false,"name":"x","private":false,"value":["call","env","HOME"]}}',
  });
  // x := y; y := x
  const cycle = mainWith({
    assignments:
      '{"x":{"eager":false,"export":false,"name":"x","private":false,"value":["variable","y"]},"y":{"eager":false,"export":false,"name":"y","private":false,"value":["variable","x"]}}',
  });
  assert.equal(recipeCommands(backtick, ["c"]), undefined);
  assert.equal(recipeCommands(call, ["c"]), undefined);
  assert.equal(recipeCommands(cycle, ["c"]), undefined);
});

test("recipeCommands evaluates a deep chain of assignments in linear time", () => {
  // a0 := ""; a1 := a0 + a0; ...; a59 := a58 + a58
  const assignments: Record<string, unknown> = { a0: { export: false, value: "" } };
  for (let i = 1; i < 60; i++) {
    assignments[`a${i}`] = { export: false, value: ["concatenate", ["variable", `a${i - 1}`], ["variable", `a${i - 1}`]] };
  }
  assert.deepEqual(recipeCommands({ ...main(), assignments }, ["c"]), ["echo c"]);
});

test("recipeCommands declines an exported assignment", () => {
  // export x := "hi"
  const dump = mainWith({ assignments: '{"x":{"eager":false,"export":true,"name":"x","private":false,"value":"hi"}}' });
  assert.equal(recipeCommands(dump, ["c"]), undefined);
});

test("recipeCommands declines a setting that is not at its default", () => {
  // set quiet
  const dump = mainWith({
    settings:
      '{"allow_duplicate_recipes":false,"allow_duplicate_variables":false,"default_list":false,"default_script":false,"dotenv_command":[],"dotenv_filename":null,"dotenv_load":false,"dotenv_override":false,"dotenv_path":null,"dotenv_required":false,"dry_run":"all","export":false,"fallback":false,"guards":false,"ignore_comments":false,"indentation":null,"lazy":false,"lists":false,"no_cd":false,"no_exit_message":false,"positional_arguments":false,"quiet":true,"shell":null,"tempdir":null,"unstable":false,"windows_powershell":false,"windows_shell":null,"working_directory":null}',
  });
  assert.equal(recipeCommands(dump, ["c"]), undefined);
  // set dry-run := "recipes"
  const dryRun = main();
  (dryRun.settings as Record<string, unknown>).dry_run = "recipes";
  assert.equal(recipeCommands(dryRun, ["c"]), undefined);
});

test("recipeCommands declines modules and unexports", () => {
  // mod sub
  const module = mainWith({
    modules:
      '{"sub":{"assignments":{},"first":"b","doc":null,"groups":[],"module_path":"sub","modules":{},"aliases":{},"recipes":{"b":{"attributes":[],"body":[["echo b"]],"dependencies":[],"doc":null,"name":"b","parameters":[],"priors":0,"private":false,"quiet":false,"namepath":"sub::b","shebang":false}},"settings":{},"source":"/private/tmp/jr/fx/module/sub.just","unexports":[],"warnings":[]}}',
  });
  // unexport FOO
  const unexport = mainWith({ unexports: '["FOO"]' });
  assert.equal(recipeCommands(module, ["c"]), undefined);
  assert.equal(recipeCommands(unexport, ["c"]), undefined);
});

test("recipeCommands declines no names when the justfile has no recipes", () => {
  const absent = main();
  delete absent.first;
  const nulled = main();
  nulled.first = null;
  assert.equal(recipeCommands(absent, []), undefined);
  assert.equal(recipeCommands(nulled, []), undefined);
});

test("recipeCommands declines a field it does not know", () => {
  const recipeField = main();
  recipeField.recipes.c!.parallel = true;
  const topField = main();
  topField.overrides = { x: "rm" };
  assert.equal(recipeCommands(recipeField, ["c"]), undefined);
  assert.equal(recipeCommands(topField, ["c"]), undefined);
});

test("recipeCommands declines a value that is not a dump", () => {
  for (const dump of [null, "x", [], {}]) assert.equal(recipeCommands(dump, ["c"]), undefined);
});
