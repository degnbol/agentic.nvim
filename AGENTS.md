# agentic.nvim

Neovim plugin providing AI chat interface to pi (its RPC mode).
UI in lua, harness (extension) in TypeScript for pi.

- LuaJIT 2.1 (Lua 5.1)
- `goto`/`::label::` forbidden (Selene parser limitation)
- Never use `vim.notify` directly — use `Logger.notify`
- Logger has only `debug()`, `debug_to_file()`, and `notify()` — no warn/error/info

Backwards compatibility is not a priority before a proper release.

Don't invent UI elements, reminders, notifications, texts, that a human didn't specify when another visual element already implies what the new design would indicate.

Don't come up with creative workarounds (e.g. hijacking events): don't fight vim, lean into it.

In a similar vain, do not change or set opts (`'number'`, `'signcolumn'`, etc.) and do not link them or fight their behaviour.
Vim opts are settings a user decides, not something a plugin controls.

## You are running through this plugin

When working in this repo, you are hosted by agentic.nvim itself, on pi.
Anything that depends on the host (slash command interception, permission
flow, which commands are advertised) follows the plugin's pi path, not a
TUI path.

## Session isolation

Session isolation rules (no module-level shared state, buffer-local keymaps,
`vim.b`/`vim.w` scoping, namespace lifecycle) live in `.claude/rules/session-isolation.md`.

## Validation
```bash
make validate
```
Outputs one line per check (exit code + log path).

## Session store

The plugin stores no session: a chat is a view of one pi session, saved by
pi (`~/.pi/agent/sessions/`). Lua reads a session through pi's RPC
(`get_entries`) and lists sessions with `pi/session-summary.ts`.

## Chat-buffer rendering and folding

Tool call blocks, code-fence widths and info-strings, search highlighting, and
body folding — see the `rendering` project skill. Per-site rationale (sign
extmarks, status footer writes, fold-anchor scheduling, priority numbers) lives
in docstrings at the relevant functions in `tool_call_{layout,renderer}.lua`,
`message_writer.lua`, `extmark_block.lua`, `theme.lua`, and the
`queries/agentic/*.scm` files. The chat buffer always has folds; any viewport,
scroll, or cursor math must be fold-aware (`:help nvim_win_text_height()` counts screen rows).

## Session lifecycle, cross-turn state, and header pipeline

Three closely related areas — all covered by the `session-lifecycle` project skill.
Load that skill before editing `session_manager.lua`, `pi/pi_transcript.lua`, or
`window_decoration.lua`. It documents: the session load race conditions
and their `_loading`/`_session_epoch`/`destroyed` guards; the MessageWriter
cross-turn flag hazards (which flags exist, where each resets); and the header
state pipeline (`WindowDecoration.set_header()` → `vim.b[buf].agentic_header`
→ `AgenticHeadersChanged` autocmd → external plugins).

## Follow and attention notifications

See the `follow` project skill for the two modes (user control vs
following), the write path, and how attention glyphs depend on follow.
The discipline rule worth holding in your head: any new method that writes
to the chat buffer must call `_schedule_follow(bufnr)` and write through
`_own_edit`. User-facing: `:h agentic-follow`.

## Input buffer completion

Completion for `/` and `@` uses an in-process LSP server (`lua/agentic/completion/lsp_server.lua`).
Design rationale (why LSP over completefunc, why `@` directory walk is reimplemented,
multi-tabpage client reuse) is documented in that file's module and function docstrings.
Syntax highlighting for `/command` and `@path` uses `syntax/AgenticInput.vim` and
`syntax/AgenticChat.vim`; the line-start-only slash highlight rationale is in a comment
in `AgenticChat.vim`.

## Keymaps and configuration

Which entry point a new action gets (slash command, ex command, `<Plug>`
map, keymap, Lua API, pi extension command): the `entry-points` project
skill.

All user-configurable options live in `config_default.lua`. Keymaps are grouped
by scope: `keymaps.widget` and `keymaps.prompts` (all Agentic buffers),
`keymaps.prompt` (input only), `keymaps.agent` (read-only buffers).

Keymap values use `BufHelpers.multi_keymap_set` which accepts a string, a list
of strings, or a list of `{ key, mode = ... }` tables for multi-mode bindings.
All widget keymaps are applied as buffer-local maps in `ChatWidget:_setup_keymaps`
over every buffer in `self.buf_nrs`.

## Prompt dispatch

A submit splits into blocks (`lua/agentic/utils/prompt_blocks.lua`): one line
per `/command`, each run of other lines as prose. `InputDispatch:submit`
dispatches the first block and tags the rest as queued regions;
`SessionManager:_drain_queue` takes one block per benign gate-clear edge.
Command-ness is line shape, never membership of the advertised list (measured
provider interception behaviour: `provider-system` skill). Per-site rationale —
the escape hatch that lets the kind be re-derived from the text, the
once-per-submit state that moved to the first prose block, `async` local
commands, the session-ending confirm — is in docstrings on
`PromptBlocks.command`, `_handle_input_submit_inner`, `LOCAL_COMMANDS` and
`_confirm_queued_command`.

## Permission decision

Every tool call's permission is decided by the pi extension in
`pi/permissions/` (TypeScript, bundled into `pi/dist/` by `make pi-build`);
Neovim only shows its prompts and records. See the `permissions` project
skill for the check order, the shell walk, the rules, `/grant` and the
records. Neovim's side: `PiPermission`, `PermissionManager` (queue, float,
keys) and `PermissionFloat`.

## Provider client

Event pipeline, client handlers, tool-call lifecycle, execute rendering,
and pi quirks live in the `provider-system` project skill. Load it before
any work in `lua/agentic/pi/` or `agent_client.lua`.

## Testing

Test framework, file locations, and how to run tests are in `.claude/rules/tests.md`.