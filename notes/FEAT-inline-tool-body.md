# Plan: inline and float_inline tool call bodies, without folds
Status: draft
Priority: P3
Depends: FEAT-tool-body-placement.md

## Relevant files
- `lua/agentic/ui/body.lua`, `lua/agentic/ui/body_placement.lua` — from `FEAT-tool-body-placement.md`
- `lua/agentic/ui/tool_call_layout.lua` — `M.build`, `assemble` (fences, fold markers, `Layout.folds`, `Layout.titled`)
- `lua/agentic/ui/message_writer.lua` — `_rerender_tool_call_block` (`shift_across_block`, `NS_TOOL_BLOCKS` range), `_render_block_folds`, `_queue_fold`, `_own_edit`, `_schedule_follow`
- `lua/agentic/ui/line_numbers.lua` — from plan `diff-line-numbers` (plan store)
- `lua/agentic/ui/folds.lua`, `queries/agentic/folds.scm` (`-foldnext` needs a `console` fence after it), `queries/agentic/injections.scm`
- `lua/agentic/ui/fence_rows.lua`, `lua/agentic/utils/text_wrap.lua` (`safe_fence`)
- `lua/agentic/config_default.lua` — `tool_call_display.*_max_lines`
- `:h nvim_buf_set_extmark` (`virt_lines`, `virt_lines_above`), `:h nvim_open_win` (`bufpos`), `:h 'smoothscroll'`
- Skills: `rendering`, `follow`

## Background
After `FEAT-tool-body-placement.md`, a body lives in its own buffer, and
the window placements show that buffer. `inline` still writes the body into
the chat as a fenced, folded code block, so the fold code stays for it.
This plan adds two placements that show a body in the reading flow
without folds:

- **A. `float_inline`.** Open the body: a `virt_lines` extmark of blank
  lines makes room in the chat under the head, and a float with
  `relative = "win"` and `bufpos` at the head row shows the body buffer over
  that room. The chat buffer holds no body text.
- **B. `inline`, copy on open.** Replaces the current `inline`. Open the
  body: build the block again with its body sections, through
  `_rerender_tool_call_block`; close: build it again without them. That
  path already shifts the row-tracked prose state, grows the
  `NS_TOOL_BLOCKS` range and applies highlights and line numbers. A closed
  body is not in the chat buffer. The chat is still one markdown document,
  so the body rows keep a fence (`safe_fence`): unfenced output would change
  the parse of every row after it. The fence keeps each section's language
  (`text` for a diff, `console` for output, `markdown` for prose) and has no
  fold marker. `REFACTOR-chat-markdown-regions.md` takes tool blocks out of
  markdown.

What is known: B is native buffer text, so the cursor, `/`, yank and
scrolling work in the chat. A needs focus moved into the float for those.
B's open and close are chat edits, so they go through `_own_edit` and
`_schedule_follow`. A adds and removes one extmark.

What is not known can make either one unworkable, so the plan starts with a
spike.

## Changes
### Spike
1. A throwaway branch with both candidates for `execute` output, measured
   in a chat with 200+ tool calls. For each, record:
   - a block partly in view at the top edge and at the bottom edge: what
     the float shows, and whether it covers the winbar or the input window;
   - scroll steps with `<C-e>`, `<C-d>` and the mouse, with and without
     `'smoothscroll'`, using `virt_lines` under the head and
     `virt_lines_above` on the row after it;
   - the anchor row inside a closed fold, and the chat window hidden and
     shown again;
   - two windows on one chat: A's `virt_lines` room shows in both, its float
     in one;
   - streamed output that grows the body while it is open;
   - 20 open blocks, opened with one range toggle: redraw time
     (`:profile` around a scroll); for B, the open is one batched edit;
   - follow: does the chat stay at the bottom while a body grows?
   - B: body rows that are markdown-shaped (`---`, ```, `#`, `|`) inside the
     fence.
2. Record the result in this note, then replace this section. A candidate
   the spike shows unworkable is dropped from the plan.

### After the spike
3. `body_placement.lua`: `InlinePlacement` (B) and `FloatInlinePlacement`
   (A). A range toggle opens its blocks in one pass. Both close only on the
   toggle.
4. Permission requests: the request step of `FEAT-tool-body-placement.md`
   also opens `inline` and `float_inline` bodies, so an execute or edit
   request shows its command or diff with every placement.
5. `:AgenticBody {kind} {placement}` also moves the blocks already
   written: close in the old placement, open in the new one.
6. `assemble` and `message_writer.lua`: an `inline` body is written with no
   fold marker and no fold anchor. The command fence of execute and search
   gets `-fold` past one drawn row, in place of `-foldnext`, because the
   body fence after it is no longer `console`.
7. `folds.scm`, `injections.scm`, `folds.lua`, `FenceRows`: remove what only
   tool call bodies use. Keep what the collapsed regions and the command
   fences use.
8. Tests: open and close of an inline body (rows, prose-row shift, line
   numbers), a range open as one edit, a permission request on an inline
   body, the `float_inline` room and float.
9. Rendering skill: § Fence info-strings and § Body folding lose their tool
   call body rows.

## Expected outcome
- An `inline` or `float_inline` body opens and closes under its head with
  `toggle_body`, also over a range.
- A closed body costs no buffer lines and no fold.
- No tool call body has a fold.

## Non-goals
- Changing the `float`, `preview`, `split` and `tab` placements.
- Search across bodies.
- Collapsed regions, notices and command fences:
  `REFACTOR-chat-item-shape.md`.

## Open questions
