# Plan: name the file in the "always" options of a file change
Status: spec
Priority: P3
Depends:

## Relevant files
- `pi/permissions/index.ts` — `LABELS`, the `tool_call` handler's
  `ctx.ui.select` and its answer checks
- `pi/permissions/decide.ts` — `callKey`
- `pi/permissions/records.ts` — `RequestRecord`
- `lua/agentic/pi/pi_permission.lua` — `M.LABELS`, `M.is_prompt`,
  `M.to_request`, `M.to_response`
- `lua/agentic/pi/pi_client.lua` — the `select` handler that pairs a
  request record with its prompt
- Tests: `pi/permissions/index.test.ts`, `lua/agentic/pi/pi_permission.test.lua`
- Skill: `permissions`

## Background
The prompt offers "Allow always" and "Reject always" for every call
(`LABELS`). The session cache keys a call by `callKey`: an edit or write by
its file (`file\0<path>`), so "always" covers every later change to that
file. The label does not say so.

An `execute` call needs no other label: the float highlights the part of
the command that the prompt is for. Any other call is cached as this exact
call, which "Allow always" already implies.

The extension asks through `ctx.ui.select` with the labels as the options
and reads the answer by label. Neovim keeps a copy of the labels
(`PiPermission.LABELS`) to tell the permission `select` from other dialogs,
to name the float's options and to give the answer back as a label.

## Changes
- `index.ts`: the labels of a call come from its key: a `file` key gets
  `allow_always = "Allow this file always"` and
  `reject_always = "Reject this file always"`, else `LABELS`. The `select`
  options and the answer checks use the call's labels.
- `records.ts`: `RequestRecord` gets `labels` (answer id → label), the
  labels of the `select`.
- `pi_permission.lua`: `M.is_prompt` compares the `select` options with
  `record.labels`; `M.to_request` names the options from them;
  `M.to_response` takes the record's labels (`pi_client.lua` passes them).
  `M.LABELS` goes.
- Tests: an `edit` and a `write` call get the file labels, and an
  "Allow this file always" answer is remembered for the file; a `bash` call
  and an extension tool keep "Allow always" and "Reject always"; the
  `*_once` labels do not change. Lua: options and the response come from the
  record's labels.

## Expected outcome
For a file change, the "always" options say that they cover the file, in
Neovim and in pi's TUI. Other calls keep the generic labels. Cache keys,
approval and option order do not change.

## Non-goals
- Persistent (cross-session) decisions.
- `/grant` scope wording: a separate mechanism.
- The concrete path in the label.
