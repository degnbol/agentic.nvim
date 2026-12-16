# Plan: one shape for every collapsible chat item; no fold markers
Status: draft
Priority: P3
Depends: FEAT-inline-tool-body.md

## Relevant files
- `lua/agentic/ui/message_writer.lua`:
  - collapsed regions: `render_collapsed_region`, `collapsed_region_lines`, `_decorate_collapsed_region` (`Folds.NS_TITLED`), `_append_collapsed_region`, `_place_collapsed_region`, `flush_thought_run`, `write_folded_row`
  - notices: `write_notice` (`fold_body` fence, the notice fold), `write_agent_note`, `notice_at` (`height = #layout.lines`)
  - folds: `NS_FOLD_ANCHORS`; fields `folds`/`BlockFold`, `_rebuild_armed`, `_replay_held`, `_hold_reveals`, `_pending_fold_ops`, `_fold_states`, `_scroll_owed`'s fold path; `hold_tool_call`, `_sync_tool_call_fold`, the fold branch of `_schedule_follow`; `_render_block_folds`, `_queue_fold`, `_place_fold_anchor`, `_queue_fold_op`, `_drop_block_folds`, `_sync_block_folds`, `_settle_block_folds`, `_write_status_and_settle_folds`, `_rebuild_folds_after_insert`, `replay_folds`, `flush_pending_fold_ops`, the `BufWinEnter` `replay_folds` call; `Folds.NS_TITLED` in `_paint_tool_call_block` and `_rerender_tool_call_block`
- `lua/agentic/ui/permission_manager.lua` — the `reveal` argument to `hold_tool_call`
- `lua/agentic/utils/buf_helpers.lua` — `recompute_folds`, `set_fold`
- `lua/agentic/session_manager.lua` — `_on_compaction`; `lua/agentic/pi/pi_transcript.lua` — the replayed compaction notice
- `lua/agentic/ui/tool_call_layout.lua` — `HEADS` (command fences, `fold_next`), `assemble` (`-fold`, `-foldnext`, `Layout.folds`, `Layout.titled`), `collapsed_header`
- `lua/agentic/ui/folds.lua`, `queries/agentic/folds.scm`, `queries/agentic/injections.scm` (strips `-fold`)
- `lua/agentic/ui/chat_buffer.lua` — `ChatBuffer.win_opts()` (`foldmethod`, `foldexpr`, `foldtext`, `foldlevel`, `foldminlines`)
- `lua/agentic/ui/fence_rows.lua` — strips `-fold`/`-foldnext`
- `lua/agentic/ui/permission_highlight.lua` — reads the block's `command_offset`, not the command fence
- `lua/agentic/config_default.lua` — the fold docs at `tool_call_display`; `doc/agentic.txt` (`zo`/`za`, "fold closes")
- `.claude/rules/session-isolation.md` — the `_rebuild_folds_after_insert` exception
- `CLAUDE.md` § Chat-buffer rendering and folding; skills `rendering` (§ Region layout, § Fence info-strings, § Body folding), `follow` (§ Write path), `session-lifecycle`
- `notes/REFACTOR-collapsed-region-layout.md`, `notes/FEAT-gutter-identity.md` (§ Foldable prose regions builds on `folds.scm`)

## Background
The chat shows collapsible content in several shapes:
- a tool call block: head, command fence (`-foldnext`), body fence
  (`-fold`), footer;
- a collapsed region: thinking runs and folded rows (system prompts), each
  a title and a `markdown-fold` body;
- a notice with a `fold_body` (agent messages, compaction).

Each shape has its own writer, fence step and fold step. After
`FEAT-inline-tool-body.md`, tool call bodies have one shape: a head row, a
footer, and a body shown by a placement. This plan gives every collapsible
item that shape and removes the plugin's folds.

The chat stays one markdown document in this plan, so heads keep their
`##`/`###` level and `MarkdownGuard`, and an inline body keeps its fence.
`REFACTOR-chat-markdown-regions.md` then takes every row that is not a
prompt or an agent message out of markdown, with the heading levels and the
guards.

The execute and search command is part of the body. A permission request
opens the body in every placement (`FEAT-inline-tool-body.md`), so
`PermissionHighlight` works on the body's command rows.

## Changes
1. Item registry: `NS_ITEM_HEADS`, one extmark per item head, and a
   `table<mark_id, agentic.ui.Body>` on the `MessageWriter`. Tool calls
   register there too. `toggle_body`'s range lookup reads `NS_ITEM_HEADS` in
   place of `NS_TOOL_BLOCKS`.
2. Head text: the item's title. An execute or search head shows the
   model's description, else the command's first line; an untitled thinking run is `Thinking`. A body of one row is the head; it has no
   `Body`.
3. `config_default.lua`: `bodies.placement` keys also `thinking`,
   `system_prompt`, `notice`.
4. `message_writer.lua`: thinking runs, folded rows and notices with a `fold_body` write a head row and give the
   body to a `Body`. Remove `render_collapsed_region`,
   `collapsed_region_lines`, `_decorate_collapsed_region`,
   `_append_collapsed_region`, `_place_collapsed_region` and the
   `fold_body` fence and fold in `write_notice`. `notice_at` takes the new
   height.
5. `tool_call_layout.lua`: the execute and search command leaves `HEADS`
   for the first body section. Remove `fold`, `fold_next`, `Layout.folds`,
   `Layout.titled` and the marker step in `assemble`. An inline body keeps
   its fence, with the section's language and no marker.
6. Remove every fold path listed under Relevant files in
   `message_writer.lua`, the `reveal` argument in `permission_manager.lua`,
   `BufHelpers.recompute_folds` and `set_fold`, `folds.lua`, `folds.scm`,
   `Folds.NS_TITLED`, and the `-fold` stripping in `injections.scm` and
   `fence_rows.lua`. `ChatBuffer.win_opts()`: drop `foldexpr`, `foldtext`,
   `foldlevel`, `foldminlines`; `foldmethod = "manual"`, so user folds
   (`zf`) still work.
7. Heads of the new items (thinking runs, folded rows) are `###` rows through `collapsed_header`, as tool heads are.
   Notice heads stay `##`.
8. `session-isolation.md`: remove the `_rebuild_folds_after_insert`
   exception.
9. Docs:
   - `CLAUDE.md`: the chat has only user folds; the fold-aware viewport
     math in `buf_helpers.lua` stays for them.
   - Rendering skill: § Body folding goes; § Region layout and § Fence
     info-strings lose the command fence and the fold markers.
   - Follow skill § Write path: remove the fold-op hand-off.
   - `config_default.lua` option docs and `doc/agentic.txt`.
   - `FEAT-gutter-identity.md` § Foldable prose regions: it builds on what
     this plan removes; mark it.
10. Delete `notes/REFACTOR-collapsed-region-layout.md`: this plan replaces it.
11. Tests: remove `ui/folds.test.lua` and
    `tests/integration/test_insert_mode_folds.lua`; change the fold
    assertions in `message_writer.test.lua`, `tool_call_layout.test.lua`,
    `buf_helpers.test.lua`, `session_resume.test.lua`,
    `tests/integration/test_follow.lua` and
    `test_render_anywhere.lua`. Add: one head per item type, the range
    toggle over mixed item types.

## Expected outcome
- Every collapsible item is one head row (and a footer for tool calls), and
  `toggle_body` opens its body in the item type's placement.
- The chat buffer has no plugin folds.

## Non-goals
- Agent prose and user prompts as bodies.
- Code fences in agent prose: they stay markdown.
- Rows outside markdown, heads without a heading level, the breadcrumb:
  `REFACTOR-chat-markdown-regions.md`.

## Open questions
