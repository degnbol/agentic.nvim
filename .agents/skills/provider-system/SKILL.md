---
name: provider-system
description:
  agentic.nvim's provider client (`AgentClient`, implemented by `PiClient`
  over pi's RPC mode). Event pipeline (PiProcess → PiClient → handlers →
  SessionManager → MessageWriter), the client handlers (one per event), the
  tool call lifecycle (start block, end update, the MessageWriter tracker),
  execute-tool rendering, and pi quirks as they affect this plugin. Use when
  editing `lua/agentic/pi/`, `lua/agentic/agent_client.lua`, the handlers in
  `session_manager.lua`, or debugging provider-specific behaviour.
---

# Provider System

## Clients

Session code sees a provider only through `agentic.AgentClient`
(`lua/agentic/agent_client.lua`). The only client is `PiClient`, one pi
process per session, configured by `Config.pi`; `AgentInstance` holds the
client. Only `on_prompt_taken` reports that a prompt was taken in, and only
`on_turn_state` that a turn ended.

`AgentClient` methods that only return a default (`drain_side_records`, `budget_windows`, …) have no pi implementation yet:
the code they feed waits for a pi source.

## Event pipeline (top to bottom)

```
pi --mode rpc (subprocess)
  | stdio: newline-delimited JSON
  v
PiTransport       -- spawns the process, parses each line
  v
PiProcess         -- matches responses to commands by id; events, UI requests
  v
PiClient          -- one handler call per event (below)
  |  PiTurns: prompt take-in and turn ends
  |  PiToolCalls: tool call blocks
  |  PiPermission: permission dialogs
  v
SessionManager    -- the session's handlers (`_build_handlers`)
  v
MessageWriter     -- writes to chat buffer, tracks tool call state
PermissionManager -- queues permission prompts, manages keymaps
ChatHistory       -- accumulates messages for persistence
```

## pi (`lua/agentic/pi/`)

- **Turns.** A prompt goes with the caller's `streamingBehavior`: `steer`
  for a user submit, `followUp` for a queue drain.
  `PiTurns` derives `on_prompt_taken` and `on_turn_state` from events: a
  user `message_start` takes the oldest untaken prompt, a second one ends
  the turn `idle` with `more`, `agent_settled` ends it. A prompt an
  extension command handles has no run: `PiTurns:on_answer` takes it in,
  and when no turn runs, reports a turn that starts and ends at once.
  A manual compaction (`PiClient:compact`) is a turn of its own:
  `running` with `compaction` at the send, `idle` at pi's `compact`
  answer; run events during it give no signal, and `on_compaction`
  still gets its start and end. An automatic compaction is part of the
  run it occurs in.
  An `immediate` command (§ Slash commands) never reaches `PiTurns`.
- **Permissions.** The permission extension (`pi/dist/permissions.js`)
  decides every tool call and asks with a `select` after a request record;
  `PiPermission` pairs the two and reads the decision records. An edit's
  diff is read from disk (`PiToolCalls.edit_diff`) before the request.
  Flow: `permissions` skill.
- **Process output.** Non-JSON stdout and all stderr go to the debug log.

## Client handlers

`agentic.AgentClient.ClientHandlers` has one handler per event. A client
skips an optional handler that is absent.

| Handler | pi source | SessionManager |
| --- | --- | --- |
| `on_message_chunk` | `message_update` `text_delta` | `_on_agent_chunk(…, "agent")` |
| `on_thought_chunk` | `message_update` `thinking_delta` | `_on_agent_chunk(…, "thought")` |
| `on_tool_call` | `tool_execution_start` | `_on_tool_call` |
| `on_tool_call_update` | `tool_execution_end` | `_on_tool_call_update` |
| `on_request_permission` | `agentic.ts` select dialog | `_on_request_permission` |
| `on_commands` | `get_commands` at session start | `_set_available_commands` |
| `on_config_options` | session start, `thinking_level_changed` | `_on_config_options` |
| `on_usage` | `get_session_stats` after each turn | `_on_usage` |
| `on_compaction` | `compaction_start`, `compaction_end` | `_on_compaction` |
| `on_turn_state`, `on_prompt_taken` | `PiTurns` | turn state |
| `on_system_message` | `message_end` of role `system`; `PiClient` on a switch that adds or removes Claude Code's prompt | `_on_system_message` |
| `on_plan` | none yet | todo list |

A chunk's `messageId` is `<session id>:<assistant message count>`, so
`ResponseBoundary` sees each model response start.

## Tool call lifecycle

Tool calls go through **2 phases**. `MessageWriter` tracks each via
`tool_call_blocks[tool_call_id]`, persisting state across both phases.

**Phase 1 — start**

```
pi sends "tool_execution_start"
  -> PiToolCalls.from_start builds ToolCallBlock { tool_call_id, kind, argument, status, body?, diff? }
  -> handlers.on_tool_call(block)
  -> MessageWriter:write_tool_call_block(block)
     1. Writes ToolCallLayout.build's lines to buffer (footer is empty "")
     2. Stores block in tool_call_blocks[id]
     3. Creates range extmark (NS_TOOL_BLOCKS) as position anchor
     4. Creates sign_text extmarks (NS_DECORATIONS): kind glyph, │, ╰─
     5. Writes status text into footer line via set_text + extmark highlight
```

**Phase 2 — end**

```
pi sends "tool_execution_end"
  -> PiToolCalls.from_end builds ToolCallBase { tool_call_id, status, body?, ... }
     (only CHANGED fields needed — MessageWriter merges)
  -> handlers.on_tool_call_update(partial)
  -> MessageWriter:update_tool_call_block(partial)
     1. Looks up tracker = tool_call_blocks[id]
     2. Deep-merges via tbl_deep_extend("force", tracker, partial)
     3. Appends body (if both old and new exist and differ)
     4. Locates block position via range extmark
     5. If range extmark collapsed (start >= end): bails out, removes block
     6. Content unchanged (excludes footer from comparison): refresh status only
     7. Content changed: replace buffer lines, write status, re-render decorations
```

A nested call (`parentToolCallId`, from `codemode`) gets no block of its own.

Status text is always real buffer content (written via `nvim_buf_set_text` to
avoid displacing sign extmarks), then highlighted with an extmark in the
`NS_STATUS` namespace. Blocks remain tracked after a terminal status.

A call open when its run ends gets `ended_as`, the word
`CanonicalToolCall.status_word` shows once the call is `failed`; the status
stays on the enum. A stop sets `interrupted` on the calls open at that
moment, keeping their status (`MessageWriter:stamp_open_calls`). A call
keeps its first `ended_as`, and a subagent's launch block gets none: its
status reports the launch, not the run.

A turn that ends with any stop reason but `end_turn`, or with an error, then
ends every still-non-final block in the main chat and history `failed` with
its word (`CanonicalToolCall.stop_reason_word`). The sweep selects by
current status, not by turn, so it assumes sequential turns.

### Key design rules

- **Read completed calls from the tracker:** fields like `argument` (file path)
  arrive at the start and are absent from the end update. Code that inspects
  completed tool calls must read from the accumulated `tracker`
  (`message_writer.tool_call_blocks[id]`), not from one update.
- **Diffs are immutable after first render:** Once a diff is written to the
  buffer, content is frozen. Only status/decorations refresh on later updates.
- **Body accumulates:** Multiple updates with different body content get
  concatenated with `---` dividers, not replaced.
- **Sign column for borders:** Block decorations (glyph │ ╰─) use `sign_text`
  extmarks in the sign column rather than inline virtual text. Signs survive
  line content replacement without delete/recreate cycles.

## Execute tool call rendering

Execute tool calls render their command inside a markdown fenced code block
instead of inline in the header. This lets the markdown treesitter parser inject
shell syntax highlighting automatically via its built-in injection queries. The
fence label is the block's `shell`, from `AgentClient:exec_shell()` (nil
by default), shared with `environment_info`; `nil` renders as `bash`. The
label is cosmetic: the zsh treesitter parser is aliased to `bash` via
`vim.treesitter.language.register("zsh", "bash")`, so highlighting is
identical regardless and the literal word is only visible at conceallevel=0.

Commands are formatted for readability using an external formatter (`shfmt` by
default, configurable via `tool_call_display.execute_formatter`). If the
formatter is not installed or errors, a built-in fallback splits long single-line
commands at top-level shell operators (&&, ||, ;, |).

**Requirements for injection to work:**

- `vim.treesitter.start(chat_bufnr, "agentic")` must be called on the chat
  buffer (done in `ChatBuffer.start`; `agentic` is a markdown-parser
  clone whose `injections.scm` copies markdown's, so bash/zsh injection still
  fires). Falls back to `markdown` if the `agentic` language could not be
  registered.
- The zsh treesitter parser must be installed (bash is aliased to zsh via
  `vim.treesitter.language.register("zsh", "bash")` in `bootstrap.lua` as fallback)
- Comment extmarks land only on unfenced rows (`comment_rows` in
  `tool_call_layout.lua`), so they never override injected highlights
  (extmark default priority 4096 > treesitter priority 100)

Multi-line commands (containing `\n`) are split into separate lines within the
fence rather than escaped to literal `\n`.

## Tool kinds

`PiToolCalls.kind` maps a pi tool to a base kind (`ToolKind.PROTOCOL_KINDS`,
lowercase); other code mints CamelCase kinds on top (`SubAgent`,
`WebSearch`). Every kind lookup in the chat goes through
`ToolKind.normalise`; a case-sensitive lookup (e.g. of `"Read"` in
`auto_approve_kinds`) silently misses. Membership of `PROTOCOL_KINDS` tells
a base kind from a minted one (see `strip_kind_prefix` in
`ui/tool_call_layout.lua`). Every kind needs a `Glyphs.KIND` entry, or it
shows `Glyphs.KIND_DEFAULT`.

## Known limitations

### Buffer/disk divergence in diff matching

`ToolCallDiff.extract_diff_blocks` matches the edit's old text against the
file content to locate edit positions. `read_from_buffer_or_disk` returns
the loaded buffer when there is one, but the agent operates on disk, so
unsaved user edits or autoread lag make the two diverge. When the buffer
match fails, `extract_diff_blocks` retries against
`FileSystem.read_from_disk()` (bypasses loaded buffers). New diff code must
include this disk fallback.

`diff_jump.lua` adds a reverse match (locate the new text) for an edit that
has already been applied, where the old text is gone from the file.

### Slash commands

The plugin handles some commands itself (`LOCAL_COMMANDS` in
`session_manager.lua`: `/new`, `/clear`, `/compact`, `/context`,
`/rename`, `/delete`) and adds them to the completion list next
to the commands pi advertises (`on_commands`). pi expands a command only at
the start of the prompt message (`AgentSession.prompt`);
`PromptBlocks.command` classifies on line shape. The advertised list feeds
completion, and its `immediate` flag (pi source `extension`) selects the send
path: `AgentClient:send_command`, never deferred.

### Chat buffer is UI only — the model never reads it

The chat buffer is a client-side rendering artefact. On a load pi resumes
its own session file, not anything the client stored, and on a prompt the
model only sees the prompt content the client sends.

Consequence for feature design: anything that needs to reach the model
must travel in a prompt — either embedded in the next user prompt or via a
synthetic prompt turn. Text rendered into the chat buffer (status footers,
decorations, trailing annotations on tool-call blocks) is visible to the
user only, and does not survive a resume into the model's context.

There are two paths that use this asymmetry differently:

- **Path A — load: `AgentClient:load_session`.** The chat renders from
  the saved chat file, and `PiClient` starts pi on the saved session id
  (`--session`); pi replays nothing. `_history_to_send` is *not* set. Used
  by `SessionResume.resume`. Path B when pi cannot open the session (its
  session file is gone) and the chat file is readable.
- **Path B — re-create from history: `new_session({ history })`.** Used by
  Path A's fallback, `restart_session` and a fork
  (`_start_fork_from_history`; `PiClient` cuts no fork) (all through
  `replace_with_history`, which also replays the saved messages into the
  chat buffer), and `renew_session` (`session_recovery.lua`: same client,
  new session) after a usage limit. `new_session` stashes the history on
  `self._history_to_send`. On the first `send_prompt`,
  `ChatHistory.prepend_history_messages` (`ui/chat_history.lua`) injects
  them as text content blocks (`"User: …"`, `"Assistant: …"`,
  `"Assistant (thinking): …"`, `"Tool call (…): …\nResult:\n…"`) ahead of
  the user's prompt. The model sees one large user message — tool-call
  provenance is collapsed into prose, no native conversation state.

### Error classification reads the message text

`ErrorReport.format` classifies an error from its message text: embedded
Anthropic error JSON, then the usage-limit reset clause. pi's errors carry
no `data`.
