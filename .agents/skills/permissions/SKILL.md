---
name: permissions
description:
  The permission decision of tool calls — the pi extension in `pi/permissions/`
  (index.ts, decide.ts, policy.ts, facts.ts, tools.ts, steer.ts, state.ts,
  records.ts, config.ts, grants/, rules/, shell/) and Neovim's side of it
  (PiPermission, PermissionManager, PermissionFloat, PermissionHighlight).
  Use when editing any of these, the permission keymaps, `/grant`, the
  bundled command data (`pi/permissions/rules/commands.json`), a tool's
  declared effects (`lib/target.ts`), or a reader of a permission record
  (footer causes, `shell_facts`, rejection lines). Per-function rationale lives in docstrings — read them first; this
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
  -> permission:target on pi.events (declared effects)    index.ts declaredTargets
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

Every call is a set of effects (kind `read`/`write`/`net`/`run`/`sys`,
mode, target): a tool's from `toolEffects` (`tools.ts`), a shell
command's from the walk. The policy (`policy.ts`, first match wins)
judges each effect; the target's facts (`facts.ts`) are read only when a
candidate rule tests them. `decide`'s docstring is canonical: deny
(fixed or policy) → steer → session cache (a cached reject wins; a cached
allow does not cover a write of a protected path) → unknown call and walk
refusals → fixed guards → the strictest policy verdict → classifier
verdict → prompt. A check that throws leaves the call undecided with an
`error` cause and no classifier verdict. An `ask` cause (a policy ask of
a certain effect, or any ask or deny in read code) keeps it undecided
with no classifier verdict; a `may-ask` cause (no rule matches, as for
an unknown target, which matches only a targetless rule; or a possible
effect) goes to the classifier verdict (the walk's
own refusals: [references/parsing.md](references/parsing.md)). The steer
(`steer.ts`) rejects a shell call with a redirect, `tee`, inline python
or in-place editor write of mode truncate or modify on an existing file
while pi's `edit` tool is active. Its claim keys are custom entries
of type `STEER_CLAIM` (`index.ts`), written and read by `lib/claims.ts`;
`index.ts` passes the keys that calls of other assistant messages claimed,
so siblings of one message are all steered.

Under a shell the walk does not model (`shellMismatch`: `shellPath` not
zsh) every shell call is undecided. A `shellCommandPrefix` is analysed with
the command, as pi joins them (`withoutPrefix` maps the result back). With
no UI, undecided is rejected (`withoutPrompt`).

A bundled reader (`BUNDLED_READERS`: `plan_query`, `usage_info`) reads
with no target only when `isBundled` (`index.ts`) finds its
`sourceInfo.path` under the plugin's `pi/`. Another tool that is not pi's
own takes the effects its own extension declared on `permission:target`
(`DeclaredEffect` and `registerTarget` in `lib/target.ts`; the web and
plans extensions declare): each declaration whose `source` is the tool's
`sourceInfo.path` (`declaredTargets`) counts, and one that is not a
`DeclaredEffect` makes the call unknown. A declaration's `store` (the
`store` scope) counts only for a bundled tool.

## Shell commands

`shell/walk.ts` `analyse` is the one walk: classified leaves, effects
(a set: kind, mode, via, target when known, range), and one refusal per
part the policy cannot judge (a construct the walk does not model, an
unknown call, a fixed deny), with its range in UTF-8 bytes. It walks past
a refusal, so a deny anywhere rejects. Mechanics:
[references/parsing.md](references/parsing.md).

Every leaf records its effects, refused ones too; the effects of a leaf
that a session allow remembers are `userAllowed` and meet only a policy
deny and the fixed guards. A write whose named target is not static
(`unknownTarget`) fails a guard. A user's command entry is data: its effects meet the policy.
Inline python (`-c`, a heredoc or herestring on stdin, also under `uv
run`) gives effects by `lib/python-writes.ts`, with the python grammar of
`pi/dist/grammars/`.

`rules/schema.ts` holds the command data format and its doc (`calls`,
`effects`, `arity`, `runs`, the readings over the parses). Describe a
command by what it does without redirects, never by a verdict: `calls`
lists the calls the entry fully describes, and each `effects` item what
such a call does: a file read (`read`, only for file readers), a write
with its mode (`format` for a formatter, `modify` for a fix that changes
meaning) and targets when the call names them, `net` (`get`/`send`),
`run` for code the check does not see, `sys` for a change of the
system. A form whose effect the data cannot state (code in a script
text) stays out of `calls`.

Known limits: `sed` scripts and `awk` programs are not parsed. Globs on their
text keep the call unknown instead (`rules/commands.json`), so a harmless
program can lose it (`s/hello/x/` holds `e`).
A bash/sh script, `-c` body or recipe is parsed as zsh.
`just` diamond dependencies give commands of exponential count.

## Session state

`SessionState` (`state.ts`): `*_always` answers, remembered leaves, grant
scopes, classifier flag counts. It resets on `session_start`;
the default grants then apply again.

`callKey`: the command of a shell call, the file of a call whose one
effect writes it, else the exact call. `allow_always` on a shell call
remembers each unknown leaf whose only refusal is `no-allow`
(`remember`), and caches the whole command when a refusal has no such
leaf, the policy or a guard left an effect undecided, or nothing is
refused.
`reject_always` caches the key.

## Grants and guards

`/grant` is `pi.registerCommand("grant")`; Neovim sends it like any pi
extension command, at once and outside the turns. `grants/command.ts` adds
and toggles scopes. A grant is data: the `granted` scope of
`targetFacts`, which holds only when the literal, resolved and (for a
delete) link forms are all in a scope; a `.`-segment below a root is out
unless the pattern names it (`compileScope`). `wideScopeReason` warns.

What a grant allows is the policy's: the default allows a granted
`recoverable` write (`unrecoverableReason`; an edit may overwrite an
unstaged hunk whose every line the session owns, `ownedLines` over the
`file-access` records that `pi/ledger.ts` writes) and a granted `tmp`
delete of an untracked file `written_earlier` by the same call. A fact
git cannot tell is undefined and matches no rule.

The fixed guards (`grants/check.ts` `guardRefusal`) hold for every write
effect with a path, a remembered leaf's too: absolute, resolves (no `..`
after a link), not protected (pi's agent dir, with the config file,
`isProtectedPath`), and unchanged between the check and the run
(`changedSnapshot`). The cache runs before them, but a cached allow does
not cover a protected path.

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
| Execute fold (`tool_call_layout`) | `shell_facts.read_only` (known leaves, no refusal, only read effects) |
| Grep highlights (`GrepHighlights.for_command`) | `shell_facts.leaves` |
| File activity (`_record_shell_ops`) | `shell_facts.effects` (writes with a path) |
| Unapproved highlight (`PermissionHighlight.apply`) | request `causes[].range`, mapped onto the displayed command (`TextAlign.map_ranges`) |

## Config

`<pi agent dir>/agentic/permissions.json` (`config.ts`): `policy` rules
before `DEFAULT_POLICY`, and `options` (`defaultGrant`, `classifier`);
a moved key (`rules`, `commands`, `tier`, `tmpCleanup`, `approvedKinds`) fails
naming its new place. `agentic/commands.json` beside it: user command data
over the bundled data (`commandsFrom`). No project file. User docs:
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
Lua implementation through `decide`, its rules converted to command
data (`luaCommands`); `test/corpus-resolved.json` gives the reason for
each different outcome. `index.test.ts` drives the extension on
a stub pi. To drive the bundle in a real pi with no model, load a second
extension that registers a faux provider (`createFauxCore` from
`@earendil-works/pi-ai`) that answers with tool calls.
