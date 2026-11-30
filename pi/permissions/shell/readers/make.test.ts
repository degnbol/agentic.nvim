import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { builtinPatterns, type PatternRule, recipeCommands } from "./make.ts";

const BUILTINS: PatternRule[] = [
  { target: "%.o", prerequisites: ["%.c"], terminal: false },
  { target: "%", prerequisites: ["%.c"], terminal: false },
  { target: "%", prerequisites: ["%.o"], terminal: false },
  { target: "%", prerequisites: ["s.%"], terminal: true },
];

/** A stand-in for the shell's safe variable names: one uppercase letter, a lowercase name, or `TERM`. */
const isSafeName = (name: string) => /^(?:[A-Z]|_*[a-z].*)$/.test(name) || name === "TERM";

const filesExist = (files: readonly string[]) => (path: string) => files.includes(path);

/** The recipe commands of `lines` for `targets`, with `files` the files that exist. */
function run(lines: string[], targets: string[] = [], files: string[] = []): string[] | undefined {
  return recipeCommands(`${lines.join("\n")}\n`, targets, BUILTINS, filesExist(files), "Makefile", isSafeName);
}

describe("recipeCommands", () => {
  test("runs the first target's recipe by default", () => {
    assert.deepEqual(run(["all:", "\techo hi", "other:", "\techo no"]), ["echo hi"]);
  });

  test("skips .PHONY when it chooses the default goal", () => {
    assert.deepEqual(run([".PHONY: all", "all:", "\techo all"]), ["echo all"]);
  });

  test("uses .DEFAULT_GOAL when assigned", () => {
    assert.deepEqual(run([".DEFAULT_GOAL := b", "a:", "\techo a", "b:", "\techo b"]), ["echo b"]);
  });

  test("runs operand targets in order", () => {
    assert.deepEqual(run(["a:", "\techo a", "b:", "\techo b"], ["b", "a"]), ["echo b", "echo a"]);
  });

  test("runs prerequisites first, each target once", () => {
    assert.deepEqual(run(["all: b a", "\techo all", "a: b", "\techo a", "b:", "\techo b"]), ["echo b", "echo a", "echo all"]);
  });

  test("keeps one command per recipe line and strips @ and -", () => {
    assert.deepEqual(
      run(["# make comment", "all:", "\t@echo one", "", "# between recipe lines", "\t-@rm x", "\techo three # shell comment"]),
      ["echo one", "rm x", "echo three # shell comment"],
    );
  });

  test("keeps a recipe continuation as one command", () => {
    assert.deepEqual(run(["all:", "\tfor f in a; do \\", "\t  echo $$f; \\", "\tdone"]), ["for f in a; do \\\n  echo $f; \\\ndone"]);
  });

  test("joins assignment continuations with one space", () => {
    assert.deepEqual(run(["V = a   \\", "    b\\", "c", "all:", "\techo $(V)"]), ["echo a b c"]);
  });

  test("expands each reference form and $$", () => {
    assert.deepEqual(run(["V = x", "all:", "\techo $(V) ${V} $V $$HOME"]), ["echo x x x $HOME"]);
  });

  test("expands = late and := at assignment", () => {
    assert.deepEqual(run(["b = 1", "r = $(b)", "s := $(b)", "b = 2", "all:", "\techo $(r) $(s)"]), ["echo 2 1"]);
  });

  test("appends with += by the variable's flavour", () => {
    assert.deepEqual(run(["b = 1", "r = $(b)", "r += 2", "s := 2", "s += $(b)", "b = 2", "all:", "\techo $(r) | $(s)"]), ["echo 2 2 | 2 1"]);
  });

  test("reads \\# as a literal # and keeps a value's trailing space", () => {
    assert.deepEqual(run(["V = a\\#b # comment", "all:", "\techo [$(V)]"]), ["echo [a#b ]"]);
  });

  test("halves a backslash run before #, and an even run leaves the # to start a comment", () => {
    // GNU make 3.81 `make -n` gives `echo [x\]` and `echo [x\#y]`.
    assert.deepEqual(run(["V = x\\\\# ; rm x '", "all:", "\techo [$(V)]"]), ["echo [x\\]"]);
    assert.deepEqual(run(["V = x\\\\\\#y", "all:", "\techo [$(V)]"]), ["echo [x\\#y]"]);
  });

  test("expands automatic variables over merged prerequisites", () => {
    assert.deepEqual(run(["all: a", "all: b c", "\tcc -o $@ $^", "all: a d", ".PHONY: a b c d"]), ["cc -o all b c a d"]);
    assert.deepEqual(run(["all: b a b", "\tcp $< $@", ".PHONY: a b"]), ["cp b all"]);
  });

  test("expands automatic variables inside a recursive variable", () => {
    assert.deepEqual(run(["cmd = cc -o $@", "all:", "\t$(cmd)"]), ["cc -o all"]);
  });

  test("strips prefixes that come from expansion", () => {
    assert.deepEqual(run(["q = @", "all:", "\t$(q)echo hi"]), ["echo hi"]);
  });

  test("drops a recipe line that expands to nothing", () => {
    assert.deepEqual(run(["e =", "all:", "\t$(e)", "\techo b"]), ["echo b"]);
  });

  test("applies target-specific variables to the target and its prerequisites", () => {
    assert.deepEqual(run(["g = 1", "all: g += t", "all: v := s", "all: dep", "\techo all $(g) $(v)", "dep:", "\techo dep $(g)", "g = 2"]), [
      "echo dep 2 t",
      "echo all 2 t s",
    ]);
  });

  test("expands a target-specific += late, over a simple base", () => {
    assert.deepEqual(run(["s := s", "all: s += $(x)", "x = 1", "all:", "\techo $(s)", "x = 2"]), ["echo s 2"]);
  });

  test("keeps a $ in a simple base literal under a target-specific +=", () => {
    assert.deepEqual(run(["s := $$x", "all: s += y", "all:", "\techo $(s)"]), ["echo $x y"]);
  });

  test("accepts an existing prerequisite that no rule builds", () => {
    assert.deepEqual(run(["all: in.txt", "\tcat $<"], [], ["in.txt"]), ["cat in.txt"]);
  });

  test("accepts a recipe-less rule target that no built-in rule can build", () => {
    assert.deepEqual(run(["all: b", "b:", "\techo b"]), ["echo b"]);
  });

  test("expands an unused variable with automatic variables", () => {
    assert.deepEqual(run(["cmd = cc -o $@", "all:", "\tls"]), ["ls"]);
  });

  test("strips leading ./ from goals, targets and prerequisites", () => {
    const lines = [".PHONY: build", "build: ./dep", "\techo build $^", ".//./dep:", "\techo dep"];
    assert.deepEqual(run(lines, [".//./build"], ["build"]), ["echo dep", "echo build dep"]);
  });

  test("reads ./Makefile as the makefile", () => {
    assert.equal(run(["all:", "\techo", "./Makefile:", "\tgen"]), undefined);
  });

  test("does not chain a match-anything rule into an intermediate", () => {
    // w <- %: %.o <- w.o; %: %.c may not build the intermediate w.o
    assert.deepEqual(run(["all: w", "\techo all"], [], ["w.o.c", "w"]), ["echo all"]);
  });

  test("matches built-in patterns against the file name part", () => {
    assert.equal(run(["all: sub/q.o"], [], ["sub/q.c"]), undefined);
  });

  test("substitutes the first % of a prerequisite pattern, and adds the directory only to a pattern", () => {
    const rules: PatternRule[] = [
      { target: "%.o", prerequisites: ["%.%"], terminal: true },
      { target: "%.p", prerequisites: ["fixed"], terminal: true },
    ];
    const commands = (files: string[], goal: string) => recipeCommands(`${goal}:\n`, [], rules, filesExist(files), "Makefile", isSafeName);
    assert.equal(commands(["sub/q.%", "sub/q.o"], "sub/q.o"), undefined);
    assert.deepEqual(commands(["sub/q.q", "sub/q.o"], "sub/q.o"), []);
    assert.equal(commands(["fixed", "sub/q.p"], "sub/q.p"), undefined);
    assert.deepEqual(commands(["sub/fixed", "sub/q.p"], "sub/q.p"), []);
  });

  describe("declines", () => {
    const cases: Record<string, string[]> = {
      "?=": ["v ?= x", "all:", "\techo $(v)"],
      "+= without an earlier assignment": ["v += x", "all:", "\techo $(v)"],
      "::=": ["v ::= x", "all:", "\techo $(v)"],
      "!=": ["v != date", "all:", "\techo $(v)"],
      "$(shell)": ["all:", "\techo $(shell date)"],
      "$(wildcard)": ["v = $(wildcard *.c)", "all:", "\techo $(v)"],
      "a substitution reference": ["v = a", "all:", "\techo $(v:a=b)"],
      "a computed name": ["v = a", "a = b", "all:", "\techo $($(v))"],
      include: ["include other.mk", "all:", "\techo"],
      "-include": ["-include other.mk", "all:", "\techo"],
      sinclude: ["sinclude other.mk", "all:", "\techo"],
      load: ["load ext.so", "all:", "\techo"],
      ifeq: ["ifeq (a,a)", "all:", "\techo", "endif"],
      ifdef: ["ifdef v", "all:", "\techo", "else", "endif"],
      define: ["define v", "x", "endef", "all:", "\techo"],
      export: ["export v = x", "all:", "\techo"],
      "bare export": ["export", "all:", "\techo"],
      unexport: ["unexport v", "all:", "\techo"],
      override: ["override v = x", "all:", "\techo"],
      vpath: ["vpath %.c src", "all:", "\techo"],
      "$(MAKE)": ["all:", "\t$(MAKE) -C sub"],
      "${MAKE}": ["all:", "\t${MAKE} -C sub"],
      "a + prefix": ["all:", "\t+echo hi"],
      "a + prefix after @": ["all:", "\t@+echo hi"],
      "a + prefix from expansion": ["p = +", "all:", "\t$(p)echo hi"],
      "a pattern rule": ["%.o: %.c", "\tcc $<"],
      "a special target": [".ONESHELL:", "all:", "\techo"],
      "a double-colon rule": ["all::", "\techo"],
      "a static pattern rule": ["a.o: %.o: %.c", "\tcc"],
      "an inline recipe": ["all: ; echo hi"],
      "an order-only prerequisite": ["all: | b", "\techo", "b:"],
      "a wildcard prerequisite": ["all: *.c", "\techo"],
      "a -l prerequisite": ["all: -lm", "\techo"],
      "an archive member": ["lib.a(m.o): m.o", "\tar r $@ $<"],
      "grouped targets": ["a b &: c", "\techo", "c:"],
      "grouped targets with a space before the colon": ["a b & : c", "\techo", "c:"],
      "an unassigned variable": ["all:", "\techo $(HOME)"],
      "an unassigned variable in :=": ["v := $(u)", "all:", "\techo"],
      "a variable assigned only later, in :=": ["v := $(u)", "u = 1", "all:", "\techo $(v)"],
      "an automatic variable outside a recipe": ["v := $@", "all:", "\techo"],
      "an unterminated reference": ["all:", "\techo $(v"],
      "a trailing $": ["all:", "\techo $"],
      "a recursive cycle": ["a = $(b)", "b = $(a)", "all:", "\techo $(a)"],
      SHELL: ["SHELL = /bin/bash", "all:", "\techo"],
      ".SHELLFLAGS": [".SHELLFLAGS = -ec", "all:", "\techo"],
      MAKEFLAGS: ["MAKEFLAGS += -j", "all:", "\techo"],
      ".RECIPEPREFIX": [".RECIPEPREFIX = >", "all:", "\techo"],
      PATH: ["PATH = /tmp", "all:", "\techo"],
      CC: ["CC = gcc", "all:", "\t$(CC)"],
      "a target-specific SHELL": ["all: SHELL = /bin/bash", "all:", "\techo"],
      "a rule for the makefile": ["all:", "\techo", "Makefile: gen", "\tgen"],
      "two recipes for one target": ["all:", "\techo 1", "all:", "\techo 2"],
      "a missing prerequisite without a rule": ["all: missing", "\techo"],
      "a dependency cycle": ["all: a", "\techo all", "a: all", "\techo a"],
      "a multi-word .DEFAULT_GOAL": [".DEFAULT_GOAL = a b", "a:", "\techo a", "b:", "\techo b"],
      "a recipe line before any rule": ["\techo", "all:", "\techo"],
      "a recipe line after an assignment": ["all:", "\techo", "v = 1", "\techo after"],
      "a target-specific += with no global value": ["all: dep", "\techo", "dep: v += x", "dep:", "\techo $(v)"],
      "an unrecognised line": ["all:", "\techo", "garbage"],
      "no target": ["v = 1"],
      "a trailing continuation": ["v = a \\"],
      // make expands an exported variable (one inherited from the
      // environment) for each recipe it runs, used or not.
      "an unused function call": ["TERM = $(shell touch pwned)", "lint:", "\tls"],
      "an unused unassigned reference": ["v = $(u)", "all:", "\tls"],
      "an unused cycle": ["a = $(b)", "b = $(a)", "all:", "\tls"],
      "an unused target-specific function call": ["all: v = $(shell touch pwned)", "all:", "\tls"],
      "an unused inherited target-specific function call": ["all: dep", "all: v = $(shell touch pwned)", "dep:", "\tls"],
    };
    for (const [name, lines] of Object.entries(cases)) {
      test(name, () => {
        assert.equal(run(lines), undefined);
      });
    }

    test("a target-specific += reached without the parent that sets it", () => {
      assert.equal(run(["all: dep", "all: v = 1", "dep: v += x", "all:", "\techo", "dep:", "\techo $(v)"], ["dep"]), undefined);
    });

    test("an operand that assigns a variable", () => {
      assert.equal(run(["all:", "\techo"], ["v=1"]), undefined);
    });

    test("a recipe-less target that a built-in rule builds from a file", () => {
      assert.equal(run(["all: foo.o"], [], ["foo.c"]), undefined);
    });

    test("a target that a built-in chain builds", () => {
      // prog <- %: %.o <- prog.o (intermediate) <- %.o: %.c <- prog.c
      const chain = [BUILTINS[0]!, BUILTINS[2]!];
      assert.equal(recipeCommands("all: prog\n", [], chain, filesExist(["prog.c", "prog"]), "Makefile", isSafeName), undefined);
    });

    test("a target that a built-in rule builds from a mentioned file", () => {
      assert.equal(run(["all: foo", "foo.c:", ".PHONY: all"]), undefined);
    });

    test("a target that a terminal built-in rule builds", () => {
      assert.equal(run(["all: v"], [], ["s.v", "v"]), undefined);
    });

    test("a makefile that a built-in rule can remake", () => {
      assert.equal(run(["all:", "\techo"], [], ["Makefile.c"]), undefined);
    });

    test("an assignment whose name isSafeName rejects", () => {
      const commands = recipeCommands("v = 1\nall:\n\techo\n", [], BUILTINS, filesExist([]), "Makefile", () => false);
      assert.equal(commands, undefined);
    });
  });
});

describe("builtinPatterns", () => {
  const dump = [
    "# Variables",
    "",
    "# default",
    "COMPILE.c = $(CC) $(CFLAGS) -c",
    "# makefile",
    "MAKEFILE_LIST := ",
    "# environment",
    "PATH = /usr/bin:/bin",
    "",
    "# Implicit Rules",
    "",
    "%.o:",
    "",
    "%.o: %.c",
    "#  commands to execute (built-in):",
    "\t$(COMPILE.c) $(OUTPUT_OPTION) $<",
    "",
    "%.c: %.w %.ch",
    "#  commands to execute (built-in):",
    "\t$(CTANGLE) $^ $@",
    "",
    "%:: s.%",
    "#  commands to execute (built-in):",
    "\t$(GET) $<",
    "",
    "# 4 implicit rules, 1 (25.0%) terminal.",
    "",
    "# Files",
    "",
    "# Not a target:",
    ".SUFFIXES: .o .c .y .tab.c",
    "",
    "# Not a target:",
    "/dev/null:",
    "#  Implicit rule search has not been done.",
    "",
    "# Not a target:",
    ".c.o:",
    "#  commands to execute (built-in):",
    "\t$(COMPILE.c) $(OUTPUT_OPTION) $<",
    "",
    "# Not a target:",
    ".y.tab.c:",
    "#  commands to execute (built-in):",
    "\t$(YACC.y) $<",
    "",
    "# Not a target:",
    ".y:",
    "#  commands to execute (built-in):",
    "\t$(YACC.y) $<",
    "",
    "# Not a target:",
    ".o.c:",
    "",
  ].join("\n");

  test("reads pattern rules with a recipe and suffix rules", () => {
    assert.deepEqual(builtinPatterns(dump), [
      { target: "%.o", prerequisites: ["%.c"], terminal: false },
      { target: "%.c", prerequisites: ["%.w", "%.ch"], terminal: false },
      { target: "%", prerequisites: ["s.%"], terminal: true },
      { target: "%.tab.c", prerequisites: ["%.y"], terminal: false },
      { target: "%", prerequisites: ["%.y"], terminal: false },
    ]);
  });
});
