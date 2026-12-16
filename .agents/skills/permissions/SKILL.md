---
name: permissions
description:
  The permission decision of tool calls — the pi extension in `pi/permissions/`
  (index.ts, decide.ts, steer.ts, state.ts, records.ts, config.ts, grants/,
  rules/, shell/) and Neovim's side of it (PiPermission, PermissionManager,
  PermissionFloat, PermissionHighlight). Use when editing any of these, the
  permission keymaps, `/grant`, the bundled rules (`pi/permissions/rules.json`),
  or a reader of a permission record (footer causes, `shell_facts`, rejection
  lines). Per-function rationale lives in docstrings — read them first; this
  skill is the cross-file overview and the index of guarantees.
---

# Permissions

## Where it runs

The decision is a pi extension: `pi/permissions/index.ts`, bundled with its
dependencies, the zsh grammar and the tree-sitter runtime into `pi/dist/`
(`make pi-build`). `pi/dist/` is committed; `make validate` fails when it is
stale (`pi-dist-check`). `PiClient` starts every pi process with
`--extension pi/dist/permissions.js` and fails a session whose
`get_commands` has no `grant` (the extension did not load). Neovim decides
nothing: it shows the extension's prompts and records.

## Flow

```
pi tool_call
  -> gate:check on pi.events (other extensions' gates; all run)
  -> any block: one block of all, cause "gate"; decide is skipped;
     reason blockedReason(toolName, gate reasons)          gate.ts
  -> permission:target on pi.events                       index.ts declaredTargets
  -> decide(toolName, event.input, state, ctx)            decide.ts
  -> undecided, with a UI: appendEntry("agentic-permission-request")
                           ctx.ui.select(title, LABELS)
  -> appendEntry("agentic-permission")                     one per call
  -> reject: block with blockedReason(toolName, rejectReason(causes))
pi tool_execution_end
  -> its approved input (`approvedInput`: a bash call's command) changed, or
     it ran with no decision: notify
```

The gate contract (`GateCheck`, `GATE_CHANNEL`) is in the header of
`index.ts`; a test on each side pins it. A gate may change `event.input`,
so the decision reads it after the gates.

Neovim: `PiClient` keeps a request record on the session until the next
`select` whose options are the four labels (`PiPermission.is_prompt`). The
pair becomes an `agentic.RequestPermission` for
`PermissionManager:add_request`; the answer goes back as its label. A
decision record goes to `on_permission_decided`;
`SessionManager:_on_permission_decided` stores `causes` and `shell_facts`
on the block, held until the block exists.

## Check order

`decide`'s docstring is canonical: deny → steer → session cache (a cached reject
wins; a cached allow does not cover a protected path) → approved kinds →
shell rules with the grants, or the grants for an edit/write → classifier
verdict → prompt. A check that throws leaves the call undecided with an
`error` cause and no classifier verdict. An `ask` cause keeps it undecided
with no classifier verdict; a `may-ask` cause goes to the classifier verdict
(which refusal gets which: [references/parsing.md](references/parsing.md)).
The steer (`steer.ts`) rejects a shell call with an effect of mode
truncate or modify on an existing file while a tool of kind `edit` is
active (`toolKind` of `getActiveTools`). Its claim keys are custom entries
of type `STEER_CLAIM` (`index.ts`), written and read by `lib/claims.ts`;
`index.ts` passes the keys that calls of other assistant messages claimed,
so siblings of one message are all steered.

Under a shell the walk does not model (`shellMismatch`: `shellPath` not
zsh) every shell call is undecided. A `shellCommandPrefix` is analysed with
the command, as pi joins them (`withoutPrefix` maps the result back). With
no UI, undecided is rejected (`withoutPrompt`).

A tool of `BUNDLED_TOOLS` (`tools.ts`: the plan tools) takes its kind from
that table only when `isBundled` (`index.ts`) finds its `sourceInfo.path`
under the plugin's `pi/`; else its kind is `other`.

Another tool that is not pi's own gets kind `fetch` when its own extension
declared it on `permission:target` (`TargetQuery` in `lib/target.ts`; the
web extension uses `registerTarget`), and only when each declaration whose
`source` is the tool's `sourceInfo.path` (`declaredTargets`) is
`FETCH_TARGET` (`toolTarget`).

## Shell commands

`shell/walk.ts` `analyse` is the one walk: classified leaves, file effects
(a set: mode, via, path when known, range), and one refusal per part no
rule approves, with its range in UTF-8 bytes. It walks past a refusal, so
a deny anywhere rejects. Mechanics:
[references/parsing.md](references/parsing.md).

Every leaf records its effects, refused ones too; the effects of a leaf
that a user rule or a session allow approves are `userAllowed` and skip
the grants. Inline python (`-c`, a heredoc or herestring on stdin, also
under `uv run`) gives effects by `lib/python-writes.ts`, with the python
grammar of `pi/dist/grammars/`.

`rules/schema.ts` holds the rule format and its doc (gate fields, `arity`,
`effects`, `runs`, the readings of allow/ask/deny over the parses).
Classify a command by its effect without redirects: one that only prints is
`read_only`; one that changes files or runs code as its normal action is
`safe_write`, with the options that write elsewhere or run other code as
`ask`/`deny`, or as `effects` when the call names the path written.

Known limits: `sed` scripts and `awk` programs are not parsed. Globs on their
text withhold the allow instead (`rules.json`), so a harmless program can
lose it (`s/hello/x/` holds `e`).
A bash/sh script, `-c` body or recipe is parsed as zsh.
`just` diamond dependencies give commands of exponential count.

## Session state

`SessionState` (`state.ts`): `*_always` answers, remembered leaves, grant
scopes, classifier flag counts. It resets on `session_start`;
the default grants then apply again.

`callKey`: the command of a shell call, the file of an edit or write, else
the exact call. `allow_always` on a shell call remembers each leaf whose
only refusal is a missing allow rule (`remember`), and caches the whole
command when a refusal has no such leaf or nothing is refused.
`reject_always` caches the key.

## Grants

`/grant` is `pi.registerCommand("grant")`; Neovim sends it like any pi
extension command, at once and outside the turns. `grants/command.ts` adds
and toggles scopes. Edit/write calls and shell effects (redirects, effect
targets, inline python writes, `rm` operands) meet one per-path check, `grants/check.ts` `checkChanges`. Membership is necessary, not
sufficient:

1. **Full resolution** — literal and resolved path both in a scope.
2. **Hidden exclusion** — a `.`-segment below the root is out unless the
   pattern names it (`compileScope`).
3. **Recoverability** — `unrecoverableReason`; a git failure refuses.
4. **Owned lines** — an edit may overwrite an unstaged hunk whose every
   line the session owns: `ownedLines` (`lib/ledger.ts`) over the
   `file-access` records of the active branch (written by `pi/ledger.ts`),
   less the records marked `overlapped`.
5. **TOCTOU** — `changedSnapshot`; a retargeted symlink refuses.
6. **Cache precedence** — the cache runs before the grants.
7. **Wide scope** — `wideScopeReason` warns.
8. **Scratch cleanup** — `tmpCleanup`: a delete of an untracked temp file
   written earlier in the same command.
9. **Protected paths** — pi's agent dir, with the config file
   (`isProtectedPath`).

## Classifier verdict

The classifier is Claude Code's auto mode. The patched pi-claude-bridge emits `claude-bridge:safeguard` before
`tool_call`. `autoModeVerdict`: `not_flagged` allows and resets the
consecutive count; `flagged` rejects with Claude Code's denial text; after 3
consecutive or 20 total flags the next flag prompts instead, and the counter
at its limit resets to 0; no verdict prompts.

## Records

`records.ts`. Each cause carries its `text` (`cause.ts`); Neovim holds no
copy.

| Neovim reader | Field |
|---|---|
| Footer words (`footer_note`) | `causes[].code` |
| Rejection line (`rejection_line`) | first line of pi's block reason = the not-run line of `blockedReason` (`gate.ts`); the block's reasons follow |
| Execute fold (`tool_call_layout`) | `shell_facts.read_only` |
| Grep highlights (`GrepHighlights.for_command`) | `shell_facts.leaves` |
| File activity (`_record_shell_ops`) | `shell_facts.effects` |
| Unapproved highlight (`PermissionHighlight.apply`) | request `causes[].range`, mapped onto the displayed command (`TextAlign.map_ranges`) |

## Config

`<pi agent dir>/agentic/permissions.json` (`config.ts`): `rules` over the
bundled rules, and `options` (`tier`, `approvedKinds`, `defaultGrant`,
`tmpCleanup`, `classifier`). No project file. User docs:
`:h agentic-permissions`.

## Permission response keys

Bound buffer-locally while a prompt shows (`Config.keymaps.permission`).
`Lx` (reject all) answers "Reject once" and cancels the rest of the same
owner; `<C-c>` stops the turn. A cancelled `select` is `prompt-cancel`.

## Permission float

`PermissionFloat` — one per session, in its own buffer. Always in the
current tabpage, on the first host with a window there: the tool call's
buffer, the chat, the tabpage's first window. Focusable, so the keys live on
its buffer too. `PermissionManager:refresh_float` re-places it on layout
events.

## Tests

`make ts-test`. `test/corpus.test.ts` runs the recorded decisions of the old
Lua implementation through `decide`; `test/corpus-resolved.json` gives the
reason for each different outcome. `index.test.ts` drives the extension on
a stub pi. To drive the bundle in a real pi with no model, load a second
extension that registers a faux provider (`createFauxCore` from
`@earendil-works/pi-ai`) that answers with tool calls.
