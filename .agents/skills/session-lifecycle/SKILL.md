---
name: session-lifecycle
description: Session lifecycle races, epoch guard, cross-turn MessageWriter state, and header state pipeline. Use when editing SessionManager, session creation, load, fork or restart paths, the transcript replay (PiTranscript), the _loading/_session_epoch/destroyed guards, turn state (_foreground, _untaken, _in_flight, _turn_open), MessageWriter cross-turn flags (reset at turn boundary), ChatWidget header rendering, WindowDecoration, or vim.b[buf].agentic_header. Covers "session resume", "epoch guard", "MessageWriter cross-turn state", and "header state pipeline".
---

# Session lifecycle

A chat is a view of one pi session. The plugin stores no session of its
own: pi writes the session file, and Lua reads it through pi
(`AgentClient:get_entries`).

| Term | Meaning | Not |
|---|---|---|
| resume | The user action: go on with a saved pi session (picker, `:Agentic resume`, `agentic.load_acp_session()`). Ends in a load. | ACP `session/resume`, which the plugin does not send |
| new | A new pi session: Neovim draws its id (`SessionId.new`, 8 hex digits) and starts pi with `--session-id`. Nothing checks that pi has no session by that id: a clash is a 2⁻³² chance, and pi would open that session. The buffers carry the id from creation and take the next one at `/new`; a load knows its id, and a fork's chat opens at the fork's id. A buffer without a name would break `:w` in the input (E32) and let `:enew` reuse an empty chat buffer. | |
| load | Start pi on the session (`--session`, `AgentClient:load_session`), then render its transcript (`_show_transcript`). Every resume of a session not open in a chat, and `restart_session`, is a load. | |
| fork | A spin-off: a new pi process opens the source session and sends pi's `fork` (`AgentClient:fork`, `_start_fork`). The fork's chat opens when pi has given the fork its id (`_begin_fork`) and renders at pi's answer (`_end_fork`). The source chat and its process are not touched. | |
| move | The worktree tool's `enter` or `exit` (`_on_agent_request`): when the run ends, the same chat stops its pi process and continues the session as a fork of its file in a new process in the target directory (`_move_session`, `_continue_in`), under the fork's id. | A fork, which opens a new chat |
| replay | The active branch of pi's entries written into the chat (`PiTranscript.replay`): at a load, a fork, and `:e` of the chat (`_reload_chat`: the view restarts at once, the replay waits for the end of a running turn). | |

## Session lifecycle races and the epoch guard

Two races leave a callback acting on a session that has moved on:

1. **Constructor on-ready race:** `PiClient:when_ready` runs `on_ready` on a
   later event-loop iteration. When `load_acp_session()` is called immediately
   after construction (from `SessionResume.resume`), the deferred callback fires
   after `_do_load_acp_session` — without the `_loading` guard it would call
   `new_session()`, replacing the loaded session.

2. **Session destroyed while its `create_session` is in flight:** the unused
   session a resume replaces (through `BufWinLeave`), or `:bd` right after
   creation. The callback closure holds the destroyed `self`; when the
   response arrives it would run `_apply_session_options` against wiped
   buffers. Bail out at the top of the create_session callback when
   `self.destroyed` is true.

**Guards:**

- `_loading` — on-ready starts no new session while it is set (race 1). It
  stays set until the load's or fork's transcript is rendered, and holds
  agent notes and view opens meanwhile. A session transition
  (`_advance_session_epoch`) clears it. A fork's chat sets it in
  `_begin_fork`, before its deferred on-ready runs.
- `_session_epoch` counter — monotonically incremented by `new_session()`,
  `_do_load_acp_session`, `_begin_fork`, `_move_session` and `_delete_session` (which ends
  a conversation with no `new_session` behind it). The `create_session`,
  `load_session`, `fork` and `get_entries` callbacks capture the epoch at
  call time and reject a response that a later transition superseded (e.g.
  `/new` during a load).
- `destroyed` flag — set in `SessionManager:destroy`; `SessionRegistry.destroy`
  is a no-op once it is set. Checked at the top of the `create_session` and
  `load_session` callbacks for race 2 (`destroy` advances neither the epoch
  nor `_loading`).

**Rules:**

- Any code path that initiates a session transition must call
  `_advance_session_epoch`. Any async callback that sets `self.session_id` must check
  that its captured epoch matches `self._session_epoch`.
- Any async callback on a SessionManager that writes to its buffers or the
  registry must check `self.destroyed` — the instance may have been
  replaced while the RPC was in flight.
- `_do_load_acp_session` and `_end_fork` must feed `result` through
  `_apply_session_options` on success (as `new_session` does) —
  otherwise a loaded session has no config options.
- `_on_session_ready` and `_drain_queue` run only after the transcript is
  rendered: a drained turn would otherwise write above the replay.

## Turn state: `_foreground`, `_untaken`, `_turn_open`

A turn follows the client's `on_prompt_taken` and `on_turn_state`
(`PiTurns` derives both from pi's events), not the prompt answer.
A sent prompt waits in `_untaken`; `_on_prompt_taken` writes it to the chat
and moves it to `_taken`. Its payload (`agentic.PromptPayload`) records
whether pi wrote a user entry for it, which `fork_at_cursor` maps to pi's
entries. The turn boundary is `_on_turn_state` `idle` while
`_foreground` is not idle (`_end_turn`); an `idle` while idle is a snapshot
and ends nothing. A turn no prompt started has no `_taken` entry.

`_in_flight` (`_foreground` not idle, or a prompt untaken) gates no submit,
only `_drain_queue`, which advances the queue one block per turn. A turn end
with a prompt still to run (`#_untaken > 0`, or the `idle` state's `more`) runs the
boundary but not the idle signals (`_set_generating(false)`,
`_notify_attention`) or the drain; `_dispatch_turn`'s error path sends the
signals when a failed untaken prompt was the last thing in flight. Whatever asks whether the writer's turn
will still be finalized (`mid_turn` of `write_notice` and chat rows,
a deferred `:e` reload) reads `_turn_open`: foreground work. Not `is_generating`, the header's running state, which
`stop_generation` clears before the turn's `idle`. `_reset_turn_state`
(`_refresh`, `_advance_session_epoch`) sets idle and returns untaken prompts
to the input.

## Cross-turn state hazards in MessageWriter

MessageWriter carries mutable flags that persist across turns. Any flag set
during a turn MUST be cleared at the turn boundary (`finalize_turn`) or on
the next tool call — otherwise it silently corrupts all subsequent turns.

Known hazards (and their reset points):

| Flag | Set when | Reset in |
|------|----------|----------|
| `_pending_section_break` | Tool call block written | Next `write_message_chunk`, `finalize_turn`, `reset_turn_state` |
| `_chunk_start_line` | First streamed chunk | `_reflow_chunks(flush_all=true)` via `_end_prose_run` |
| `_error_responses` | `write_error_message` | `finalize_turn`, `reset_turn_state` |

When adding new per-turn state to MessageWriter, always ensure it resets at the
turn boundary. The turn end (which calls `finalize_turn`) already runs on the
main loop in wire order with the session updates — do not add another
`vim.schedule` wrapper or the cleanup races with the next turn.

## Header state and external UI plugins

Runtime session data (title, context, state) flows to external UI plugins
(incline.nvim, tabline plugins) through the **headers state pipeline**, not
through buffer names.

**Pipeline:** `ChatWidget` →
`WindowDecoration.set_header()` → `vim.b[buf].agentic_header` →
`AgenticHeadersChanged` User autocmd (`data.buf`) → external plugin refresh.
State facts go through `set_header_fact()`, a no-op when the fact holds.
`set_header` also renders the winbar, local-scope, in every window showing
the buffer.

`vim.b[buf].agentic_header` (`ChatWidget.HeaderParts`) is the single source
of truth. Its `running`/`waiting`/`idle` facts are independent;
`WindowDecoration.header_state` picks the one shown.
`SessionManager:_sync_waiting` sets `waiting`. `vim.b[buf].agentic_window` names
the buffer's panel. `WindowDecoration.header_chunks` is the one layout of the
parts: the default winbar concatenates it, and outside readers use it rather than
rebuild the order.

**Do not rely on buffer names for UI display.** Names (`BufferNames`) carry
the pi session id, never a title (see "new" in the term table).
