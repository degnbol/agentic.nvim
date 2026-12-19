# Shell command parsing — walk and matcher internals

Read before changing `pi/call-analysis/shell/` or `commands/match.ts`. The
docstrings at each function are the detail; this file is the map.

## Parse: fail closed (`shell/parse.ts`)

`parse` gives an `unparsed` unknown (`redirect` for a glued redirect) for
a tree that may not match what zsh runs: a parse that
passes `PARSE_TIMEOUT_MS` (the grammar can hang; `progressCallback` stops
it), any error or missing node, a redirect glued to a glob or brace
(`isGluedRedirect`: `ls >x*` reads as one word), a backtick substitution the
tree does not show (`hiddenBacktick`), a line continuation inside a word
(`continuationInWord`), and an expansion that runs code or assigns a
parameter (`hasSideEffect`: `${(e)x}`, glob qualifiers that run code,
`${x::=y}`, arithmetic that reads a value). Arithmetic that reads a
variable fails because zsh evaluates the value as arithmetic, and a
subscript in it runs its command substitutions (`n='y[$(cmd)]'; $((n))`).

## Words: the delivered word (`shell/words.ts`)

`deliver` gives a word as the command gets it, with its knowledge:

- `static` — the text is the delivered word: quote removal, `\x` in an
  unquoted word, the double-quote escapes, ANSI-C `$'…'` decoded
  (`ansiCText`; an unknown escape or a NUL fails the word). A `$name` or
  unquoted concatenation bound to known literals (`knownValue`,
  `resolvedConcatenation`) is static. Static arithmetic keeps its source
  text: its value is an integer, never a flag or path.
- `single` — no value until it runs, but always one word that does not
  start with `-`: a double-quoted word whose only expansions are
  `$x`/`${x}` and whose text before the first one is non-empty and does not
  start with `-`.
- `dynamic` — anything else: unbound variables, globs, substitution output,
  `~name`/`=cmd` at the start of an unquoted word.

A dynamic word may match anything for an effect's `when` and in some
parse of any pattern (`patternHolds`), and nothing for `calls`, so it can
only add effects and unknowns.

## Known variables

`isSafeLiteral` is the one test for a value that may stand for `$name`: it
splits into exactly that word. A sequence threads its known variables left
to right (`Scope.env`, `updateEnv`). `bindings` collects the names a
statement may rebind; a statement whose rebinding it cannot enumerate
(namespace-mutating builtins, declarations, dynamic names) clears the
whole environment. Bindings inside a subshell or substitution do not leak
out. `isSafeVarName` is the one predicate for a name a binding may take.

## Walk (`shell/walk.ts`)

`analyse` builds a `Walker` per source (the command, a `-c` body, a wrapped
command, `find -exec` actions, code read from a file). Each source is a
`Frame` with a `Place` that maps its nodes into the top-level command, so
every unknown's range is in the command text. A modelling word (xargs's
`XARGS_STDIN`) maps to the host's range, never wider.

- **Unknown by default.** Every node type the walk does not handle is a
  `structure` unknown. Loops, `if`, `case`, pipelines, subshells, brace
  groups and background statements recurse; every command in them is
  classified. A background statement (`&`) that may change files is also a
  `background` unknown.
- **Substitutions** (`$(…)`, backticks, `<(…)`) are walked where they run,
  in arguments, tests, case values, assignments, for lists and heredocs;
  their output is a dynamic word. A process substitution is a static
  `/dev/fd` path.
- **Command names** — a dynamic name is a `dynamic` unknown. `stripCommandPath` removes
  only a system bin directory (`/usr/bin/git` is `git`).
- **Code-taking builtins** — `eval` with static arguments is walked in
  the current scope (`innerSource`), `source`/`.` by their reader. One that
  is not walked is a `code-builtin` unknown. So are builtins whose arguments are
  evaluated as arithmetic and read a value (`builtinArgsReadValue`), and
  builtins that bind a name `isSafeVarName` rejects (`builtinBindTargets`).
- **Functions** — a definition with a clean body (no unknown but
  `background`) records its name and the body's effects in the sequence's
  `funcs`; a later call records those effects at its own range, relative
  targets resolved against its cwds, with no leaf index. A definition with
  an unsafe body adds the name to `shadowed`, and every call of it is a
  `code-builtin` unknown in any scope or order. An anonymous function runs at once and is walked
  as its body; a hook name zsh calls without a call site is a `structure` unknown
  (`runsWithoutCall`).
- **Wrappers and `-c`** — `innerSource` slices the inner command of an
  exec wrapper (`EXEC_WRAPPERS`: `timeout`, `time`, `stdbuf`, bare
  `command`, `xargs`) or a shell's `-c` body (`shellCodeIndex`) and walks it
  as its own source, up to `NESTED_MAX_DEPTH`. `VISIBLE_WRAPPERS` adds the
  launchers with other effects (`sudo`, `env`, `nohup`, `uv run`, …) only
  for the reported leaves (`WalkLeaf.shows`), not for classification. `xargs` appends the
  dynamic stdin word. `find -exec`/`fd -x` actions (`hostActions`) are
  walked with each placeholder a dynamic path; the host is classified
  without the action words.
- **Loops** — a `for` over an all-literal list unrolls the body once per
  value within `FOR_UNROLL_CAP`; otherwise the variable is dynamic.
- **cwd** — `Cwds` is the set of directories a point may run in, from
  `ctx.cwd`. `cd`/`chdir`/`pushd` move it (`enter`, `cdTarget`); `popd`
  makes it unknown. A cd in a child shell, loop body or function body makes
  later cwds unknown (`changesDir`). An action that runs in another
  directory (`find -execdir`) is walked with an unknown cwd. The set is capped at `MAX_CWDS`.
- **Budget** — `MAX_STEPS` bounds the walk; passing it is a `structure`
  unknown.

## Redirects (`shell/redirect.ts`, `shell/redirected.ts`)

`classifyRedirect`: `safe` (descriptor duplication or close, `/dev/null`,
herestrings, heredocs), `read`, `write` with a static path, or
`unmodelled` (a `redirect` unknown): the clobber forms `>!`, a named
descriptor `{fd}>f`, `<&` to a file, a write to a dynamic target, a
redirect with words after its target. A write is an effect. `redirectedParts` gives a redirected statement as zsh reads it;
a redirect on an `&&`/`||` chain applies to its last command.

## Command data (`commands/match.ts`, `commands/classify.ts`)

The format and its readings are documented in `commands/schema.ts`. A dash
word may or may not take the next word as its value, so one command has
several absorption parses; `arity` hints cut them.

- `calls` patterns must hold in every parse (`patternMust`); an effect's
  `when` holds in some parse (`patternMay`), and its effect is certain
  when some item of its kind and mode holds in every parse, `unless`
  aside, else `possible`. An `unless` pattern takes the opposite
  quantifier of its parent.
- Option identifiers over-approximate for `when` (a cluster `-uo` is
  `u`, `o` and the name `uo`; GNU abbreviation `--out` matches
  `output`) and are exact for `calls` (`sureIdentifiers`). This is why
  patterns beat globs against `sort -uo out` and `sort --out=x`.
- `leading_options` matches only before the first positional: git's
  leading `-c x=y` runs code, a later `-c` does not.
- `classify` gives a leaf's class from its own entry and the `*` entry's
  calls; the `*` calls do not apply to a command named by a path.
  `patternHolds` reads any pattern against a leaf with its entry's arity,
  in every or some parse.

`Walker.unknownCall` records a call that its data do not know
(`unknown-command`, or `dynamic` when static words would make it known),
with the leaf's index. `Walker.leafEffects` records a leaf's effects from
its data, with a possible `run` effect when a `runs` config file may load
code; `pythonEffects` adds the files inline python writes (`-c`, a
heredoc or herestring on stdin, also under `uv run`; the python grammar
of `pi/dist/grammars/`). Both run for
every leaf. A net target that parses as a URL gives `url` and `host`,
another value a `host` (`netTarget`).

## Executed code (`shell/readers/`)

A `Reader` (`READERS`: a shell running a script, `source`/`.`, `make`,
`just`) turns a leaf into the code it runs, from every directory in its
`Cwds`; that code is walked with `readCode` set, up to `NESTED_MAX_DEPTH`.
A reader that declines leaves the leaf to its data.

- **`$path`.** A bare `source`/`.` operand is searched in `WalkOptions.searchPath`
  while `Scope.pathKnown` holds: nothing before, prefix assignments
  included, may bind `PATH` or `path`.

- **Which bytes.** A heredoc written earlier in the command wins over the
  disk (`recordWrites`). Once anything that may change files has run (the
  walker's `taint`: a write, run or sys effect, or an unknown call), no
  file is read from disk.
- **`runs`** — `runsCode` gives a possible run effect while a config
  file may load code, under the taint, or under an unknown cwd.
