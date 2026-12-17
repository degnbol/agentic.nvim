# Plan: bare program name in the shell leaves of a decision record
Status: spec

## Relevant files
- `pi/permissions/records.ts` — `decisionRecord`, `RecordLeaf`
- `pi/call-analysis/shell/special.ts` — `stripCommandPath`
- `pi/permissions/records.test.ts`
- `lua/agentic/utils/grep_highlights.lua` — `GrepArgs.parse(leaf.name, …)` in
  `grep_invocations_in`
- `lua/agentic/utils/grep_highlights.test.lua` — `for_command` tests
- `lua/agentic/utils/grep_args.lua` — `M.parse(name, …)`, `TOOL_OF_COMMAND`
- `lua/agentic/types.lua` — `agentic.ShellLeaf`

## Background
A leaf's `name` in the decision record (`shell_facts.leaves`) is the walk's
name, from `stripCommandPath`: it strips only a system bin dir
(`/usr/bin/grep` → `grep`) and keeps any other path (`./grep`). The walk needs
the path: a planted `/tmp/evil/grep` must not match a `grep` rule.

The record's readers ask which tool runs, not which file:
`grep_highlights.lua` passes `leaf.name` to `GrepArgs.parse`, whose
`TOOL_OF_COMMAND[name]` lookup misses `./rg` and `/opt/x/rg`.

## Changes
- `records.ts` `decisionRecord`: a leaf's `name` is
  `posix.basename(l.name)`. The `RecordLeaf` field doc says so: the file name
  of the program, every directory stripped (`./x` → `x`); empty when the word
  ends in `/`.
- `types.lua` `agentic.ShellLeaf` `name`: the same doc.
- `records.test.ts`: `name` for a bare name, a system bin path, `./x`,
  `/tmp/evil/grep`, the program of `uv run ./x`, and `bin/` → `""`.
- `grep_highlights.test.lua` (`for_command`): leaves named as the record now
  gives them; `./rg foo` and `./git grep foo` highlight like `rg foo` and
  `git grep foo` (an end-to-end case in the pi permission tests, if the Lua
  test only feeds leaves).

## Expected outcome
- `./rg pat` and `/opt/x/rg pat` get the same pattern highlighting as `rg pat`.
- Permission matching is unchanged: the walk keeps its own names.

## Non-goals
- Changing `stripCommandPath` or the walk.
- Resolving the program through `$PATH` or symlinks.
- A `path` field: no reader needs it yet.
