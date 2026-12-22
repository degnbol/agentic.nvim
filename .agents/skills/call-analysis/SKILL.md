---
name: call-analysis
description:
  The static analysis of tool calls in `pi/call-analysis/` — the zsh walk
  (shell/), the command data and their matcher (commands/, the bundled
  `commands/commands.json`), inline python writes (python-writes.ts) and
  the effects of other tools (tools.ts). Use when editing any of these,
  describing a command in command data, or reading an `Analysis` (effects,
  unknowns, leaves). Per-function rationale lives in docstrings — read them
  first; this skill is the cross-file overview.
---

# Call analysis

## Contract

`index.ts` is the entry point. `createAnalyser` loads the zsh and python
parsers from `pi/dist/`, the bundled command data and the user's file
(read again when it changes; its errors in `userErrors`, the file then
left out), and gives `analyse(src, cwd)`. It analyses the command as pi
runs it: after pi's `shellCommandPrefix`, whose parts it drops
(`withoutPrefix`), and under pi's `shellPath`; another shell than zsh
gives one `structure` unknown (`shellMismatch`). A bare `source`/`.`
operand is searched in `searchPath`, the `$path` of pi's shell
(`pi/lib/analyser.ts`).

An `Analysis` is facts, no verdict:

- `leaves`: each simple command, classified by its command data
  (`class.known`, its effects, its `runs` items), with its range, its
  `cwds`, whether it is in code another command reads (`readCode`), and its
  identity (`key`, `leafKey`).
- `effects`: a set of what the call does — kind
  (`read`/`write`/`net`/`run`/`sys`), mode, `via` (`redirect`, `rule` for
  command data, `python`), the target when known, range.
- `unknowns`: one per part the analysis cannot see, with its range and
  `cwds` (`Unknown`, `unknown.ts`), for example a construct it does not
  model, a dynamic word, an unknown command, a background statement that
  may change files (`UnknownCode`).

A `cwds` is absent when the directories are not known.

An effect or unknown of a simple command carries `leaf`, its index in
`leaves`. The analysis takes no caller state.

Ranges are UTF-8 bytes of the command text. No file here imports from
`pi/permissions/` (`index.test.ts`).

## Module map

| Path | Holds |
|---|---|
| `shell/parse.ts` | parsers, `parse` (fails closed) |
| `shell/words.ts` | `deliver`: a word as the command gets it, with its knowledge |
| `shell/walk.ts` | `analyse`: the one walk |
| `shell/special.ts` | the commands the walk models in code, not in command data (wrappers, `-c` shells, `cd`, builtins) |
| `shell/redirect.ts`, `redirected.ts` | redirects |
| `shell/readers/` | code a command runs from a file (scripts, `source`, `make`, `just`) |
| `commands/schema.ts` | the command data format and its doc |
| `commands/match.ts`, `classify.ts` | patterns over a command's parses; a leaf's class |
| `commands/load.ts` | validation and the merge of the user layer |
| `python-writes.ts` | files that inline python writes |
| `tools.ts` | `toolEffects`: pi's path tools, the bundled readers, declared effects |
| `unknown.ts` | `Unknown`, `Range` |
| `shell/memory-fs.ts` | `memoryFileAccess`: a `FileAccess` over a tree in memory, for tests |
| `corpus.jsonl`, `corpus.test.ts` | rows of a command over its own files and a snapshot of its effects and unknowns; format in the header of `corpus.test.ts` |

Walk and matcher mechanics: [references/parsing.md](references/parsing.md).

## Tool effects

`toolEffects` gives the effects of pi's path tools on absolute paths
(resolved as pi does), a read with no target for a bundled reader
(`BUNDLED_READERS`, when the caller says the tool is bundled), and the
`DeclaredEffect`s (`lib/target.ts`) a tool's own extension declared. A
declaration that is not a `DeclaredEffect` makes the call unknown
(undefined); `store` counts only for a bundled tool.

## Command data

Describe a command by what it does without redirects, never by a
verdict: `calls` lists the calls the entry fully describes, and each
`effects` item what such a call does (`read` only for file readers;
`format` for a formatter, `modify` for a fix that changes meaning). A form
whose effect the data cannot state (code in a script text) stays out of
`calls`. A user's entry merges over the bundled one (`commandsFrom`).

## Known limits

- `sed` scripts and `awk` programs are not parsed. Globs on their text
  keep the call unknown instead (`commands/commands.json`), so a harmless
  program can lose it (`s/hello/x/` holds `e`).
- A bash/sh script, `-c` body or recipe is parsed as zsh.
- `just` diamond dependencies give commands of exponential count.
