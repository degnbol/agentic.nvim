# Plan: no error reported only through `Logger.debug`
Status: reviewed — blocked on open questions 1 and 2 (items 1 and 6 wait on them); items 2-5, 7-8 ready
Priority: P2

## Relevant files
- `notes/AUDIT-edge-cases.md` (4.28)
- Rule: `pcall` requires visible error handling; silent `pcall` only for cleanup of already-invalid state
- `lua/agentic/utils/ansi.lua`, `lua/agentic/ui/chat_widget.lua`, `lua/agentic/ui/chat_buffer.lua`, `lua/agentic/utils/grep_regex.lua`, `lua/agentic/ui/permission_manager.lua`, `lua/agentic/ui/tool_call_renderer.lua`, `lua/agentic/ui/message_writer.lua`, `lua/agentic/ui/floating_message.lua`, `lua/agentic/utils/git_files.lua`, `lua/agentic/bootstrap.lua`, `lua/agentic/utils/buf_helpers.lua`
- Tests: `lua/agentic/ui/permission_manager.test.lua`
- Skills: `rendering`, `permissions`

## Background
Each listed `pcall` was checked against the code. Two outcomes:
- **The call cannot fail on valid input** → the `pcall` goes. A failure is then a bug and raises. Where the raise lands decides what the user loses:
  - Chat-buffer writes run in `MessageWriter:_own_edit` → `BufHelpers.with_modifiable` (`buf_helpers.lua:21-35`): ERROR notify, and the rest of the edit callback is skipped.
  - A `vim.schedule` callback or an autocmd shows a Neovim error message; the rest of that callback is skipped.
- **The call can genuinely fail** → the error is shown with `Logger.notify`.

Facts that decide the cases below (Neovim 0.12.6 runtime):
- `vim.treesitter.get_parser` returns `nil, err` when no parser can be made (`runtime/lua/vim/treesitter.lua:82-111`). It raises only for an invalid buffer.
- `vim.treesitter.start` raises when no parser can be made (`assert`, `treesitter.lua:460`). The `markdown` parser is bundled with Neovim (`lib/nvim/parser/markdown.so`), but see Open question 2 for the other ways `start` raises.
- `nvim_buf_set_lines` on a valid buffer with `modifiable` set does not fail outside textlock; on an unloaded buffer it loads it; it also succeeds from a `vim.schedule` callback while the cmdwin is open (tested headless).
- `nvim_buf_clear_namespace` raises only for an invalid buffer or a negative `line_start`; an end past the last line is accepted (tested headless).
- `nvim_buf_set_extmark` raises for a row or `end_col` out of range (tested headless).
- `nvim_buf_del_extmark` returns `false` for a missing id; it raises only for an invalid buffer.

## Changes

### Removed pcalls
1. **`ansi.lua:317-334`** — see Open question 1. The spans' columns match the lines written, but the start row is found by scanning the buffer for a `console` fence (`tool_call_renderer.lua:1565-1572`, `:1612-1618`; the second pattern `^`+console$` misses a `console-fold` fence and falls back to `start_row + 2`). A raise from `MessageWriter:write_tool_call_block` (`message_writer.lua:2699`) is caught by `with_modifiable`, not the subscriber `pcall`; it ends the `_own_edit` callback before the block's range extmark and `self.tool_call_blocks[id]` are set (`:2737-2749`), so the block is orphaned: every later update warns "Tool call update for unknown block" (`:2805-2812`). Today the same fault only mis-highlights.
2. **`chat_widget.lua:351-367`** — call `nvim_buf_set_lines` directly inside the `BufHelpers.with_modifiable` callback. `with_modifiable` already checks validity and notifies on error (`buf_helpers.lua:14-36`).
3. **`grep_regex.lua:547-554`** — drop the `pcall(vim.regex, …)` check in `translate`; keep `if not translation then return nil end`; delete the "A safety net" comment above it (`:546-547`). A pattern Vim rejects then reaches `regex_spans` (`tool_call_renderer.lua:498-502`), which already reports it as "Search highlight failed" (`:570-572`). Both `translate` callers (`tool_call_renderer.lua:1120`, `:1488`) feed only `extract_search_term_highlights`.
4. **`tool_call_renderer.lua:1976-1984`** (`clear_status_namespace`) and **`message_writer.lua:2995-3001`** — call `nvim_buf_clear_namespace` directly. The only caller of `clear_status_namespace` (`message_writer.lua:2986`) and the `:2995` call sit in the same callback after an unguarded `nvim_buf_get_lines` on the same buffer (`:2957-2958`), so the buffer is valid.
5. **`message_writer.lua:40`** — `local parser = vim.treesitter.get_parser(bufnr)`; keep `if parser`. Both callers (`:2758`, `:3120`) run after unguarded API calls on `bufnr`; a missing parser already gives `nil`, not an error.
6. **`pcall(vim.treesitter.start, …, "markdown")`** at **`chat_widget.lua:1377`**, **`:1442-1445`**, **`floating_message.lua:28`**, and the inner fallback at **`chat_buffer.lua:66`** (same call, not in the report) — see Open question 2.

### Notified errors
7. **`permission_manager.lua` `reject_and_cancel_remaining`** — its `Logger.debug` calls are the one difference from `cancel_requests`, which notifies. The two are one routine: close the prompt, answer the current request and record its cause, answer every queued request with nil and record `prompt-cancel`. Only the current request's option id and cause differ. One method replaces both copies:
   ```lua
   --- Close the prompt, answer the current request (if any) with `option_id`
   --- (nil: cancelled) and record `code` for it, then answer every queued
   --- request with nil and record `prompt-cancel`. A raising callback is
   --- reported with `Logger.notify` at ERROR and does not stop the others.
   --- @param option_id string|nil
   --- @param code agentic.PermissionCauseCode
   function PermissionManager:_resolve_all(option_id, code)
   ```
   `cancel_requests` becomes `self:_resolve_all(nil, "prompt-cancel")`. `reject_and_cancel_remaining` keeps its early return and its reject_once lookup, then calls `self:_resolve_all(reject_option_id, reject_option_id and "prompt-reject" or "prompt-cancel")`. Both `pcall`s stay (one throwing callback must not leave the other requests unresolved; an unresolved request locks the session: the comment above the `add_request` call in `SessionManager:_on_request_permission`). The notify text drops the "during cancel"/"during reject" suffix: "Permission callback error: " / "Queued permission callback error: ". The callback is `wrapped_callback` (in `SessionManager:_on_request_permission`), which runs plugin code that can raise. Not new noise: `cancel_requests` already notifies the same failure.
8. **`permission_manager.lua:843-848`** (`add_request`, not in the report) — a request without `toolCall.toolCallId` logs `Logger.debug` and returns `false` without calling `callback`, so the request is never answered and the session locks (`session_manager.lua:2265-2269`). Replace with `Logger.notify(…, vim.log.levels.ERROR)` and call `callback(nil)` (answers "cancelled", as `cancel_requests` does) before `return false`.

### No change
9. **`git_files.lua:130-132`** — done: `diff_hunks` notifies and returns `nil`.

### Tests
- `permission_manager.test.lua`: `reject_and_cancel_remaining` with a current and a queued callback that both raise → the current one gets the reject_once id, the queued one nil, and `Logger.notify` is called twice at ERROR. The `cancel_requests` describe and the existing `reject_and_cancel_remaining` cases (in "causes") pass unchanged.
- `permission_manager.test.lua`: `add_request` without `toolCallId` → `callback(nil)` and one ERROR notify.
- Run `make validate`.

## Expected outcome
- No `pcall` in the listed sites reports its error only through `Logger.debug`.
- A namespace clear on a bad buffer shows an error instead of a silent no-op; wrong ANSI rows and a markdown parser start failure per Open questions 1 and 2.
- A raising permission callback during reject-all shows an ERROR notification, as it already does during cancel.
- A permission request without a tool call id is answered "cancelled" with an ERROR notification instead of locking the session.

## Non-goals
- `_complete_request` (`permission_manager.lua:1093`) calls the callback without `pcall`; an error there already propagates.
- The unused `filetype` option of `FloatingMessage.show`.

## Open questions
1. **ANSI extmark failure (`ansi.lua:317-334`, item 1).** A raise from the write path loses the tool call's tracker (item 1). Options: (a) keep the `pcall`, keep applying the other spans, and `Logger.notify` the first error once per `apply_highlights` call — visible, render completes (same reason as item 7 keeps its `pcall`s); (b) remove the `pcall` and move `Renderer.apply_block_highlights` in `write_tool_call_block` after the tracker is registered, so a raise costs only the highlights; (c) remove the `pcall` as is and accept the lost tracker. Recommended: (a).
2. **Markdown parser start failure (item 6).** `start(…, "markdown")` raises when:
   - the parser is missing or unloadable. The code treats this as a supported state: `bootstrap.lua:24-40` falls back and reports it only through `Logger.debug` (`:35-37`, the defect class of this plan).
   - a `markdown` highlights query on the rtp does not parse (tested: a bad `queries/markdown/highlights.scm` → "Query error … Invalid node type"). This is independent of the bootstrap check.
   - Also: a user parser at `~/.local/share/nvim/site/parser/markdown.so` exists here and shadows the bundled one, so "bundled" does not guarantee which parser loads.

   A raise leaves state half-built: at `chat_widget.lua:1442-1445` (`_create_buf_nrs`, called at `:1031`) `self.buf_nrs` is never set and the created buffers leak, so the widget is unusable; at `:1377` (also run from a `BufReadCmd` autocmd, `:1048-1053`) it comes before `nvim_buf_attach` and `LspServer.attach`, so the `on_bytes` tracker and completion LSP are skipped; at `chat_buffer.lua:66` it skips the snacks image attach, and in `SessionManager:_reload_chat` (`session_manager.lua:693`) it falls between `message_writer:reset()` and the replay, leaving an empty chat; at `floating_message.lua:28` it comes before `nvim_open_win`. `FloatingMessage.show`'s only caller (`clipboard.lua:21`) uses the default `markdown` filetype.

   Options: (a) not supported — remove all these `pcall`s and the bootstrap fallback, so a missing parser fails at setup with one clear error (a query error still raises at each site); (b) supported, degraded — `bootstrap.lua` notifies WARN once, and the `start` sites stay guarded (a silent `pcall` whose cause was already notified; a query error stays silent); (c) remove the `pcall`s as drafted and accept the half-built state. Independent of these: bootstrap registers `AgenticChat` to `agentic` or `markdown` (`bootstrap.lua:31`, `:39`), so the `chat_buffer.lua:65-66` fallback could become one `vim.treesitter.start(bufnr)` call that infers the language from the filetype. The outer `pcall` at `chat_buffer.lua:65` stays under every option unless that change is made.
