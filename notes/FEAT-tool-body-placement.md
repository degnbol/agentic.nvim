# Plan: tool call bodies in their own buffers, with a placement per kind
Status: draft
Priority: P3
Depends: REFACTOR-pi-only.md, plan-store:diff-line-numbers

## Relevant files
- `lua/agentic/ui/tool_call_layout.lua` — `M.build` (body dispatch: `rejected_body`, `diff_body`, `reason_section`, `BODIES`), `HEADS` (execute and search command fences with `fold_next`), `Section`, `assemble` (fence rows, the `""` footer row)
- `lua/agentic/ui/tool_call_renderer.lua` — `apply_block_highlights`, `apply_diff_highlights`, `apply_status_footer`
- `lua/agentic/ui/message_writer.lua` — `write_tool_call_block`, `update_tool_call_block`, `set_output_tail`, `_rerender_tool_call_block`, `reset`, `_views[win]`
- `lua/agentic/session_manager.lua` — `destroy`, `_reset_conversation`, `_bind_fork_keymaps` (the `placement.mods` pattern), `_spawn_agent` (`windows.agents.auto_open`)
- `lua/agentic/ui/chat_widget.lua` — `prev_prompt`/`next_prompt` maps, `destroy`
- `lua/agentic/ui/agents_panel.lua` — the doubled-key operator map (`d` → `g@`, `dd` → `g@_`)
- `lua/agentic/ui/input_dispatch.lua` — the `'operatorfunc'` registry
- `lua/agentic/ui/line_numbers.lua` — from plan `diff-line-numbers` (plan store)
- `lua/agentic/ui/diff_jump.lua` — `open`, `set_goto_file_keymaps`
- `lua/agentic/ui/permission_manager.lua`, `permission_float.lua` (zindex)
- `lua/agentic/session_registry.lua` — `SessionRegistry.current()`
- `lua/agentic/config_default.lua` — `tool_call_display`, `keymaps`, `windows.agents.auto_open`
- `.claude/rules/session-isolation.md`
- `:h nvim_open_win` (`bufpos`, `split`), `:h nvim_open_tabpage()`, `:h :pbuffer`, `:h setloclist()`, `:h 'operatorfunc'`, `:h g@`
- Skills: `rendering`, `follow`, `session-lifecycle`

## Background
A tool call body (a diff, command output, search results) is written into
the chat buffer as a fenced code block with a fold. The pi session already
holds each tool call record, and the chat buffer is a render of it, so a
body does not have to live in the chat.

The design splits what a body is from where it shows:

| Layer | Job | Implementations |
| --- | --- | --- |
| Content | record → sections (rows, highlights, ANSI spans, matches, file line numbers) | the body dispatch in `M.build` |
| Placement | where the content shows | one per placement, for every kind |

The cost grows as kinds + placements, not kinds × placements. The content
goes into a body buffer: one scratch buffer per tool call, created when it
is first shown. A window only shows that buffer, so focus, `/`, yank and
`'statuscolumn'` work natively, and a window that shows it updates when
the buffer changes.

Placements, from most to least tied to the chat:
- `inline`: the body in the chat, as now. This plan keeps the current code
  path; `FEAT-inline-tool-body.md` replaces it.
- `float`: a float over the chat window, anchored under the block's head
  row (`relative = "win"`, `bufpos`), like a hover float. It covers the
  chat text under the head. A range opens one float per block. A float
  stops above the head of the next open float, so every open float's head
  stays in view; the rest of a body is reached by scrolling inside it.
- `float_inline`: a float in room reserved with `virt_lines`:
  `FEAT-inline-tool-body.md`.
- `preview`: the preview window, one per tab page, closed with `<C-w>z`,
  sized by `'previewheight'`. Ephemeral: each open replaces what it showed.
- `split`: a new split window.
- `tab`: a new tab page.
- A Lua function: the user's own placement, for example their diff setup.

`preview`, `split` and `tab` differ only in how the window opens, so they
are one class. A range opens one window: it shows the first body, and the
window's location list holds one entry per body in the range, so `]l`/`[l`
in that window cycle the range and `:lopen` lists it. A location list takes
buffer numbers, so body buffers need no names, and it is window-local, so
two sessions in one tab page do not share it. The buffer list is not used:
`]b`/`[b` walk all the user's buffers.

No placement moves focus: not the toggle, and not a permission request.

With any placement but `inline`, the chat keeps the head sections: the head
row, the command fence of execute and search, and the footer. The footer
gets a summary of the body, such as `412 lines` or `+12 −3`. A command
fence has `-foldnext` today, which folds it through the output fence. With
no output fence after it, it gets `-fold` when it has more than one drawn
row, and no fold otherwise (`Folds.levels` forms no one-row fold).

## Changes
1. `tool_call_layout.lua`:
   - `M.head_sections(call) -> Section[]`: `HEADS`.
   - `M.body_sections(call) -> Section[]`: the body dispatch now in
     `M.build`.
   - `M.body_summary(sections) -> string|nil`: the footer summary.
   - `M.build` joins them for `inline`. For another placement it takes the
     head sections only, and a command fence's `fold_next` becomes `fold`
     past one drawn row.
   - `assemble(sections, opts)`: `opts.fenced = false` joins the sections
     with no fence rows, no fold markers and no footer row. Body buffers use
     it.
2. New `lua/agentic/ui/body.lua`, class `agentic.ui.Body`, one per tool
   call, held by the tool call's `MessageWriter.ToolCallBlock`:
   - `Body:new(session_id, head_text)`.
   - `Body:set_content(sections)`: keeps the sections. When the buffer
     exists, writes them into it.
   - `Body:ensure_buffer() -> integer`: creates the buffer on first call:
     `buftype = "nofile"`, `bufhidden = "hide"`, `buflisted = false`,
     `swapfile = false`, `modifiable = false`, `vim.b.agentic_session_id`.
     Writes the `assemble(sections, { fenced = false })` layout through
     `Renderer.apply_block_highlights(bufnr, 0, layout)` and
     `apply_diff_highlights`, so file line numbers come from
     `LineNumbers.mark`. When every section has one language other than
     `text` and `console`, `vim.treesitter.start(bufnr, lang)`.
   - `Body:destroy()`: wipes the buffer.
3. New `lua/agentic/ui/body_placement.lua`, class
   `agentic.ui.BodyPlacement`:
   - `open(bodies: agentic.ui.Body[], ctx)`, `close(body)`,
     `is_open(body) -> boolean`, `relayout()`. `ctx` holds the current
     window (a chat can show in more than one) and each body's head row.
   - The writer keeps open placements in a `table<winid, …>`, as
     `_views[win]`. Not `vim.w`: a table with extmark-id keys reads back as a
     list padded with `NIL`.
   - `FloatPlacement`: per body,
     `nvim_open_win(bufnr, false, { relative = "win", win = ctx.win, bufpos = { head_row, 0 }, … })`,
     zindex below the permission float's. Height:
     `min(#rows, bodies.float_max_height, gap)`, where `gap` is the screen
     rows between this head and the next open float's head
     (`nvim_win_text_height`, so folds and wrap count), less the border rows
     when the float has one. `relayout()` sets heights again; it runs on
     open, close, `WinResized`, `WinScrolled`, and a chat edit between two
     open heads. A float whose head row is out of the window's view is set
     `hide = true` until it is in view again (a `bufpos` float is clamped to
     the window edge, not hidden). Closed by the toggle, by
     `keymaps.body.close` (`q`) inside it, and by `keymaps.agent.close_bodies`
     (`<Esc>`) in Normal mode in the chat, which closes all the window's
     body floats. Not by `CursorMoved`, which is too common an event, and
     not by a mode change: `g@` and Visual mode are how the range toggle
     works.
   - `WindowPlacement`, without moving focus:
     - `split`: `nvim_open_win(bufnr, false, { split = …, win = ctx.win })`,
       the side from the variant's `placement.mods` (as `fork`), else
       `'splitbelow'`/`'splitright'`;
     - `tab`: `nvim_open_tabpage(bufnr, false, …)`;
     - `preview`: `:pbuffer` (it keeps the current window, checked on 0.12).

     Shows the first body, then `setloclist(win, items)` with one item per
     body (`{ bufnr, lnum = 1, text = head_text }`). A `BufWinEnter` autocmd
     on body buffers sets the window options (`'statuscolumn'` =
     `LineNumbers.column`, the `winbar` = head text), because `]l` changes
     the buffer in that window.
   - `FunctionPlacement`: calls `fun(bodies, ctx)` once per open. The
     function owns what it opens; its windows update with the buffers.
4. `message_writer.lua`: for a kind whose placement is not `inline`,
   `write_tool_call_block` writes the head sections and the footer with the
   summary, and gives the body sections to the `Body`.
   `update_tool_call_block` and `set_output_tail` do the same; an open
   float gets `relayout()`.
5. Teardown: `SessionManager:destroy` closes every open placement and
   destroys every `Body` before its other steps, also with no session id
   (`_reset_conversation` runs only with one). A `BufWinLeave` of the chat
   buffer closes that window's floats.
6. Range toggle: `toggle_body` is an operator (`'operatorfunc'`, `g@`), so
   every motion, mark and count works (`<key>[[`, `<key>'a`). The key
   twice (`<key><key>`, mapped to `g@_`) toggles the block at the cursor,
   as `agents_panel.lua` maps `dd`; in Visual mode the key toggles the
   blocks in the selection. The blocks are the `NS_TOOL_BLOCKS` marks over
   the range (`nvim_buf_get_extmarks` with `overlap = true`). A range of
   blocks that are partly open opens all of them, as `zo` on a Visual range
   does. Blocks are grouped by their kind's placement, and each group is
   one `open` call.
7. `chat_widget.lua`: `prev_prompt`/`next_prompt` also in `o` and `x`
   modes, so `<key>[[` stops at the previous prompt, not at the first
   column `{` that the built-in `[[` finds.
8. `config_default.lua`:
   - `bodies = { placement = { default = "inline" }, float_max_height = 20 }`.
     `placement` is keyed by kind (`execute`, `read`, `edit`, `search`,
     `other`); values `inline`, `float`, `float_inline`, `preview`, `split`,
     `tab` or a function. The default is today's behaviour. `float_inline`
     is valid after `FEAT-inline-tool-body.md`.
   - `bodies.auto_open = { default = true }`, keyed by kind: a body opens
     in its placement when it is written live, outside a replay, as
     `windows.agents.auto_open` opens the agents panel. It opens only
     when its rows are within the kind's `tool_call_display` threshold
     (`search_max_lines`, `execute_max_lines`, `other_max_lines`; a
     created file `create_max_lines`; an edit diff always), which keeps
     today's `inline` behaviour. `false` gives a chat that shows bodies on
     demand only. A replayed body opens only on the toggle.
   - `keymaps.agent.toggle_body = "<localLeader>o"`, with the `fork`
     variants: `<C-w>` before it opens in a split, `<C-w>g` in a tab page,
     whatever the kind's placement.
   - `keymaps.agent.close_bodies = "<Esc>"`, `keymaps.body.close = "q"`.
9. `:AgenticBody {kind} {placement}` sets one kind's placement for the
   current session (`SessionRegistry.current()`), in a field of that
   `SessionManager`; it does not change `Config`. It applies to blocks
   written after it; `FEAT-inline-tool-body.md` moves blocks already
   written.
10. Permission requests: a request for a call whose body is not `inline`
    opens the body in the kind's placement, through the same `open` as the
    toggle. The answer closes it, unless it was open before the request.
11. `diff_jump.lua`: `DiffJump.set_body_keymaps(bufnr, body)` for a body
    buffer; the target is `LineNumbers.at(bufnr, row)` and the body's path.
    In a float, the float closes first and `DiffJump.open` runs from the
    chat window, so the file does not open inside the float.
12. Tests: `assemble` with `fenced = false`; `Body` buffer creation and
    content; float heights with several open; the range operator over
    `[[`, a Visual range and `<key><key>`; teardown with and without a
    session id; a permission request opening and closing a body.
13. `doc/agentic.txt`: the `bodies` options, the operator, the command.
    Rendering skill: the two layers and where a non-inline body lives.

## Expected outcome
- With `placement = { execute = "float" }`, an execute call shows its head,
  its command and a footer such as `✔ completed · 412 lines`. The key
  opens the output in a float under the head. `/` and yank work inside it,
  and `q` closes it.
- `/` in the chat searches the chat text only: a body that is not `inline`
  is not in the chat buffer.
- `<key>[[` opens the bodies of every call since the last prompt. With
  `float`, each float ends above the next open float's head.
- With `preview`, `split` or `tab`, `<key>[[` opens one window, and `]l`/`[l`
  in it cycle the bodies of the range.
- `<C-w>` + the key opens a body in a split, `<C-w>g` + the key in a tab
  page.
- Streamed output updates an open body.
- An edit body shows file line numbers in every placement.
- With the default config, a live chat looks as it does now. A replayed
  chat shows its bodies closed.
- With `auto_open = { edit = false }`, an edit shows its head and footer
  only until the toggle.

## Non-goals
- A new `inline` implementation and removal of the fence and fold code:
  `FEAT-inline-tool-body.md`.
- Search across bodies, or scoped to bodies or to the chat outside them.
- Collapsed regions that are not tool calls: `REFACTOR-chat-item-shape.md`.

## Open questions
