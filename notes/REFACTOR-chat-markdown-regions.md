# Plan: markdown only inside prompts and agent messages
Status: draft
Priority: P3
Depends: REFACTOR-chat-item-shape.md

## Relevant files
- `lua/agentic/bootstrap.lua` — the private `agentic` language, a clone of markdown
- `queries/agentic/highlights.scm`, `injections.scm` (no `injection.combined`, :1-4), `context.scm`, `images.scm`
- `lua/agentic/ui/chat_buffer.lua` — `start_highlighter`, `ChatBuffer.start` (highlighter over `get_parser(bufnr, lang)`, `conceal_lines` stripped), `CHAT_WINHIGHLIGHT`
- `lua/agentic/ui/message_writer.lua`:
  - units: `write_user_prompt`, `prompt_heading_lines`, `write_message_chunk`, the prose run, `_wrap_prose`, `close_fence`
  - heads and plain rows: `write_tool_call_block`, `write_notice`, `write_error_message`, `write_error_action`, `write_subagent_heading`, `write_fork_link`, `write_loaded_file`, `write_hook_row`, `_place_row`
  - the section break: `_mark_section_break`, `_take_section_break`, `_pending_section_break`, the skip in `_first_word`, `_insert_after`, the empty `###` in `write_message_chunk`
  - tree readers: `materialize_injections` (`get_parser`), `buffer_code_rows` (`parse()` with no range)
- `lua/agentic/utils/treesitter.lua` — `captures_in` (`trees()[1]`), `code_block_rows`, `highlight_trees`
- `lua/agentic/ui/fence_rows.lua` (`get_parser`), `lua/agentic/utils/dirty_rows.lua` (`parse()` with no range, `on_changedtree`)
- `lua/agentic/ui/tool_call_layout.lua` — `collapsed_header`; `lua/agentic/utils/markdown_guard.lua`; `lua/agentic/utils/text_wrap.lua` (`safe_fence`)
- `lua/agentic/ui/tool_call_renderer.lua` — `block_col_hl` (a string parse stamped as extmarks)
- `lua/agentic/ui/window_decoration.lua` — `set_header`, `render_header`
- nvim runtime `lua/vim/treesitter/languagetree.lua` — `LanguageTree:set_included_regions` (private), `LanguageTree:_parse_regions`, `LanguageTree:_edit`, `_get_injections`
- Outside the plugin: snacks.image (`get_parser(buf)`, `images.scm`), treesitter-context (`get_parser(bufnr)`); user config `lua/plugins/treesitter.lua` (treesitter-context on `AgenticChat`), `lua/plugins/lsp.lua` (`symbol-ls` on `AgenticChat`)
- Skills: `rendering`

## Background
The chat buffer parses as one markdown document. Every row is in that
parse, so a row that opens a block (an unclosed fence, `> `, `---` under a
line, `#`, `|`) acts on the rows after it, and every row that is not prose
needs a guard: `MarkdownGuard`, `safe_fence` and the fence labels on
bodies, `close_fence`, `FenceRows`, the empty `###` boundary. A text marker
of any kind has the same weakness: the agent or the user can write it.

After `REFACTOR-chat-item-shape.md` the chat has no plugin folds, and every
item that is not prose is a head row, a footer and a body. This plan makes
markdown apply only inside a prompt or an agent message, each parsed alone.
An unclosed fence then affects only the rest of its own message, which is
correct markdown. Every other row is plain text with extmark highlights, so
it needs no guard and no heading level.

Mechanisms:

| # | Mechanism | Verdict |
| --- | --- | --- |
| 1 | Today: one markdown document | the guards above |
| 2 | One markdown `LanguageTree` over regions set with `set_included_regions` | dropped: the API is private; `_edit` keeps only regions that have a parsed tree, so the plugin must set the full list on every chunk, which changes the count, drops every tree and makes every parse start again |
| 4 | Option 2 with regions in view only | the same as 2: `_parse_regions` already parses only the regions that meet the requested range |
| 7 | A long `markdown` fence around each prompt and message | dropped: a text marker, and every other row stays markdown |
| 3 | A small root grammar: blocks start at a boundary row that holds a sentinel character, concealed; an injection query injects markdown (or a body's language) per block | candidate |
| 5 | No buffer parser: each message is parsed from its string (`get_string_parser`, injections included) and its highlights stamped as extmarks | candidate |

Option 3 is how nvim itself keeps per-region trees: the parent's injection
pass owns the child regions on every parse. `get_parser(buf)` returns the
real parse, so treesitter-context, snacks.image and `:InspectTree` keep
working. Costs: a compiled parser built and installed with the plugin; the
sentinel is in yanked text and must be stripped from model and user text on
write; readers of the chat's markdown must walk child trees.

Option 5 needs no grammar. Costs: one extmark per capture; the marks are
stamped again on every rewrite of a message's rows (`_wrap_prose` and the
reflow at flush, `close_fence`, table realignment); a full string parse per
streamed chunk, O(message); replacements for what reads the buffer's tree
(`FenceRows`, `code_block_rows`, `@spell` captures, snacks.image math);
other tools see no parse.

## Changes
### Spike
1. A throwaway branch with option 5 and a prototype grammar for option 3, on
   a chat of 200+ messages with code fences in several languages. Record for
   each:
   - redraw time after a new message, during a streamed message, and on a
     replay (`:profile`);
   - memory and extmark count;
   - an unclosed fence, a `> ` row and a `---` row: isolated to their
     message;
   - code fences keep their injected language; spell, conceal of fence
     delimiter rows, snacks.image math;
   - option 3: grammar size, the build and install path, the
     sentinel strip on write.
2. Record the result and the choice in this note, then replace this section
   with the chosen option's steps.

### After the spike
3. Units: each prompt and each agent message is one unit of the chosen
   mechanism. A markdown body shown inline (thinking, hook output, a notice
   body) is a unit too. Writes during a replay apply as one batch.
4. Prompt head: `prompt_heading_lines` writes a plain head row (glyph and
   time, no `##`) above the prompt, and the prompt's text from its first
   line is the unit. So a prompt that starts with `> ` shows a quote.
   `[[`/`]]` walk `NS_USER_ACTIONS` marks, so they do not change.
5. Plain rows: tool heads, item heads, footers, inline tool bodies, notice
   heads, `## Error`, subagent headings, fork links, loaded-file and hook
   rows lose their markdown markers (`##`, `###`, fences) and get their
   highlight from extmarks. Inline bodies in a language get theirs from a
   string parse, as `block_col_hl` does for diffs.
6. Remove the guards: `MarkdownGuard` in `collapsed_header`, `safe_fence`
   and the labels on inline bodies, the section break and the empty `###`.
   Check whether `close_fence` still has a reason.
7. Tree readers: one helper `Treesitter.trees_in(parser, first, last)` (the
   trees that meet the rows, parsing that range) replaces `trees()[1]` and
   `parse()` with no range in `captures_in`, `code_block_rows`,
   `FenceRows`, `DirtyRows` and `buffer_code_rows`. `materialize_injections`
   and `highlight_trees` follow the chosen mechanism.
8. Breadcrumb: a window-local winbar part with the prompt above that
   window's top row, and the head of the open inline body that covers the
   top row, set on `WinScrolled`. It replaces the treesitter-context pins. Not the
   per-buffer header pipeline: `vim.b[buf].agentic_header` is copied to
   every window that shows the buffer, and the top row belongs to one
   window. Remove `context.scm`.
9. Language: with option 3, the new grammar replaces the `agentic` markdown
   clone, and `images.scm` and the queries move to it. With option 5, the
   chat has no treesitter language; the `agentic` clone goes.
10. User config: the treesitter-context `AgenticChat` entry; check what
   `symbol-ls` reads (the buffer text or the parse).
11. Tests: isolation of an unclosed fence, a `> ` row, a `---` row and a `#`
    row; a streamed message; a replayed chat; each plain-row writer's
    highlight.
12. Docs: `CLAUDE.md` § Chat-buffer rendering; rendering skill (§ Heading
    levels, § Region layout, § Fence info-strings).

## Expected outcome
- A prompt that starts with `> ` shows a quote.
- An unclosed fence in an agent message ends at that message.
- No head, footer, body or notice row is parsed as markdown, and none needs
  a guard.
- Agent prose keeps its markdown, code fences and their languages included.

## Non-goals
- Markdown outside prompts and agent messages.

## Open questions
