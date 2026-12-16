# Plan: file line numbers on diff rows
Status: draft
Priority: P3
Depends: REFACTOR-pi-only.md

## Relevant files
- `lua/agentic/pi/pi_tool_calls.lua` — `edit_diff` (reads the file and builds one old/new pair over all replacements)
- `lua/agentic/ui/tool_call_layout.lua` — `M.build` (the file match, `call.head_line`), `diff_section` (the `unmatched` fallback), `hunk_rows`, `HighlightRange`
- `lua/agentic/ui/tool_call_diff.lua` — `extract_diff_blocks`, `minimize_diff_blocks`, `filter_unchanged_lines`
- `lua/agentic/ui/tool_call_renderer.lua` — `apply_diff_highlights`
- `lua/agentic/ui/message_writer.lua` — `ToolCallBase` (`hunk_ranges`), `cached_diff_blocks`, `_rerender_tool_call_block` (clears `NS_DIFF_HIGHLIGHTS` before `set_lines`), `reset`
- `lua/agentic/session_manager.lua` — `file_activity:record` reads `hunk_ranges`
- `lua/agentic/ui/chat_buffer.lua` — `ChatBuffer.win_opts()`
- `lua/agentic/ui/diff_jump.lua` — `compute_target`
- `lua/agentic/ui/tail_lines.lua` — `SIGN_WIDTH`, `virt_lines_leftcol`
- `.claude/rules/session-isolation.md` — the `InputDispatch._dispatches` exception
- `:h 'statuscolumn'`, `:h 'statusline'` (`%!`, `g:statusline_winid`)
- Skills: `rendering`

## Background
A diff row shows no file line number. With `'number'` on, the chat window
shows chat line numbers, which are in the thousands. The user cannot see
where in the file an edit happened. A move is worse: both sides hold the
same text.

Today `M.build` matches the diff in the file at each render. At the first
render the file is pre-edit, so `start_line` is right for the first hunk;
the new-side start of a later hunk also needs the line deltas of the hunks
above it, which `diff_jump` and `call.head_line` leave out. On replay the
file is post-edit: the match fails (one `unmatched` hunk over all of
old/new, not minimised) or finds the wrong place (in a move, the old text
still exists at the new position). Three fields hold forms of this fact:
`hunk_ranges` (post-edit ranges, which nothing fills), `cached_diff_blocks` (run time only) and
`start_line` (each render).

The pi client builds the old/new pair from the file text, so it knows where the pair starts in the pre-edit file. It puts
that line on the record when it creates the record. Hunks then come from
old/new alone, and every number is computed from the record: the same at
the first render and on replay.

### Column
The numbers go in `'statuscolumn'`, not in buffer text, so yank and `/`
give back file content. The column width must not follow the rows in view:
`'statuscolumn'` shrinks on each line-count change when no numbered row is
in view, and the chat's line count changes on every streamed write. So the
width is fixed per buffer: the digits of the largest number in it, on every
row. Before the first numbered row the column is `%s` alone, as now. The
sign column comes first, so the rails and kind glyphs stay in place.

## Changes
1. `message_writer.lua`: `ToolCallBase.diff_start?: integer`, the
   pre-edit line of the pair's first old row. It replaces `hunk_ranges`.
2. `pi_tool_calls.lua`: set `diff_start` when the pair is built.
3. `tool_call_layout.lua`, `M.build`: with `diff_start`, build the hunks
   from `{ start_line = diff_start, old, new }` through
   `minimize_diff_blocks`, with no file match. Check that
   `minimize_diff_blocks` gives each split hunk its own `start_line`. Each
   hunk's new start is its `start_line` plus the line deltas of the hunks
   above it. Without `diff_start` (sessions saved before), today's path, and
   no numbers. `call.head_line` takes the first hunk's new start.
4. `hunk_rows`: on each row's `HighlightRange`, `old_lnum` (`-` rows) and
   `new_lnum`: the new line of a `+` row, of the paired new line for a
   paired `-` row, or of the hunk's new start for an unpaired `-` row.
   The column shows `old_lnum` when set, else `new_lnum`; `new_lnum` is
   the jump target.
5. `session_manager.lua`: the `file_activity:record` call derives post-edit ranges from
   `diff_start` and the hunks.
6. New `lua/agentic/ui/line_numbers.lua`:
   - `NS_FILE_LINES`.
   - `LineNumbers.mark(bufnr, row, shown, target)`: one extmark on the row;
     a registry keyed by bufnr, then extmark id, holds both numbers and the
     buffer's widest number, which only grows.
   - `LineNumbers.at(bufnr, row) -> { shown: integer, target: integer }|nil`.
   - `LineNumbers.clear(bufnr, start_row?, end_row?)`: deletes the marks and
     entries in the range; with no range, the whole buffer, widest included.
   - `LineNumbers.column() -> string`: the `'statuscolumn'` expression. It
     runs in the current window's context (`:h 'statusline'` `%!`), so the
     buffer is `nvim_win_get_buf(vim.g.statusline_winid)`. Returns `%s`,
     then for `v:lnum` the shown number right-aligned to the widest width
     and a space. A row with no number, or `v:virtnum ~= 0`, gets the same
     width of spaces. With no numbered row in the buffer, `%s` alone.
   - A `BufWipeout` autocmd deletes the buffer's entry. The registry is
     bufnr-keyed module state because `'statuscolumn'` takes an expression,
     not a closure: add it to the exceptions in `session-isolation.md` next
     to `InputDispatch._dispatches`.
7. `tool_call_renderer.lua`, `apply_diff_highlights`: `LineNumbers.mark`
   for each row with numbers. `_rerender_tool_call_block` calls
   `LineNumbers.clear` over the block before `set_lines`, as for
   `NS_DIFF_HIGHLIGHTS`. `MessageWriter:reset` calls
   `LineNumbers.clear(bufnr)`.
8. `chat_buffer.lua`, `ChatBuffer.win_opts()`:
   `statuscolumn = "%!v:lua.require'agentic.ui.line_numbers'.column()"`.
9. `tail_lines.lua`: the tail's `virt_lines_leftcol` text starts at
   `SIGN_WIDTH`; pad it by the window's `textoff - SIGN_WIDTH` so it lines
   up with the chat text.
10. `diff_jump.lua`, `compute_target`: the target is `LineNumbers.at(…).target`;
    remove its walk over `filter_unchanged_lines`. A row with no mark keeps
    the `TextMatcher` path.
11. Tests: `hunk_rows` numbers (paired, unpaired, several hunks, create),
    `LineNumbers` (widest, clear, wrapped rows), `compute_target` from
    marks, replay of a saved record.
12. `doc/agentic.txt`: one line under the diff display.

## Expected outcome
- Each `-` row shows its old file line and each `+` row its new file line,
  in a column left of the text. A create shows 1 to n.
- A move shows the old number on the `-` row and the new number on the `+`
  row.
- The column width does not change while the chat streams.
- A replayed chat shows the same numbers. A diff from a session saved
  before this change shows none.
- A diff jump from a later hunk lands on its line.

## Non-goals
- A dedicated move rendering ("moved 12 lines up"). The two numbers show it.
- Numbers on context rows, read, search or execute output.
- Chat line numbers with `'number'` on: the `'statuscolumn'` replaces them.

## Open questions
