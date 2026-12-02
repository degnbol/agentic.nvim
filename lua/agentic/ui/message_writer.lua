local BufHelpers = require("agentic.utils.buf_helpers")
local BufferNames = require("agentic.utils.buffer_names")
local CanonicalToolCall = require("agentic.canonical_tool_call")
local ChatBuffer = require("agentic.ui.chat_buffer")
local ChatHistory = require("agentic.ui.chat_history")
local Config = require("agentic.config")
local Duration = require("agentic.utils.duration")
local ErrorReport = require("agentic.error_report")
local ExtmarkBlock = require("agentic.utils.extmark_block")
local FenceRows = require("agentic.ui.fence_rows")
local FileSystem = require("agentic.utils.file_system")
local Folds = require("agentic.ui.folds")
local Glyphs = require("agentic.glyphs")
local Intervals = require("agentic.utils.intervals")
local Logger = require("agentic.utils.logger")
local MarkdownGuard = require("agentic.utils.markdown_guard")
local PiAgents = require("agentic.pi.pi_agents")
local PromptBlocks = require("agentic.utils.prompt_blocks")
local Renderer = require("agentic.ui.tool_call_renderer")
local TextWrap = require("agentic.utils.text_wrap")
local Theme = require("agentic.theme")
local ToolCallLayout = require("agentic.ui.tool_call_layout")
local Treesitter = require("agentic.utils.treesitter")

local NS_ERROR = vim.api.nvim_create_namespace("agentic_error")
--- Anchors a `*-fold` fence's opening line so a deferred close (chat window
--- hidden at write time) lands on the right row after later edits shift it.
local NS_FOLD_ANCHORS = vim.api.nvim_create_namespace("agentic_fold_anchors")
--- Per-turn token-usage footer (right-aligned virt_text on the turn-boundary
--- blank line). Own namespace so it stays out of the fold/tool clear paths;
--- footers are stamped once and never updated or cleared.
local NS_TURN_USAGE = vim.api.nvim_create_namespace("agentic_turn_usage")
local NS_TABLE_ROWS = vim.api.nvim_create_namespace("agentic_table_rows")
local NS_PROSE_CURSOR = vim.api.nvim_create_namespace("agentic_prose_cursor")

--- Mark buffer rows as table row ends (`Renderer.mark_table_row_end`).
--- @param bufnr integer
--- @param first_row integer 0-based buffer row that offset 1 maps to
--- @param table_row_ends integer[] 1-based row offsets from `first_row`
local function mark_table_row_ends(bufnr, first_row, table_row_ends)
    for _, i in ipairs(table_row_ends) do
        Renderer.mark_table_row_end(bufnr, NS_TABLE_ROWS, first_row + i - 1)
    end
end

--- Synchronously materialise treesitter injections for a buffer row range.
--- The chat buffer's highlighter parses injections asynchronously under the
--- 'redrawtime' budget (see `:h vim.treesitter` / languagetree `_async_parse`),
--- yielding at 3ms steps. A heavy redraw can yield before reaching a block's
--- injected fence — e.g. an execute command's ```zsh — leaving it with only
--- the parent markup highlight until some unrelated later reparse. A
--- callback-less `parse(range)` runs to completion with no time budget, so the
--- injection child trees are created deterministically.
---
--- Also parses the rows on view in every window showing `bufnr`, each taken
--- as `TSHighlighter._on_start` takes them. A range parse replaces each
--- injected tree's regions with the injections found in its range, so a parse
--- of the block alone would drop the injections on view, and the next redraw
--- would parse them again. The ranges are joined where they overlap: core
--- injects a row once per range that holds it, and treats a range that only
--- overlaps a parsed one as not parsed.
---
--- A no-op for a buffer that no window shows. When a window first draws the
--- buffer, only the highlighter's async parse covers the rows on view; an
--- unfinished parse there has not been seen. A range parse costs O(buffer) in
--- core's injection pass whatever the range, so in a large hidden buffer each
--- call would block the main loop.
--- @param bufnr integer
--- @param start_row integer 0-indexed first row of the block
--- @param end_row integer 0-indexed last row of the block
local function materialize_injections(bufnr, start_row, end_row)
    local winids = vim.fn.win_findbuf(bufnr)
    if #winids == 0 then
        return
    end
    local ok, parser = pcall(vim.treesitter.get_parser, bufnr)
    if not (ok and parser) then
        return
    end
    local ranges = { { start_row, end_row } }
    for _, winid in ipairs(winids) do
        table.insert(ranges, {
            vim.fn.line("w0", winid) - 1,
            vim.fn.line("w$", winid) + 1,
        })
    end
    parser:parse(Intervals.union(ranges))
end

--- The status footer note of a tool call: the distinct words of its causes,
--- in order, then its run time when that is at or above the clocks'
--- threshold, joined by ` · `. Nil when it has neither. A cause's word is its
--- code, or the kind it names for a `kind` cause. The run time is
--- `duration_ms`, else the running clock's time, in whole seconds below a
--- minute.
--- @param block agentic.ui.MessageWriter.ToolCallBase
--- @param run_clocks agentic.ui.RunClocks|nil nil shows no run time
--- @return string|nil note
local function footer_note(block, run_clocks)
    local words = vim.iter(block.causes or {})
        :map(function(cause)
            return cause.code == "kind" and cause.subject or cause.code
        end)
        :totable()
    local parts = {}
    if #words > 0 then
        table.insert(parts, table.concat(vim.list.unique(words), ", "))
    end

    if run_clocks then
        local running = not block.duration_ms
        local time = block.duration_ms or run_clocks:elapsed(block.tool_call_id)
        if time and time >= run_clocks.threshold_ms then
            -- A running time is shown once a second.
            table.insert(parts, Duration.format_ms(time, running))
        end
    end

    if #parts == 0 then
        return nil
    end
    return table.concat(parts, " · ")
end

--- The word a tool call's status footer shows: `stopped` when the call
--- completed and another call stopped its background job, `background` while
--- its output is followed, else `CanonicalToolCall.status_word`. The status
--- itself stays the provider's, so a running background command is not taken
--- for an unresolved call.
--- @param block agentic.ui.MessageWriter.ToolCallBlock
--- @return string|nil
local function footer_status(block)
    if block.stopped_by and block.status == "completed" then
        return "stopped"
    end
    return block.output_live and "background"
        or CanonicalToolCall.status_word(block)
end

--- Tool call statuses that will not change again (safe to force a final parse),
--- `cancelled` included for blocks saved by earlier versions.
--- @param status string|nil
--- @return boolean
local function is_final_status(status)
    return status == "completed" or status == "failed" or status == "cancelled"
end

--- @class agentic.ui.MessageWriter.ToolCallDiff
--- @field new string[]
--- @field old string[]
--- @field all? boolean

--- An inclusive 1-based line range in a file's post-edit content.
--- @class agentic.ui.MessageWriter.HunkRange
--- @field start_line integer
--- @field end_line integer

--- A tool call status: the wire enum. Blocks saved by earlier versions can
--- also hold `cancelled`.
--- @alias agentic.ui.ToolCallStatus agentic.ToolCallStatus

--- How an Agent-tool subagent runs: `blocking` holds the parent's tool call
--- open until the agent ends, `background` returns it at launch.
--- @alias agentic.ui.MessageWriter.SubagentMode "background"|"blocking"

--- Identity and execution mode of a subagent.
--- @class agentic.ui.MessageWriter.SubagentInfo
--- @field label? string Display name of the agent. Always set at spawn, absent only on blocks saved by earlier versions
--- @field agent_type? string Subagent type, once the SDK's record of the spawn is read
--- @field mode agentic.ui.MessageWriter.SubagentMode
--- @field confirmed boolean `mode` comes from the SDK's record of the spawn rather than a prediction

--- A line the provider process wrote about a call itself, neither tool output
--- nor agent text.
--- @class agentic.ui.MessageWriter.ProviderNote
--- @field from string Display name of the provider
--- @field text string
--- @field wrong_if_interrupted? boolean The text is wrong when an interrupt ended the call (`ended_as`), so it is not shown then

--- @class agentic.ui.MessageWriter.ToolCallBase
--- @field tool_call_id string
--- @field status agentic.ui.ToolCallStatus
--- @field body? string[]
--- @field diff? agentic.ui.MessageWriter.ToolCallDiff
--- @field kind? agentic.ToolKind
--- @field argument? string
--- @field search_pattern? string Regex pattern for highlighting matches in search output
--- @field read_range? { offset: integer, limit?: integer } Line range for partial reads
--- @field failure_reason? string[] Error message shown in place of kind-specific body when status == "failed" (e.g. hook-denial reason, tool error). Extracted from rawOutput, so no ``` fences.
--- @field description? string Model-provided one-line summary of the call (e.g. a Bash command's `description`), rendered as a title line under the header. Distinct from body (the output) and argument (the command).
--- @field shell? "bash"|"zsh" Shell the provider runs commands in, when known
--- @field exits_plan? boolean The call asks the user to approve a plan and leave plan mode
--- @field file_created? boolean Whether the call created the file rather than changing existing content. Reported after the tool runs, so absent until then — a mutation with no value here has not been told either way, which is not the same as false.
--- @field hunk_ranges? agentic.ui.MessageWriter.HunkRange[] Post-edit line range of each changed hunk, as reported by the provider. Not rendered; recorded so the range survives in the session file, which re-deriving from disk cannot (the file is post-edit by then).
--- @field skill_path? string Absolute path to the SKILL.md a Skill call loaded, verified to exist when it was resolved. Absent when no root held the skill.
--- @field subagent? agentic.ui.MessageWriter.SubagentInfo Set on a subagent's block in its parent's view
--- @field causes? agentic.PermissionCause[] What let the call run or stopped it; nil when the provider decided
--- @field shell_facts? agentic.ShellFacts What the permission decision of a shell call found in it
--- @field rejection? string One line from the provider saying why the call was rejected before it ran
--- @field ended_as? string How the run holding the call ended while the call was open: `interrupted` for a stop, else a `CanonicalToolCall.stop_reason_word`. Shown when the call fails
--- @field background_job_id? string Id the provider gave the command when it went to the background
--- @field output_file? string Absolute path of the file the command's own output goes to
--- @field output_ended? boolean The command has ended. Only meaningful with `output_file`
--- @field is_compaction? boolean The block reports a compaction of the conversation
--- @field stopped_job_id? string `background_job_id` of the job this call stops
--- @field stopped_job_output_file? string `output_file` of the job this call stops
--- @field stopped_by? string Tool call id of the call that stopped this call's background job
--- @field provider_note? agentic.ui.MessageWriter.ProviderNote
--- @field duration_ms? integer How long the call ran, from its allow answer when the client gave one
--- @class agentic.ui.MessageWriter.ToolCallBlock : agentic.ui.MessageWriter.ToolCallBase
--- @field kind agentic.ToolKind
--- @field argument string
--- @field extmark_id? integer Range extmark spanning the block
--- @field decoration_extmark_ids? integer[] IDs of decoration extmarks from ExtmarkBlock
--- @field cached_diff_blocks? agentic.ui.ToolCallDiff.DiffBlock[] Captured at render time so navigation (diff_jump) survives a later file refresh that breaks OLD-based matching
--- @field placed? agentic.ui.MessageWriter.Placed What was placed beneath the block after it was written
--- @field folds? agentic.ui.MessageWriter.BlockFold[] The block's folds, outermost first.
--- @field output_tail? string[] Last rows of `output_file`, as last read
--- @field output_live? boolean `output_tail` is still being followed

--- One fold of a tool call block.
--- @class agentic.ui.MessageWriter.BlockFold
--- @field anchor_id integer Anchor extmark in NS_FOLD_ANCHORS, on the fold's first row
--- @field open boolean The fold state the layout wants for the block's current lines
--- @field sent? boolean The state last queued for the anchor. Nil until a state is queued for the current anchor.

--- Append the closing fence for `lines` when they leave one open.
---
--- Prose and user prompts reach the chat buffer verbatim; only tool call blocks
--- get `safe_fence` protection. An unclosed ``` leaves `fenced_code_block`
--- unterminated, so it swallows the following prose and tool call blocks up to
--- the next bare ``` line, or to the end of the buffer — taking their
--- highlighting, and any `*-fold` fence opened inside it, with them. Closing it
--- bounds that to the block the model opened.
---
--- Only ever called at the end of a prose run: mid-stream the fence is
--- legitimately open and closing it early would corrupt the render.
--- @param lines string[]
local function close_fence(lines)
    local fence = TextWrap.unclosed_fence(lines)
    if fence then
        lines[#lines + 1] = fence
    end
end

--- @class agentic.ui.MessageWriter
--- @field bufnr integer
--- @field tool_call_blocks table<string, agentic.ui.MessageWriter.ToolCallBlock>
--- @field run_clocks? agentic.ui.RunClocks nil shows and stamps no run times
--- @field _thought_run? string Thinking streamed since the last flush, held back until the run ends because its fence has to reach the buffer in one write (see `flush_thought_run`). Dropped rather than rendered when the widget closes mid-run; the text is in `chat_history`.
--- @field _rebuild_armed boolean True while a ModeChanged autocmd waits for insert mode to end to rebuild the chat windows' folds. Guards against arming a second one.
--- @field _augroup integer The writer's autocmd group, deleted with the buffer
--- @field _fence_rows agentic.ui.FenceRows The buffer's zero-height fence rows, brought up to date by each `_own_edit`
--- @field _replay_held table<integer, true> Windows that started showing the buffer in insert mode, whose `replay_folds` waits for the rebuild
--- @field _scroll_owed boolean True from a write's `_schedule_follow` until a scroll discharges it: `_schedule_follow`'s callback on the non-fold path, `flush_pending_fold_ops` on the fold path. The callback's skip branch leaves it set, so a scroll deferred to the fold-close (or to the BufWinEnter retry when no window exists yet) rides along with its pending fold. In insert mode the callback scrolls anyway and still leaves it set.
--- @field _scroll_callback_queued? boolean Per-tick coalescing guard — true while a deferred scroll callback is queued this tick. Only prevents double-queuing; says nothing about whether the scroll happens.
--- @field _chunk_start_line? integer 0-indexed buffer line the unreflowed tail of the current prose run starts at; advanced past each paragraph a streaming reflow wraps, and cleared by the flushing one. Read by `_reflow_chunks` to bound its rewrite.
--- @field _prose_anchor_line? integer 0-indexed buffer line of the first non-blank line of the current prose run; pinned at the top of the viewport during streaming and cleared by `_release_prose_pin` and `_clear_prose_pin`
--- @field _pin_held table<integer, true> Windows whose last scroll the prose pin held short of the last line. Set by `_scroll`, and cleared there by a scroll to the held tool call; `_release_prose_pin` hands them to user control.
--- @field _held_tool_call_id? string The tool call whose block following keeps in view instead of the stream (`hold_tool_call`)
--- @field _hold_reveals boolean The held tool call's outer fold stays open while the hold lasts (`hold_tool_call`)
--- @field _hold_unplaced boolean The next scroll that resolves the held block's rows places it (`BufHelpers.show_rows`) instead of capping the topline at it
--- @field _prose_run_start_line? integer 0-indexed buffer line where the current prose run began — the row `_chunk_start_line` was first set to, which reflows then advance past each paragraph they wrap. Read by `_end_prose_run` to bracket the run; cleared by every flushing reflow, which is to say wherever a prose run ends.
--- @field _prose_cursor_id? integer Extmark in NS_PROSE_CURSOR of the prose cursor, while it shows
--- @field _prose_region_ids? integer[] Decoration extmark ids of the live prose run's region signs, in buffer order, so the last one is its `╰─`. Held so a re-stamp can free the signs it replaces, and released in the same statement as `_prose_run_start_line`: a list outliving its run would have the next run's first re-stamp delete a committed bracket.
--- @field _views table<integer, agentic.ui.MessageWriter.View> Per window, the last view seen, recorded by `_own_change` and at each view change. `on_view_change` reads the user's motion as the difference from it.
--- @field _entered_window? integer The window that just became current, whose next view change is the entry and not a motion
--- @field _user_controlled table<integer, true> Windows in user control, which writes do not scroll; every other window follows. Survives turn boundaries.
--- @field _has_last_position boolean Whether the last window the buffer left, as no other window showed it, was in user control, and no window has shown the buffer since. False after `new` and `reset`. While false, the `"` mark stays on the last line, and a window that newly shows the buffer opens at the follow target.
--- @field _next_window_to_user? boolean Set by `hand_next_window_to_user` until the next scheduled callbacks run
--- @field _newly_shown table<integer, true> Following windows that newly show the buffer, whose next scroll starts from the top: vim restores such a window's cursor from its history after BufWinEnter, possibly below the follow target, and `BufHelpers.scroll_down` never scrolls up. Cleared by that scroll, or when the window goes to user control.
--- @field _pending_fold_ops { id: integer, open: boolean }[] Fold ops (anchor extmark id in NS_FOLD_ANCHORS + desired state) for `*-fold` fences rendered while no chat window was visible. Flushed by the BufWinEnter of a window that shows the buffer again. `open=false` closes (sidecars, rejected edits); `open=true` opens (applied edit diffs) — the explicit open both honours the diff's open-by-default and neutralises the foldexpr leak whereby a fold created after a closed one inherits the closed state.
--- @field _fold_states table<integer, boolean> Applied fold ops, anchor extmark id in NS_FOLD_ANCHORS -> open. Replayed in each window that starts showing the buffer (see `replay_folds`).
--- @field _pending_section_break? boolean Set by `_mark_section_break` when a tool call interrupts a prose run mid-turn; makes the next prose chunk or collapsed region appended at the end emit the empty `###` boundary that closes the interrupting section. Cleared by that write and at the turn boundary.
--- @field _notices table<string, { mark: integer, height: integer }> Notice id -> the heading's mark in NS_USER_ACTIONS, and the number of rows of heading and body
--- @field _prompt_payloads table<integer, any> Prompt heading mark in NS_USER_ACTIONS -> the payload `write_user_prompt` was given
--- @field _prompt_anchor? agentic.ui.MessageWriter.Placed What was placed beneath the last prompt
--- @field _last_compaction_id? string Tool call id of the last compaction's block
--- @field _end_rows? agentic.ui.MessageWriter.Placed The row group last appended at the end of the buffer, which the next appended row joins while nothing has been written after it
--- @field _error_responses? agentic.ui.MessageWriter.Placed The response rows under the last error, which a new response joins while they end the buffer. Cleared at a turn end or a refresh; any other write leaves it set but stops the next response joining.
local MessageWriter = {}
MessageWriter.__index = MessageWriter

--- Namespace for user-action marker extmarks: placed at write time on the
--- heading line of each user prompt (`write_user_prompt`) and each command
--- notice (`write_notice`). Drives both the row's identity sign and `[[`/`]]`
--- navigation, replacing the old text-scan on `line == "##"` (dead since the
--- heading became `## <first line>`). Global namespace + buffer-scoped marks is
--- sanctioned by .claude/rules/session-isolation.md (mirrors Renderer.NS_TOOL_BLOCKS).
MessageWriter.NS_USER_ACTIONS =
    vim.api.nvim_create_namespace("agentic_user_actions")

--- Marks recording where content placed beneath an anchor ends
--- (`agentic.ui.MessageWriter.Placed`).
local NS_ANCHORS = vim.api.nvim_create_namespace("agentic_anchors")

--- Forget everything written to the buffer, for a buffer whose text is gone
--- or about to be rewritten whole: the tool call trackers, the anchors, the
--- notice ids, the prompt payloads, the pending fold ops, the per-turn state,
--- and every extmark in the buffer.
---
--- Emptying or reloading a buffer collapses extmarks onto row 0 rather than
--- deleting them, so a tracker or mark surviving its text resolves to the top
--- of what replaces it — `[[`/`]]` jump to a phantom prompt, rail signs pile
--- on row 0, and anything anchored to a stale tracker is inserted there. Every
--- namespace is cleared, the fold anchors' included: none of them outlives
--- the text it marks.
function MessageWriter:reset()
    self.tool_call_blocks = {}
    self._prompt_anchor = nil
    self._last_compaction_id = nil
    self._end_rows = nil
    self._pending_fold_ops = {}
    self._fold_states = {}
    self._notices = {}
    self._prompt_payloads = {}
    self._has_last_position = false
    self:reset_turn_state()
    vim.api.nvim_buf_clear_namespace(self.bufnr, -1, 0, -1)
    self._fence_rows:invalidate()
end

--- @param bufnr integer
--- @param run_clocks agentic.ui.RunClocks|nil
--- @return agentic.ui.MessageWriter
function MessageWriter:new(bufnr, run_clocks)
    if not vim.api.nvim_buf_is_valid(bufnr) then
        error("Invalid buffer number: " .. tostring(bufnr))
    end

    local instance = setmetatable({
        bufnr = bufnr,
        tool_call_blocks = {},
        run_clocks = run_clocks,
        _thought_run = nil,
        _rebuild_armed = false,
        _replay_held = {},
        _scroll_owed = false,
        _scroll_callback_queued = false,
        _chunk_start_line = nil,
        _prose_run_start_line = nil,
        _prose_region_ids = nil,
        _pending_section_break = false,
        _prose_anchor_line = nil,
        _pin_held = {},
        _hold_unplaced = false,
        _hold_reveals = false,
        _views = {},
        _entered_window = nil,
        _user_controlled = {},
        _has_last_position = false,
        _newly_shown = {},
        _pending_fold_ops = {},
        _fold_states = {},
        _notices = {},
        _prompt_payloads = {},
        _fence_rows = FenceRows:new(bufnr),
    }, self)

    -- Listen for the user's scrolls and cursor motions. WinScrolled is not
    -- buffer-scoped: that matches only the first scrolled window's buffer, and
    -- every scrolled window is a key of `v:event`. The group goes with the
    -- buffer.
    local group = vim.api.nvim_create_augroup(
        "agentic_message_writer_" .. bufnr,
        { clear = true }
    )
    instance._augroup = group
    vim.api.nvim_create_autocmd("WinEnter", {
        group = group,
        buffer = bufnr,
        callback = function()
            instance:on_window_enter(vim.api.nvim_get_current_win())
        end,
    })
    vim.api.nvim_create_autocmd("WinLeave", {
        group = group,
        buffer = bufnr,
        callback = function()
            instance:on_window_leave(vim.api.nvim_get_current_win())
        end,
    })
    vim.api.nvim_create_autocmd("CursorMoved", {
        group = group,
        buffer = bufnr,
        callback = function()
            instance:on_view_change(vim.api.nvim_get_current_win(), false)
        end,
    })
    vim.api.nvim_create_autocmd("WinScrolled", {
        group = group,
        callback = function()
            for key, change in pairs(vim.v.event) do
                local winid = tonumber(key)
                if
                    winid
                    and vim.api.nvim_win_is_valid(winid)
                    and vim.api.nvim_win_get_buf(winid) == bufnr
                then
                    instance:on_view_change(
                        winid,
                        change.width ~= 0 or change.height ~= 0
                    )
                    instance:cursor_onto_drawn_row(winid)
                end
            end
        end,
    })
    vim.api.nvim_create_autocmd("BufWinLeave", {
        group = group,
        buffer = bufnr,
        callback = function()
            instance:on_last_window_leave()
        end,
    })
    -- Not buffer-scoped: a closed window may show another buffer by then.
    vim.api.nvim_create_autocmd("WinClosed", {
        group = group,
        callback = function(args)
            instance:on_window_closed(tonumber(args.match) --[[@as integer]])
        end,
    })
    vim.api.nvim_create_autocmd("BufWipeout", {
        buffer = bufnr,
        once = true,
        callback = function()
            vim.api.nvim_del_augroup_by_id(group)
        end,
    })

    -- Fold state is window-local. A fold rendered while no window showed the
    -- buffer never got its initial open/close, and a window opened later has
    -- none of the applied ones: give this window every recorded state, then
    -- apply the pending ops, whose flush scrolls against the folds as they
    -- end up.
    vim.api.nvim_create_autocmd("BufWinEnter", {
        group = group,
        buffer = bufnr,
        callback = function()
            local winid = vim.api.nvim_get_current_win()
            if vim.api.nvim_win_get_buf(winid) == bufnr then
                instance:on_window_shown(winid)
                instance:replay_folds(winid)
            end
            instance:flush_pending_fold_ops()
        end,
    })
    -- A split of a window showing the buffer fires no BufWinEnter.
    vim.api.nvim_create_autocmd("WinNew", {
        group = group,
        buffer = bufnr,
        callback = function()
            local winid = vim.api.nvim_get_current_win()
            if vim.api.nvim_win_get_buf(winid) == bufnr then
                instance:on_window_split(winid)
            end
        end,
    })

    return instance
end

--- @class agentic.ui.MessageWriter.View
--- @field topline integer After the correction vim would otherwise make at the next redraw ('scrolloff', a cursor outside the view)
--- @field lnum integer The cursor line
--- @field rows integer Screen rows of text from the topline through the last line, virtual lines not counted; capped at one past the window height
--- @field shows_end boolean Whether the last line is in view
--- @field on_last_line boolean Whether the cursor is on the last line, or on a closed fold that ends there

--- The view of `winid`.
--- @param winid integer
--- @return agentic.ui.MessageWriter.View
local function view_of(winid)
    return vim.api.nvim_win_call(winid, function()
        -- line("w0") applies the redraw's correction first.
        local topline = vim.fn.line("w0")
        local lnum = vim.api.nvim_win_get_cursor(winid)[1]
        local last =
            vim.api.nvim_buf_line_count(vim.api.nvim_win_get_buf(winid))
        local height = vim.api.nvim_win_text_height(winid, {
            start_row = topline - 1,
            end_row = last - 1,
            max_height = vim.api.nvim_win_get_height(winid) + 1,
        })
        --- @type agentic.ui.MessageWriter.View
        local view = {
            topline = topline,
            lnum = lnum,
            rows = height.all - height.fill,
            shows_end = vim.fn.line("w$") >= last,
            on_last_line = math.max(lnum, vim.fn.foldclosedend(lnum)) == last,
        }
        return view
    end)
end

--- WinEnter hook. The next view change in `winid`, the one the entry causes
--- (a cursor placed by a click, say), only records the view. Public so the
--- autocmd closure can reach it without tripping LuaLS's invisible-field check.
--- @param winid integer The entered window
function MessageWriter:on_window_enter(winid)
    self._entered_window = winid
end

--- WinLeave hook: an entry that caused no view change before the window was
--- left leaves nothing to skip. Public so the autocmd closure can reach it
--- without tripping LuaLS's invisible-field check.
--- @param winid integer The left window
function MessageWriter:on_window_leave(winid)
    if self._entered_window == winid then
        self._entered_window = nil
    end
end

--- Decide the mode of a window that newly shows the buffer. With a last
--- position, or handed to the user (`hand_next_window_to_user`), it goes to
--- user control and keeps its place, and both are used up. Otherwise it
--- follows, and the next scroll takes it from the top to the follow target.
--- With `follow.enabled` off, it goes to the last line instead. Call it
--- synchronously, before `flush_pending_fold_ops` scrolls the following
--- windows. Public so the autocmd closure can reach it without tripping
--- LuaLS's invisible-field check.
--- @param winid integer A window showing the buffer
function MessageWriter:on_window_shown(winid)
    -- The view vim's cursor restore leaves is then no motion up.
    self:_own_change(function() end)
    if self._has_last_position or self._next_window_to_user then
        self._has_last_position = false
        self._next_window_to_user = false
        self._user_controlled[winid] = true
        return
    end
    self:_follow_from_top(winid)
end

--- Put `winid` in following, with the next scroll taking it from the top to
--- the follow target. With `follow.enabled` off, put it on the last line.
--- @param winid integer A window showing the buffer
function MessageWriter:_follow_from_top(winid)
    if Config.follow and Config.follow.enabled == false then
        self:go_to_bottom(winid)
        return
    end
    self._newly_shown[winid] = true
    self:follow_in(winid)
end

--- Take in `winid`, a new window split from one that shows the buffer. It
--- takes the mode of the window it was split from, as vim copies that
--- window's view into it. A window with no such source (`:tab split`)
--- follows. In user control it keeps its topline. Following, it is placed as
--- a window that newly shows the buffer (`_follow_from_top`), as the split
--- changed the height it has to fill. Public so the autocmd closure can reach
--- it without tripping LuaLS's invisible-field check.
--- @param winid integer The new window
function MessageWriter:on_window_split(winid)
    local source = vim.fn.win_getid(vim.fn.winnr("#"))
    if
        source ~= winid
        and vim.api.nvim_win_is_valid(source)
        and vim.api.nvim_win_get_buf(source) == self.bufnr
    then
        self._user_controlled[winid] = self._user_controlled[source]
    end
    if self._user_controlled[winid] then
        -- The new window's view is then no motion.
        self:_own_change(function() end)
        return
    end
    self:_follow_from_top(winid)
end

--- Leave a window that newly shows the buffer before the next scheduled
--- callbacks run in user control where it lands, instead of following.
function MessageWriter:hand_next_window_to_user()
    self._next_window_to_user = true
    vim.schedule(function()
        self._next_window_to_user = false
    end)
end

--- BufWinLeave hook: the buffer leaves its last window. Left in user control,
--- the buffer keeps the last position vim put in `"`. Left following, it has
--- none, and `"` goes back to the last line. Public so the autocmd closure
--- can reach it without tripping LuaLS's invisible-field check.
function MessageWriter:on_last_window_leave()
    -- The leaving window still shows the buffer.
    local winid = vim.fn.win_findbuf(self.bufnr)[1]
    self._has_last_position = winid ~= nil
        and self._user_controlled[winid] == true
    self:_mark_last_line()
    if winid then
        self:_forget_window(winid)
    end
end

--- WinClosed hook: forget the state kept for `winid`. The buffer's last
--- window is left to `on_last_window_leave`, whose BufWinLeave comes after
--- WinClosed and reads that state. Public so the autocmd closure can reach
--- it without tripping LuaLS's invisible-field check.
--- @param winid integer The closing window
function MessageWriter:on_window_closed(winid)
    local winids = vim.fn.win_findbuf(self.bufnr)
    if not (#winids == 1 and winids[1] == winid) then
        self:_forget_window(winid)
    end
end

--- Drop every per-window entry of `winid`.
--- @param winid integer
function MessageWriter:_forget_window(winid)
    self._user_controlled[winid] = nil
    self._views[winid] = nil
    self._pin_held[winid] = nil
    self._newly_shown[winid] = nil
    if self._entered_window == winid then
        self._entered_window = nil
    end
end

--- Put the `"` mark on the last line while the buffer has no last position.
function MessageWriter:_mark_last_line()
    if self._has_last_position or not vim.api.nvim_buf_is_valid(self.bufnr) then
        return
    end
    local last = vim.api.nvim_buf_line_count(self.bufnr)
    vim.api.nvim_buf_set_mark(self.bufnr, '"', last, 0, {})
end

--- WinScrolled and CursorMoved hook. Reads the user's motion in `winid` as
--- the difference from the last view seen there, and sets its mode by the
--- direction:
---
--- - Cursor moved onto the last line, or onto a closed fold that ends there
---   → following.
--- - Up: more rows of text from the topline to the end, or as many with the
---   cursor moved up → user control.
--- - View down, with the last line now in view → following.
---
--- Any other change keeps the mode. A resize, the change a window entry
--- causes, and the first change seen in a window only record the view. Our
--- own changes leave no difference: `_own_change` records the view they
--- leave. Public so the autocmd closure can reach it without tripping LuaLS's
--- invisible-field check.
--- @param winid integer A window showing the buffer
--- @param resized boolean Whether the window changed size
function MessageWriter:on_view_change(winid, resized)
    local view = view_of(winid)
    local before = self._views[winid]
    self._views[winid] = view
    local entered = self._entered_window == winid
    if entered then
        self._entered_window = nil
    end
    if resized or entered or not before or vim.deep_equal(view, before) then
        return
    end

    local up = view.rows > before.rows
        or (view.rows == before.rows and view.lnum < before.lnum)
    local down_to_end = not up
        and view.topline > before.topline
        and view.shows_end
    if (view.on_last_line and view.lnum ~= before.lnum) or down_to_end then
        self._user_controlled[winid] = nil
    elseif up then
        self._user_controlled[winid] = true
        self._newly_shown[winid] = nil
        self:_own_change(function() end)
    end
end

--- Whether `winid` holds a Visual selection.
--- @param winid integer
--- @return boolean
local function selecting(winid)
    return winid == vim.api.nvim_get_current_win()
        and vim.api.nvim_get_mode().mode:find("^[vV\22]") ~= nil
end

--- Move the cursor of `winid` from a zero-height row to the nearest line that
--- is drawn and at least 'scrolloff' screen rows from each window edge. Does
--- nothing in a window with a Visual selection. With the cursor on a
--- zero-height row, the 'scrolloff' correction of vim undoes each `<C-y>`.
--- Public so the autocmd closure can reach it without tripping LuaLS's
--- invisible-field check.
--- @param winid integer A window showing the buffer
function MessageWriter:cursor_onto_drawn_row(winid)
    local lnum = vim.api.nvim_win_get_cursor(winid)[1]
    local rows = vim.api.nvim_win_text_height(winid, {
        start_row = lnum - 1,
        end_row = lnum - 1,
    }).all
    if rows > 0 or selecting(winid) then
        return
    end
    self:_own_change(function()
        -- Raw: `line("w0")` would correct the topline first.
        local topline = vim.fn.getwininfo(winid)[1].topline
        vim.api.nvim_win_set_cursor(
            winid,
            { BufHelpers.fitting_cursor_line(winid, topline), 0 }
        )
    end)
end

--- Move the cursor of `winid` off the last line (or a closed fold that ends
--- there) to `BufHelpers.drawn_line_above`, so that a later move onto the
--- last line (`G`, mapped or not) is a motion. Not where the move would
--- scroll the view ('scrolloff'), nor in a window with a Visual selection.
--- @param winid integer A window showing the buffer
function MessageWriter:_cursor_off_last_line(winid)
    if selecting(winid) then
        return
    end
    vim.api.nvim_win_call(winid, function()
        local last = vim.api.nvim_buf_line_count(self.bufnr)
        local lnum = vim.api.nvim_win_get_cursor(winid)[1]
        if math.max(lnum, vim.fn.foldclosedend(lnum)) ~= last then
            return
        end
        local above = BufHelpers.drawn_line_above(winid, lnum)
        local topline = vim.fn.line("w0")
        if not above or above < topline then
            return
        end
        local rows_above = vim.api.nvim_win_text_height(winid, {
            start_row = topline - 1,
            end_row = above - 1,
        }).all - vim.api.nvim_win_text_height(winid, {
            start_row = above - 1,
            end_row = above - 1,
        }).all
        if topline > 1 and rows_above < vim.wo[winid].scrolloff then
            return
        end
        vim.api.nvim_win_set_cursor(winid, { above, 0 })
    end)
end

--- Put `winid` in following, with its cursor on the last line and that line
--- at the bottom of the window.
--- @param winid integer A window showing the buffer
function MessageWriter:go_to_bottom(winid)
    self._user_controlled[winid] = nil
    self:_own_change(function()
        vim.api.nvim_win_call(winid, function()
            -- `G` keeps a topline that has the last line in view, with
            -- empty rows below it.
            vim.cmd("normal! Gzb")
        end)
    end)
end

--- Run `fn`, move the cursor of each window in user control off the last line
--- (`_cursor_off_last_line`), and record the view this leaves in each window
--- showing the buffer, so the view events it causes read as no motion.
--- @generic T
--- @param fn fun(): T|nil
--- @return T|nil result What `fn` returned
function MessageWriter:_own_change(fn)
    local result = fn()
    for _, winid in ipairs(vim.fn.win_findbuf(self.bufnr)) do
        if self._user_controlled[winid] then
            self:_cursor_off_last_line(winid)
        end
        self._views[winid] = view_of(winid)
    end
    return result
end

--- Put every window showing the buffer in following and scroll each now, as a
--- write would, not at the next write. A held tool call is placed again.
function MessageWriter:resume_follow()
    self._user_controlled = {}
    self._hold_unplaced = self._held_tool_call_id ~= nil
    self:_scroll(vim.fn.win_findbuf(self.bufnr))
end

--- Keep a tool call's block in view of the following windows, instead of
--- the stream, until `release_hold`: place it, then cap the topline at its
--- header line. User motion does not end the hold. Replaces an earlier hold.
--- @param tool_call_id string
--- @param reveal boolean Keep the block's outer fold open while the hold lasts
function MessageWriter:hold_tool_call(tool_call_id, reveal)
    local previous = self._held_tool_call_id
    self._held_tool_call_id = tool_call_id
    self._hold_unplaced = true
    self._hold_reveals = reveal
    self:_sync_tool_call_fold(previous)
    self:_sync_tool_call_fold(tool_call_id)
    self:_schedule_follow()
end

--- End the hold of `hold_tool_call`: the following windows follow the stream
--- again, and a revealed block's outer fold returns to its layout's state. A no-op
--- when nothing is held.
function MessageWriter:release_hold()
    if not self._held_tool_call_id then
        return
    end
    local held = self._held_tool_call_id
    self._held_tool_call_id = nil
    self._hold_unplaced = false
    self._hold_reveals = false
    self:_sync_tool_call_fold(held)
    self:_schedule_follow()
end

--- `_sync_block_folds` for a tool call by id. No-op when `tool_call_id` is
--- nil or names no tracked block.
--- @param tool_call_id string|nil
function MessageWriter:_sync_tool_call_fold(tool_call_id)
    local block = tool_call_id and self.tool_call_blocks[tool_call_id]
    if block then
        self:_sync_block_folds(block)
    end
end

--- Put `winid` in following and scroll the following windows, placing a held
--- tool call again in each of them, `winid` or not: one the user moved down
--- past the block moves back to it.
--- @param winid integer A window showing the buffer
function MessageWriter:follow_in(winid)
    self._user_controlled[winid] = nil
    self._hold_unplaced = self._held_tool_call_id ~= nil
    self:_schedule_follow()
end

--- Whether any window showing the buffer follows writes, or none shows it.
--- @return boolean
function MessageWriter:any_following()
    local winids = vim.fn.win_findbuf(self.bufnr)
    for _, winid in ipairs(winids) do
        if not self._user_controlled[winid] then
            return true
        end
    end
    return #winids == 0
end

--- End the prose pin. A window the pin held short of the last line goes to
--- user control, so the prose it shows stays in view; every other window
--- keeps its mode.
--- @private
function MessageWriter:_release_prose_pin()
    for winid in pairs(self._pin_held) do
        if
            vim.api.nvim_win_is_valid(winid)
            and vim.api.nvim_win_get_buf(winid) == self.bufnr
        then
            self._user_controlled[winid] = true
        end
    end
    self:_clear_prose_pin()
end

--- Drop the prose pin without handing any window to user control.
--- @private
function MessageWriter:_clear_prose_pin()
    self._prose_anchor_line = nil
    self._pin_held = {}
end

--- Make the next prose chunk of this turn open its own section, by emitting the
--- empty `###` boundary ahead of it (see `write_message_chunk`). Called by the
--- tool call writer — the only writer that interrupts a prose run with a
--- section markdown cannot otherwise close (`##` writers close their own).
--- @private
function MessageWriter:_mark_section_break()
    self._pending_section_break = true
end

--- The lines that open what is appended next: the empty `###` that closes the
--- section of the tool call above when one is pending, for the reason
--- `write_message_chunk` documents, else none. Taking them clears the flag.
--- @private
--- @return string[] lines
function MessageWriter:_take_section_break()
    local pending = self._pending_section_break
    self._pending_section_break = false
    return pending and { "###", "" } or {}
end

--- Drop the live prose run without bracketing it: its tracking, its reflow
--- marker and its signs. The counterpart of `_end_prose_run`, for a run whose
--- rows are gone or are being abandoned mid-stream.
---
--- The signs go with the run, not just the tracking: the next run starts on the
--- row they end on, where a surviving `╰─` would contend with its `╭─` for the
--- one sign cell.
--- @param bufnr integer
--- @private
function MessageWriter:_abandon_prose_run(bufnr)
    self:hide_prose_cursor()
    self._chunk_start_line = nil
    self._prose_run_start_line = nil
    Renderer.clear_decoration_extmarks(bufnr, self._prose_region_ids)
    self._prose_region_ids = nil
end

--- Reset all per-turn mutable state. Called by refresh to unstick a
--- desynchronised display without restarting the session.
function MessageWriter:reset_turn_state()
    self._pending_section_break = false
    self:_abandon_prose_run(self.bufnr)
    self._thought_run = nil
    self:_clear_prose_pin()
    self:_close_error_responses()
end

--- Close the last error's response group so no later response joins it, and
--- delete its anchor mark.
--- @private
function MessageWriter:_close_error_responses()
    local group = self._error_responses
    self._error_responses = nil
    if group and group.mark_id then
        -- The mark may already be gone with its buffer or namespace.
        pcall(
            vim.api.nvim_buf_del_extmark,
            self.bufnr,
            NS_ANCHORS,
            group.mark_id
        )
    end
end

--- Run `fn` on the buffer made modifiable, as an `_own_change`.
---
--- Every chat-buffer visual mutation routes through here, so this single
--- choke also forces the repaint neovim otherwise defers while a command-line
--- is open (see `BufHelpers.redraw_if_cmdline`), keeping streamed updates live
--- behind `:`. In every other mode that repaint is a no-op — the write lands
--- on screen at neovim's automatic pre-input redraw.
---
--- Rendering loses nothing, so `modified` is left as it was before the write:
--- the flag belongs to the buffer's owner.
---
--- A write in insert mode gets its folds when insert mode ends.
--- @param fn fun(bufnr: integer): boolean|nil
--- @return boolean|nil result What `fn` returned; false for an invalid buffer or an error
function MessageWriter:_own_edit(fn)
    local result = self:_own_change(function()
        local was_modified = vim.api.nvim_buf_is_valid(self.bufnr)
            and vim.bo[self.bufnr].modified
        local written = BufHelpers.with_modifiable(self.bufnr, fn)
        if vim.api.nvim_buf_is_valid(self.bufnr) then
            vim.bo[self.bufnr].modified = was_modified
        end
        -- Before the view is measured.
        self._fence_rows:sync()
        return written
    end)
    if
        vim.api.nvim_buf_is_valid(self.bufnr) and BufHelpers.in_insert_mode()
    then
        self:_rebuild_folds_after_insert()
    end
    self:_mark_last_line()
    BufHelpers.redraw_if_cmdline()
    return result
end

--- The text of a chunk, when it holds text.
--- @param chunk agentic.MessageChunk
--- @return string|nil text Nil when the chunk holds no text, or empty text
local function chunk_text(chunk)
    local content = chunk.content
    local text = content and content.type == "text" and content.text
    return text and text ~= "" and text or nil
end

--- Write a full message to the chat buffer as its own block, after ending an
--- open prose run, with one blank row after it. Prose lines are hard-wrapped
--- at `wrap_width`; code blocks are untouched.
--- @param chunk agentic.MessageChunk
function MessageWriter:write_message(chunk)
    local text = chunk_text(chunk)
    if not text or not text:match("%S") then
        return
    end

    -- Thinking that preceded this message has to land above it. Replay reaches
    -- here for every stored agent message, and stores thoughts separately.
    self:flush_thought_run()

    local lines = vim.split(text, "\n", { plain = true })
    -- The blank above is the one the previous block left, and the one below
    -- is appended here.
    while not lines[1]:match("%S") do
        table.remove(lines, 1)
    end
    while not lines[#lines]:match("%S") do
        lines[#lines] = nil
    end
    close_fence(lines)
    local wrapped, table_row_ends = self:_wrap_prose(lines)

    self:_schedule_follow()

    self:_own_edit(function(bufnr)
        -- Mid-run, the message would otherwise land inside the run, and the
        -- run's later reflow would span its rows.
        self:_end_prose_run(bufnr)
        self:_append_lines(wrapped)
        self:_append_lines({ "" })
        local first_row = vim.api.nvim_buf_line_count(bufnr) - #wrapped - 1
        mark_table_row_ends(bufnr, first_row, table_row_ends)
    end)
end

--- Build the chat-buffer lines for a user prompt: the first line becomes the
--- `## ` heading (so treesitter-context pins it as the turn's breadcrumb),
--- remaining lines follow as body.
--- @param text string Raw prompt text
--- @return string[] lines
local function prompt_heading_lines(text)
    local prompt_lines = vim.split(text, "\n", { plain = true })
    local lines = { "## " .. prompt_lines[1] }
    for i = 2, #prompt_lines do
        table.insert(lines, prompt_lines[i])
    end
    return lines
end

--- The row a region's `╰─` belongs on: the last row of `first_row .. last_row`
--- that draws the corner where it can be seen.
---
--- A trailing blank row has nothing to close over, and a row carrying a
--- `fence_rows` mark is zero height at a 'conceallevel' of 2 or more, so a
--- corner anchored on either is at best detached from the region's last
--- content and at worst never drawn, leaving the region to read as
--- unterminated. A prompt ends on a delimiter whenever it carries selected
--- code, or whenever `close_fence` had to balance one the user left open.
--- Interior rows of both kinds need no such care: a zero-height row leaves no
--- gap in the rail.
--- @param bufnr integer
--- @param fence_rows agentic.ui.FenceRows Of `bufnr`
--- @param first_row integer 0-indexed opening row of the region
--- @param last_row integer 0-indexed last row of the region, inclusive
--- @return integer row `first_row` when nothing below it draws, and less than
---         that for a range past the end of the buffer — both leave the caller's
---         one-drawn-row check to reject the region
local function last_text_row(bufnr, fence_rows, first_row, last_row)
    local rows =
        vim.api.nvim_buf_get_lines(bufnr, first_row, last_row + 1, false)
    local concealed = ChatBuffer.conceallevel(bufnr) >= 2
    local last = #rows
    while
        last > 1
        and (
            rows[last]:match("^%s*$")
            or (concealed and fence_rows:marked(first_row + last - 1))
        )
    do
        last = last - 1
    end
    return first_row + last - 1
end

--- The first row of `from_row .. to_row` carrying prose, or nil when none does.
--- Skips blanks and the empty `###` section boundary that opens a prose run
--- resuming after an interrupting block (see `write_message_chunk`), neither of
--- which is text the reader is looking at.
--- @param bufnr integer
--- @param from_row integer 0-indexed row to start scanning at
--- @param to_row integer 0-indexed last row to scan, inclusive
--- @return integer|nil
local function first_prose_row(bufnr, from_row, to_row)
    local rows = vim.api.nvim_buf_get_lines(bufnr, from_row, to_row + 1, false)
    for i, content in ipairs(rows) do
        if content:match("%S") and not content:match("^#+%s*$") then
            return from_row + i - 1
        end
    end
    return nil
end

--- True when a blank row falls strictly between `from_row` and `to_row` — that
--- is, when the rows hold more than one paragraph.
---
--- Only the interior counts. A run's leading and trailing breaks are stripped by
--- `first_prose_row` and `last_text_row` before this sees the range, and say
--- nothing about how much the run holds.
--- @param bufnr integer
--- @param from_row integer 0-indexed first row of the range
--- @param to_row integer 0-indexed last row of the range, inclusive
--- @return boolean
local function has_paragraph_break(bufnr, from_row, to_row)
    -- Fewer than three rows cannot hold an interior blank.
    if to_row - from_row < 2 then
        return false
    end
    local rows = vim.api.nvim_buf_get_lines(bufnr, from_row + 1, to_row, false)
    for _, content in ipairs(rows) do
        if content:match("^%s*$") then
            return true
        end
    end
    return false
end

--- Stamp the `│`/`╰─` rail under a region whose identity sign is already in
--- place, marking how far the region reaches.
---
--- The rail goes in the decoration namespace even though the identity sign does
--- not: `[[`/`]]` stops on every mark in NS_USER_ACTIONS, so a body-row mark
--- there would land the cursor inside a region instead of on its opening row.
---
--- A region with one drawn row gets nothing — it carries the identity sign
--- alone. The chat window is `signcolumn=yes:1`, so a `╰─` on that row would
--- contend with the identity for the one sign cell.
--- @param bufnr integer
--- @param fence_rows agentic.ui.FenceRows Of `bufnr`
--- @param identity_row integer 0-indexed row carrying the identity sign
--- @param last_row integer 0-indexed last row of the region, inclusive
--- @return integer[] decoration_extmark_ids Empty for a region drawing one row
local function render_region_rail(bufnr, fence_rows, identity_row, last_row)
    local end_row = last_text_row(bufnr, fence_rows, identity_row, last_row)
    if end_row <= identity_row then
        return {}
    end
    return ExtmarkBlock.render_rail(bufnr, Renderer.NS_DECORATIONS, {
        body_start = identity_row + 1,
        body_end = end_row - 1,
        footer_line = end_row,
        hl_group = Theme.HL_GROUPS.CODE_BLOCK_FENCE,
    })
end

--- Bracket the prose run reaching from `run_start` to the end of the buffer:
--- `╭─` on its first row of text, `│` beneath, `╰─` on its last drawn row.
---
--- Prose is the one region with nothing to announce, so it opens on the plain
--- corner instead of an identity glyph.
---
--- Only a run holding more than one paragraph is bracketed: a rail over a
--- one-line aside between tool calls groups nothing, and those asides are a
--- third of every run written. The measure is a blank row inside the run rather
--- than a row count, which is a property of the wrap width instead of the
--- text — under `wrap_width` 0 a paragraph of any length is one row, so a row
--- count would have the same reply bracket at one width and not at another.
---
--- `run_start` is where the chunk writer began appending, which sits a row or
--- two above the first word: the run can open on a blank or on the `###`
--- boundary that closes an interrupting block's section. Neither belongs to the
--- region. The heading is an artifact of ATX headings closing a section by
--- opening the next, carries no content, and exists for the block above it (see
--- `write_message_chunk`) — and the viewport pin sits on the first row of text
--- (`_prose_anchor_line`), so a corner above that row is scrolled out of sight
--- for the whole of the run's streaming.
--- @param bufnr integer
--- @param fence_rows agentic.ui.FenceRows Of `bufnr`
--- @param run_start integer 0-indexed row where the prose run began
--- @return integer[]|nil decoration_extmark_ids nil when the run takes no region
local function render_prose_region(bufnr, fence_rows, run_start)
    local buf_end = vim.api.nvim_buf_line_count(bufnr) - 1
    local first_row = first_prose_row(bufnr, run_start, buf_end)
    if not first_row then
        return nil
    end

    local end_row = last_text_row(bufnr, fence_rows, first_row, buf_end)
    if not has_paragraph_break(bufnr, first_row, end_row) then
        return nil
    end

    return ExtmarkBlock.render_block(bufnr, Renderer.NS_DECORATIONS, {
        header_line = first_row,
        header_sign = ExtmarkBlock.SIGNS.HEADER,
        body_start = first_row + 1,
        body_end = end_row - 1,
        footer_line = end_row,
        hl_group = Theme.HL_GROUPS.CODE_BLOCK_FENCE,
    })
end

--- Stamp a collapsed region's signs: its identity glyph on the first body row,
--- the `│`/`╰─` rail beneath. That row is also the row a closed fold shows, so
--- the gutter names the region whether it is collapsed or open.
--- @param bufnr integer
--- @param fence_rows agentic.ui.FenceRows Of `bufnr`
--- @param first_row integer 0-indexed first body row of the region
--- @param last_row integer 0-indexed last body row of the region, inclusive
--- @param sign string `sign_text` identifying the region
local function render_collapsed_region(
    bufnr,
    fence_rows,
    first_row,
    last_row,
    sign
)
    local end_row = last_text_row(bufnr, fence_rows, first_row, last_row)
    ExtmarkBlock.render_block(bufnr, Renderer.NS_DECORATIONS, {
        header_line = first_row,
        header_sign = sign,
        header_hl_group = Theme.HL_GROUPS.GLYPH_AGENT,
        body_start = first_row + 1,
        body_end = end_row - 1,
        footer_line = end_row > first_row and end_row or nil,
        hl_group = Theme.HL_GROUPS.CODE_BLOCK_FENCE,
    })
end

--- Stamp the live prose run's region from scratch, replacing the signs it
--- already carries.
---
--- Signs do not survive the `set_lines` a reflow runs over the run's rows — they
--- collapse onto the replacement's first row — so a rewritten run is rebuilt
--- rather than repaired, the same way a resized tool call block is. A run that
--- holds a single paragraph tracks nil and stamps nothing.
--- @param bufnr integer
function MessageWriter:_rebuild_prose_region(bufnr)
    if not self._prose_run_start_line then
        return
    end
    Renderer.clear_decoration_extmarks(bufnr, self._prose_region_ids)
    self._prose_region_ids =
        render_prose_region(bufnr, self._fence_rows, self._prose_run_start_line)
end

--- Move the live run's `╰─` down to the last row the run has grown, rewriting
--- the row it used to close on to `│`.
---
--- The rail has to follow every row gained, not every paragraph: a reflow fires
--- only once a paragraph completes, so a corner left where the last one ended
--- sits mid-region with bare rows beneath it. Rewriting the old corner in place
--- rather than re-stamping the whole run is what makes that cadence cheap.
---
--- Rebuilds instead for a run carrying no region yet — the rows just written may
--- be what carries it past a single paragraph.
--- @param bufnr integer
function MessageWriter:_extend_prose_region(bufnr)
    local ids = self._prose_region_ids
    local closer_id = ids and ids[#ids]
    local closer_row = closer_id
        and vim.api.nvim_buf_get_extmark_by_id(
            bufnr,
            Renderer.NS_DECORATIONS,
            closer_id,
            {}
        )[1]
    if not ids or not closer_id or not closer_row then
        -- No region yet, or its marks went with a buffer-wide clear
        -- (`reset`) — a dead id deletes as a no-op either way.
        self:_rebuild_prose_region(bufnr)
        return
    end

    local end_row = last_text_row(
        bufnr,
        self._fence_rows,
        closer_row,
        vim.api.nvim_buf_line_count(bufnr) - 1
    )
    if end_row <= closer_row then
        return
    end

    Renderer.restamp_border(
        bufnr,
        closer_id,
        closer_row,
        ExtmarkBlock.SIGNS.BODY
    )
    -- Appended in buffer order, which is the indexing `render_block` documents
    -- and which locating the corner above depends on.
    vim.list_extend(
        ids,
        ExtmarkBlock.render_rail(bufnr, Renderer.NS_DECORATIONS, {
            body_start = closer_row + 1,
            body_end = end_row - 1,
            footer_line = end_row,
            hl_group = Theme.HL_GROUPS.CODE_BLOCK_FENCE,
        })
    )
end

--- End the prose run at the end of the buffer: reflow what is left of it,
--- bracket it, and release the run. Leaves a non-blank buffer ending in one
--- blank row.
---
--- The one way a run ends. Every writer that interrupts prose calls this rather
--- than the flushing reflow directly, so a run cannot be released without being
--- bracketed, nor bracketed twice.
--- @param bufnr integer
function MessageWriter:_end_prose_run(bufnr)
    self:hide_prose_cursor()
    local run_start = self._prose_run_start_line
    -- The reflow can rewrite the run's rows and append a closing fence, moving
    -- both ends of the region, so the final bracket is stamped fresh. Its ids go
    -- untracked: the region is finished, and holding them would have the next
    -- run's first re-stamp delete it.
    Renderer.clear_decoration_extmarks(bufnr, self._prose_region_ids)
    self:_reflow_chunks(bufnr, true)
    if run_start then
        render_prose_region(bufnr, self._fence_rows, run_start)
    end
    BufHelpers.end_with_one_blank(bufnr)
end

--- The lines of a collapsed region: the body inside a `markdown-fold` fence
--- closed at render. The fence delimiters conceal to zero height, so the region
--- occupies the single screen row its foldtext summarises (`agentic.ui.folds`).
---
--- A body too short to fold — vim cannot close a one-line fold — is emitted as
--- that line alone, with no fence: a visible ``` around one line is worse than
--- the line itself.
--- @param body string[] Already prose-wrapped
--- @return string[] lines
--- @return integer body_offset 0-indexed offset of the first body row within `lines`
local function collapsed_region_lines(body)
    local lines = {}
    local fence = #body > 1 and TextWrap.safe_fence(body) or nil
    if fence then
        lines[#lines + 1] = fence .. "markdown-fold"
    end

    local body_offset = #lines
    vim.list_extend(lines, body)
    if fence then
        lines[#lines + 1] = fence
    end
    return lines, body_offset
end

--- How a collapsed region is named and folded.
--- @class agentic.ui.MessageWriter.CollapsedRegionOpts
--- @field titled? boolean The body's first row names it, and the foldtext leads with that row
--- @field open? boolean Leave the fold open
--- @field closed? boolean Close the fold even over a one-row body, which is otherwise left open
--- @field undimmed? boolean Leave the body at normal brightness
--- @field table_row_ends? integer[] 1-based indices into the body of lines to highlight as table row ends

--- Stamp a collapsed region already in the buffer: `sign` on its first body
--- row, the rail beneath, the whole body dimmed unless `opts.undimmed`, and
--- the fold closed when the body has one, unless `opts.open`.
--- @param bufnr integer
--- @param body_start integer 0-indexed first body row of the region
--- @param body_end integer 0-indexed last body row of the region, inclusive
--- @param sign string `sign_text` identifying the region
--- @param opts agentic.ui.MessageWriter.CollapsedRegionOpts
function MessageWriter:_decorate_collapsed_region(
    bufnr,
    body_start,
    body_end,
    sign,
    opts
)
    render_collapsed_region(bufnr, self._fence_rows, body_start, body_end, sign)
    if not opts.undimmed then
        Renderer.set_dim_range(bufnr, body_start, body_end)
    end
    mark_table_row_ends(bufnr, body_start, opts.table_row_ends or {})
    -- `Folds.levels` forms no fold over fewer than two drawn rows.
    local body =
        vim.api.nvim_buf_get_lines(bufnr, body_start, body_end + 1, false)
    if FenceRows.drawn_count(body) > 1 then
        local fence_row = body_start - 1
        if opts.titled then
            vim.api.nvim_buf_set_extmark(
                bufnr,
                Folds.NS_TITLED,
                fence_row,
                0,
                {}
            )
        end
        -- An open region is opened explicitly, not just left alone: a fold
        -- created after a closed one inherits its closed state
        -- (`_pending_fold_ops`).
        self:_queue_fold(body_start, opts.open == true)
    end
end

--- Append a body as one collapsed region at the end of the chat buffer.
--- @param body string[] Already prose-wrapped
--- @param sign string `sign_text` identifying the region
--- @param opts agentic.ui.MessageWriter.CollapsedRegionOpts
function MessageWriter:_append_collapsed_region(body, sign, opts)
    local region, region_offset = collapsed_region_lines(body)
    local lines = self:_take_section_break()
    local body_offset = #lines + region_offset
    vim.list_extend(lines, region)
    table.insert(lines, "")

    -- A collapsed region ends the prose run it follows, so the viewport stops
    -- being anchored to prose the reader has already passed.
    self:_release_prose_pin()
    self:_schedule_follow()

    self:_own_edit(function(bufnr)
        -- End the prose run first, for the reason write_user_prompt documents.
        self:_end_prose_run(bufnr)

        self:_append_lines(lines)

        local body_start = vim.api.nvim_buf_line_count(bufnr)
            - #lines
            + body_offset
        self:_decorate_collapsed_region(
            bufnr,
            body_start,
            body_start + #body - 1,
            sign,
            opts
        )
    end)
end

--- Follow the rows tracking the live prose run across an insertion above them.
---
--- The degenerate case of `shift_across_block`: an insert swallows nothing, so
--- every row at or after `row` moves by `delta` and the prose pin never has to
--- be released. Region signs, fold anchors and block extmarks need no help —
--- they move with their lines.
--- @param row integer 0-indexed first row the insertion displaces
--- @param delta integer number of lines inserted
function MessageWriter:_shift_prose_rows_below(row, delta)
    local function shifted(value)
        if value and value >= row then
            return value + delta
        end
        return value
    end
    self._chunk_start_line = shifted(self._chunk_start_line)
    self._prose_run_start_line = shifted(self._prose_run_start_line)
    self._prose_anchor_line = shifted(self._prose_anchor_line)
end

--- What has been placed beneath an anchor (a tool call, a compaction, the
--- last prompt, the last error, or the row group the buffer ends with) since
--- it was written.
--- @class agentic.ui.MessageWriter.Placed
--- @field mark_id? integer NS_ANCHORS mark on the last row placed beneath the anchor, its trailing blank excluded. For the last prompt or the last error, on its last row until something is placed; absent under a tool call until then.
--- @field last_kind? agentic.ui.MessageWriter.PlacedKind What was placed last; nil while nothing is
--- @field first_row_joins? boolean A first row placed here joins the anchor's last row, with no blank between

--- @alias agentic.ui.MessageWriter.PlacedKind
--- | "row" one row of a group, written as one or more lines that join the rows before it
--- | "region" a block of lines, set off by blanks

--- @param bufnr integer
--- @param mark_id integer
--- @return integer|nil row 0-indexed, nil when the mark is gone
local function anchor_mark_row(bufnr, mark_id)
    return vim.api.nvim_buf_get_extmark_by_id(bufnr, NS_ANCHORS, mark_id, {})[1]
end

--- The last row placed under an anchor, when the buffer ends right after it
--- with one `""`.
--- @param bufnr integer
--- @param placed agentic.ui.MessageWriter.Placed|nil
--- @return integer|nil last_row 0-indexed; nil when `placed` has no mark, the mark is gone, or anything else follows it
local function ends_buffer(bufnr, placed)
    local last_row = placed
        and placed.mark_id
        and anchor_mark_row(bufnr, placed.mark_id)
    if
        not last_row
        or last_row + 2 ~= vim.api.nvim_buf_line_count(bufnr)
        or vim.api.nvim_buf_get_lines(bufnr, -2, -1, false)[1] ~= ""
    then
        return nil
    end
    return last_row
end

--- What is placed beneath `anchor`, and the row content placed there next
--- goes after. Before anything is placed under a tool call that row is the
--- block's status footer: its blank and the rows after it are not the block's
--- (`write_tool_call_block`).
--- @param anchor agentic.Anchor
--- @return agentic.ui.MessageWriter.Placed|nil placed nil when the anchor is not in the buffer
--- @return integer|nil last_row 0-indexed
function MessageWriter:_resolve_anchor(anchor)
    local placed, last_row
    local id = anchor.tool_call_id
        or (anchor.after_compaction and self._last_compaction_id)
        or nil
    local tracker = id and self.tool_call_blocks[id]
    if tracker then
        placed = tracker.placed or { first_row_joins = true }
        if placed.mark_id then
            last_row = anchor_mark_row(self.bufnr, placed.mark_id)
        elseif tracker.extmark_id then
            local pos = vim.api.nvim_buf_get_extmark_by_id(
                self.bufnr,
                Renderer.NS_TOOL_BLOCKS,
                tracker.extmark_id,
                { details = true }
            )
            local start_row = pos[1]
            local end_row = pos[3] and pos[3].end_row
            -- The same sanity gate `update_tool_call_block` gives the range,
            -- for the same reason: a collapsed range addresses rows that are
            -- no longer the block's.
            if start_row and end_row and start_row < end_row then
                last_row = end_row
            end
        end
        tracker.placed = placed
    elseif not id and anchor.after_prompt then
        placed = self._prompt_anchor
        local mark_id = placed and placed.mark_id
        last_row = mark_id and anchor_mark_row(self.bufnr, mark_id)
    end

    if
        not placed
        or not last_row
        or last_row >= vim.api.nvim_buf_line_count(self.bufnr)
    then
        return nil, nil
    end
    return placed, last_row
end

--- Insert lines below `last_row`, the last row of what is placed there, and
--- record them as placed last.
---
--- A joining row (a row after a row, or a first row where
--- `placed.first_row_joins` is set) goes directly after `last_row`; anything
--- else goes after a blank of its own. Either way the content goes above the
--- trailing blank, so that row and its marks stay after it. A missing
--- trailing blank is put back.
---
--- No `###` section break: what is placed at an anchor belongs to it, so the
--- breadcrumb keeps naming the tool call or compaction above. The section
--- still closes before the prose that follows: prose already in the buffer
--- wrote its `###` at the insert row, so the lines go in above it, and prose
--- not yet written finds `_pending_section_break` still set.
---
--- Two steps of the append path are deliberately skipped, `_end_prose_run`
--- and `_release_prose_pin`: the run below a mid-buffer insert is still live,
--- and inserted content follows nothing, so releasing the pin would discard a
--- viewport promise about unrelated content.
---
--- Raw: the caller runs it inside `_own_edit` and schedules the follow.
--- @param placed agentic.ui.MessageWriter.Placed
--- @param last_row integer 0-indexed
--- @param lines string[]
--- @param kind agentic.ui.MessageWriter.PlacedKind
--- @return integer first_row 0-indexed row of `lines[1]`
function MessageWriter:_insert_after(placed, last_row, lines, kind)
    local bufnr = self.bufnr
    local separated = vim.api.nvim_buf_get_lines(
        bufnr,
        last_row + 1,
        last_row + 2,
        false
    )[1] == ""

    local joins = kind == "row"
        and (
            placed.last_kind == "row"
            or (placed.last_kind == nil and placed.first_row_joins)
        )
    local insert_row = last_row + 1
    local prefix = joins and {} or { "" }
    local suffix = separated and {} or { "" }

    local inserted = vim.list_extend(vim.list_extend({}, prefix), lines)
    vim.list_extend(inserted, suffix)
    vim.api.nvim_buf_set_lines(bufnr, insert_row, insert_row, false, inserted)
    self:_shift_prose_rows_below(insert_row, #inserted)

    local first_row = insert_row + #prefix
    placed.mark_id = vim.api.nvim_buf_set_extmark(
        bufnr,
        NS_ANCHORS,
        first_row + #lines - 1,
        0,
        { id = placed.mark_id }
    )
    placed.last_kind = kind
    return first_row
end

--- Render the thinking streamed since the last flush as one collapsed region
--- carrying the thinking glyph.
---
--- Thinking is buffered rather than streamed because the fence has to reach the
--- buffer in a single write. Held open across chunks, `_reflow_chunks` would
--- rewrite the rows it spans, and a `set_lines` over a row drops the signs on
--- it. Nothing shows meanwhile, the prose cursor included: the buffer has no
--- thinking text to put it after until the run has ended.
---
--- Call after a final write: a trailing thought otherwise stays buffered until
--- the next write, and renders after it.
function MessageWriter:flush_thought_run()
    local text = self._thought_run
    self._thought_run = nil
    if not text or vim.trim(text) == "" then
        return
    end

    local body, table_row_ends =
        self:_wrap_prose(vim.split(vim.trim(text), "\n", { plain = true }))
    self:_append_collapsed_region(body, Glyphs.THINKING_SIGN, {
        table_row_ends = table_row_ends,
    })
end

--- @class agentic.ui.MessageWriter.HookBlock : agentic.Anchor
--- @field body string[] The hook's output, unwrapped
--- @field title? string First row of the region, above the body and never wrapped
--- @field failed? boolean The hook timed out or exited non-zero with an error
--- @field for_user? boolean Text addressed to the user: left open and not dimmed

--- Write a collapsed region under `anchor` when that is still in the buffer,
--- so it reads under the call or prompt it belongs to rather than under
--- whatever has been written since. Nothing signals when a provider's
--- records arrive, so a record can arrive after later output. Appended at the
--- end otherwise: a record from a turn-boundary event has no anchor, and one
--- whose block was never rendered has nothing to sit under.
---
--- An empty body writes nothing, even with a title. A one-row body is left
--- open, titled or not, unless `opts.closed`.
--- @param anchor agentic.Anchor
--- @param title string|nil First row of the region, above the body
--- @param body string[] Already wrapped
--- @param sign string `sign_text` identifying the region
--- @param opts agentic.ui.MessageWriter.CollapsedRegionOpts `titled` is set from `title`; `table_row_ends` index into `body`
function MessageWriter:_place_collapsed_region(anchor, title, body, sign, opts)
    if #body == 0 then
        return
    end
    opts = vim.tbl_extend("force", opts, {
        titled = title ~= nil,
        open = opts.open or (#body == 1 and not opts.closed),
    })
    if title then
        body = vim.list_extend({ title }, body)
        opts.table_row_ends = vim.tbl_map(function(i)
            return i + 1
        end, opts.table_row_ends or {})
    end

    local placed, last_row = self:_resolve_anchor(anchor)
    if placed and last_row then
        local lines, body_offset = collapsed_region_lines(body)
        self:_schedule_follow()
        self:_own_edit(function(bufnr)
            local first_row =
                self:_insert_after(placed, last_row, lines, "region")
            self:_decorate_collapsed_region(
                bufnr,
                first_row + body_offset,
                first_row + body_offset + #body - 1,
                sign,
                opts
            )
        end)
        return
    end

    -- Appending under a buffered thought run would put the region above the
    -- thinking it followed; an anchored one has no such ordering to keep.
    self:flush_thought_run()
    self:_append_collapsed_region(body, sign, opts)
end

--- Render hook activity as a collapsed region carrying the hook glyph and led
--- by `block.title`, which its closed fold's foldtext leads with too. Placed
--- under the block's anchor while that is in the buffer, appended at the end
--- otherwise. An empty body writes nothing. A failed hook's region carries
--- `Glyphs.HOOK_FAILED` and is left open, so its reason reads without `zo`.
---
--- A region of its own rather than part of the tool call that triggered it: an
--- injection is a separate input the model received. It carries no heading for
--- the reason `queries/agentic/context.scm` documents — a titled heading over a
--- fenced body pins the treesitter-context breadcrumb.
--- @param block agentic.ui.MessageWriter.HookBlock
function MessageWriter:write_hook_block(block)
    local wrapped, table_row_ends = self:_wrap_prose(block.body)
    local sign = (block.failed and Glyphs.HOOK_FAILED or Glyphs.HOOK) .. " "
    self:_place_collapsed_region(block, block.title, wrapped, sign, {
        open = block.failed or block.for_user,
        undimmed = block.for_user,
        table_row_ends = table_row_ends,
    })
end

--- Render skills the provider made available to the model as a collapsed
--- region carrying the skill glyph and led by `skills.title`. Placed under
--- its anchor while that is in the buffer, appended at the end otherwise. Left
--- open for a single skill. The rows are not wrapped, so each skill name stays
--- whole.
--- @param skills agentic.DiscoveredSkills
function MessageWriter:write_discovered_skills(skills)
    self:_place_collapsed_region(
        skills,
        skills.title,
        skills.body,
        Glyphs.KIND.skill .. " ",
        {}
    )
end

--- Append a dimmed row `title` signed with `glyph` that folds `body` beneath
--- it, closed even over one body row, so it takes one row of the chat. An
--- empty body leaves the title alone, unfolded. The body is wrapped as prose,
--- the title is not. Does not end the turn.
--- @param title string
--- @param body string[]
--- @param glyph string
function MessageWriter:write_folded_row(title, body, glyph)
    --- @type string|nil
    local head = title
    if #body == 0 then
        head, body = nil, { title }
    end
    local wrapped, table_row_ends = self:_wrap_prose(body)
    self:_place_collapsed_region({}, head, wrapped, glyph .. " ", {
        closed = true,
        table_row_ends = table_row_ends,
    })
end

--- Write a system message at the end, signed with `Glyphs.SYSTEM_PROMPT`:
--- its text folded closed under a title, led by a row naming its preset,
--- and a dimmed row for a change of the tools. No heading: it is an input the model
--- received, and can arrive between tool calls.
--- @param message agentic.SystemMessage
function MessageWriter:write_system_message(message)
    if message.text ~= "" then
        local body = {}
        if message.preset then
            body = {
                string.format(
                    "(%s system prompt, not readable)",
                    message.preset
                ),
                "",
            }
        end
        vim.list_extend(body, vim.split(message.text, "\n", { plain = true }))
        self:write_folded_row(
            message.update and "System prompt update" or "System prompt",
            body,
            Glyphs.SYSTEM_PROMPT
        )
    end

    --- @param names string[]
    --- @return string
    local function code_spans(names)
        return table.concat(
            vim.tbl_map(function(name)
                return MarkdownGuard.whole_within(name, math.huge)
            end, names),
            ", "
        )
    end
    local changes = {}
    if #message.tools_added > 0 then
        table.insert(changes, "added: " .. code_spans(message.tools_added))
    end
    if #message.tools_removed > 0 then
        table.insert(changes, "removed: " .. code_spans(message.tools_removed))
    end
    if #changes > 0 then
        self:_place_dim_row(
            {},
            "Tools " .. table.concat(changes, "; "),
            Glyphs.SYSTEM_PROMPT
        )
    end
end

--- Write `text` as a dimmed row signed with `glyph`, right after `anchor`,
--- or at the end when that is not in the buffer (`_place_row`).
--- @param anchor agentic.Anchor
--- @param text string
--- @param glyph string
function MessageWriter:_place_dim_row(anchor, text, glyph)
    self:_place_row(anchor, text, function(bufnr, at)
        vim.api.nvim_buf_set_extmark(bufnr, Renderer.NS_DECORATIONS, at, 0, {
            sign_text = glyph .. " ",
            sign_hl_group = Theme.HL_GROUPS.GLYPH_AGENT,
        })
        Renderer.set_dim_range(bufnr, at, at)
    end)
end

--- @class agentic.ui.MessageWriter.HookRow : agentic.Anchor
--- @field text string The row, never wrapped
--- @field failed? boolean Signed with Glyphs.HOOK_FAILED

--- Write one dimmed row under the hook glyph, or the failed hook glyph when
--- `hook.failed`, right after what caused it, or
--- at the end when that is not in the buffer (`_place_row`).
--- @param hook agentic.ui.MessageWriter.HookRow
function MessageWriter:write_hook_row(hook)
    self:_place_dim_row(
        hook,
        hook.text,
        hook.failed and Glyphs.HOOK_FAILED or Glyphs.HOOK
    )
end

--- Write one file the provider loaded into context as a row right after what
--- caused it, or at the end when that is not in the buffer (`_place_row`).
--- The row is the path as one code span, signed with the read glyph: a load
--- is a file read.
--- @param file agentic.LoadedFile
function MessageWriter:write_loaded_file(file)
    -- The span's backtick run is safe for any path, and `gf` stops at the
    -- concealed backticks.
    local path = MarkdownGuard.whole_within(
        FileSystem.to_smart_path(file.path),
        math.huge
    )
    -- Undimmed, like a Read call's heading.
    self:_place_row(file, path, function(bufnr, at)
        vim.api.nvim_buf_set_extmark(bufnr, Renderer.NS_DECORATIONS, at, 0, {
            sign_text = Glyphs.KIND.read .. " ",
            sign_hl_group = Theme.HL_GROUPS.GLYPH_AGENT,
        })
    end)
end

--- Write `text` as one row indented two spaces, right after `anchor`, or at
--- the end when the anchor is not in the buffer. Rows under one anchor are
--- contiguous.
--- @param anchor agentic.Anchor
--- @param text string
--- @param decorate fun(bufnr: integer, row: integer) Called with the written row, 0-indexed
function MessageWriter:_place_row(anchor, text, decorate)
    -- Indented less than a code block's four spaces so markdown keeps it a
    -- paragraph.
    local row = "  " .. text

    self:_schedule_follow()
    local placed, last_row = self:_resolve_anchor(anchor)
    if placed and last_row then
        self:_own_edit(function(bufnr)
            decorate(
                bufnr,
                self:_insert_after(placed, last_row, { row }, "row")
            )
        end)
        return
    end

    self:flush_thought_run()
    self:_release_prose_pin()
    self:_own_edit(function(bufnr)
        self:_end_prose_run(bufnr)
        decorate(bufnr, self:_append_row(row))
    end)
end

--- Append one row at the end of the buffer. It joins the row group the buffer
--- ends with while nothing has been written after that group, and otherwise
--- starts one. A pending section break stays pending for the prose or region
--- written next.
--- @param row string
--- @return integer row_index 0-indexed row the text went on
function MessageWriter:_append_row(row)
    local bufnr = self.bufnr
    local group = self._end_rows
    local group_end = ends_buffer(bufnr, group)
    if group and group_end then
        return self:_insert_after(group, group_end, { row }, "row")
    end

    self:_append_lines({ row, "" })
    local row_index = vim.api.nvim_buf_line_count(bufnr) - 2
    self._end_rows = {
        mark_id = vim.api.nvim_buf_set_extmark(
            bufnr,
            NS_ANCHORS,
            row_index,
            0,
            { id = group and group.mark_id }
        ),
        last_kind = "row",
    }
    return row_index
end

--- The identity sign for a prompt heading row: the command's own glyph when the
--- prompt is a `/command`, the generic prompt marker otherwise.
---
--- A forwarded command reaches the buffer as a prompt like any other text, so
--- without this every one of them would read as "the user said something". The
--- word carries more than the marker does, and the same word gets the same
--- glyph whether the provider or `SessionManager` answers it — a local
--- command's notice takes its sign from the same table.
--- A prompt with an author takes `Glyphs.AUTHOR[author]` instead.
--- @param text string Raw prompt text
--- @param author string|nil Key of `Glyphs.AUTHOR`; nil for the user
--- @return string sign
function MessageWriter.prompt_sign(text, author)
    if author then
        -- A saved row can name an author no longer registered.
        return (Glyphs.AUTHOR[author] or Glyphs.PROMPT) .. " "
    end
    local word = PromptBlocks.command(text)
    if not word then
        return Glyphs.PROMPT .. " "
    end
    return (Glyphs.COMMAND[word] or Glyphs.COMMAND_DEFAULT) .. " "
end

--- Write a user prompt to the chat buffer as a bracketed region: the heading
--- row takes an identity mark (which also drives `[[`/`]]` navigation), and a
--- multi-line prompt grows a `│`/`╰─` rail beneath it. Standalone rather than
--- delegating to write_message: it owns those signs and needs the heading row
--- post-append to place them.
--- @param text string Raw prompt text (first line becomes the `## ` heading)
--- @param extra_lines string[]|nil Display-only lines appended after the prompt
---        body (selected code / referenced files / diagnostics)
--- @param author string|nil Who wrote the prompt, a key of `Glyphs.AUTHOR`; nil for the user
--- @param payload any Value attached to the prompt heading. Nil attaches none
function MessageWriter:write_user_prompt(text, extra_lines, author, payload)
    self:flush_thought_run()

    local lines = prompt_heading_lines(text)
    vim.list_extend(lines, extra_lines or {})

    local flat = vim.split(table.concat(lines, "\n"), "\n", { plain = true })
    -- An unclosed fence would swallow everything written after the prompt into
    -- the prompt's own code block.
    close_fence(flat)
    local table_row_ends
    flat, table_row_ends = self:_wrap_prose(flat)

    self:_schedule_follow()

    self:_own_edit(function(bufnr)
        -- End the prose run first. right_gravity=false survives appends but NOT
        -- a set_lines over the mark row, and prompt writes do not reset
        -- _chunk_start_line, so during replay (thought → prompt → thought) a
        -- later reflow range could span the heading and drag the marker.
        -- Mirrors the guard in write_tool_call_block.
        self:_end_prose_run(bufnr)

        self:_append_lines(flat)
        self:_append_lines({ "" })

        local heading_row = vim.api.nvim_buf_line_count(bufnr) - #flat - 1

        -- The sign rides on the marker itself, so there is no separate scan.
        local mark = vim.api.nvim_buf_set_extmark(
            bufnr,
            MessageWriter.NS_USER_ACTIONS,
            heading_row,
            0,
            {
                right_gravity = false,
                sign_text = MessageWriter.prompt_sign(text, author),
                sign_hl_group = Theme.HL_GROUPS.GLYPH_USER,
            }
        )
        self._prompt_payloads[mark] = payload

        render_region_rail(
            bufnr,
            self._fence_rows,
            heading_row,
            heading_row + #flat - 1
        )
        mark_table_row_ends(bufnr, heading_row, table_row_ends)

        -- What the provider does with the prompt before replying is written
        -- under it, however late its record arrives (`_resolve_anchor`).
        if self._prompt_anchor then
            vim.api.nvim_buf_del_extmark(
                bufnr,
                NS_ANCHORS,
                self._prompt_anchor.mark_id
            )
        end
        self._prompt_anchor = {
            mark_id = vim.api.nvim_buf_set_extmark(
                bufnr,
                NS_ANCHORS,
                heading_row + #flat - 1,
                0,
                {}
            ),
        }
    end)
end

--- @class agentic.ui.MessageWriter.Notice
--- @field glyph string Identity glyph, stamped as the heading row's sign (see agentic.glyphs)
--- @field title string Heading text. Raw, not backtick-wrapped: an underscore or stray backtick in it can corrupt the heading through markdown inline parsing, the same exposure a user prompt's heading already carries.
--- @field detail? string One dimmed line under the heading
--- @field body? string[] Already-formatted markdown lines placed under the heading, after `detail`
--- @field fold_body? string[] Markdown lines placed prose-wrapped in a fence after `body`. Longer than one line, the fence is folded closed
--- @field glyph_hl? string Highlight group for the sign; defaults to Theme's GLYPH_USER
--- @field mid_turn? boolean True while a turn or replay that finalizes the writer at its own end is being written. Decides whether the notice closes the turn — see write_notice.
--- @field id? string Id to find the notice by. Must be unique per writer

--- The rows of a notice and where its folded body sits in them.
--- @class agentic.ui.MessageWriter.NoticeLayout
--- @field lines string[] Heading and body, without a trailing blank
--- @field fold_offset? integer 0-indexed offset of the fenced body's first row in `lines`; nil without a fenced body
--- @field fold_rows integer Rows of the fenced body through its last drawn row (`FenceRows.drawn_count`)
--- @field table_row_ends integer[] Rows of the fenced body that end a wrapped table row (`_wrap_prose`)

--- The rows of a notice.
--- @param notice agentic.ui.MessageWriter.Notice
--- @return agentic.ui.MessageWriter.NoticeLayout
function MessageWriter:_notice_layout(notice)
    -- Never wrapped or truncated: an ATX heading has to stay on one row, and
    -- the title is the notice's whole record of the command, and the part
    -- that would be cut can be the path it exists to report. Under
    -- `nowrap`, a title wider than the chat window runs past its edge and is
    -- reached by scrolling horizontally.
    local lines = { "## " .. notice.title, notice.detail }
    vim.list_extend(lines, notice.body or {})
    local fold_body, table_row_ends = self:_wrap_prose(notice.fold_body or {})
    --- @type integer|nil
    local fold_offset
    if #fold_body > 0 then
        -- Fenced even as one line, so no markdown in it can open a block that
        -- outlives the notice.
        local fence = TextWrap.safe_fence(fold_body)
        table.insert(lines, fence .. "markdown-fold")
        fold_offset = #lines
        vim.list_extend(lines, fold_body)
        table.insert(lines, fence)
    end
    --- @type agentic.ui.MessageWriter.NoticeLayout
    local layout = {
        lines = lines,
        fold_offset = fold_offset,
        fold_rows = FenceRows.drawn_count(fold_body),
        table_row_ends = table_row_ends,
    }
    return layout
end

--- Decorate a notice whose rows are in the buffer from `heading_row` on: the
--- heading's mark in NS_USER_ACTIONS with its sign, the id, the dimmed
--- detail, the folded body and the rail. Raw: the caller runs it inside
--- `_own_edit`.
--- @param heading_row integer 0-indexed
--- @param notice agentic.ui.MessageWriter.Notice
--- @param layout agentic.ui.MessageWriter.NoticeLayout The notice's `_notice_layout`
function MessageWriter:_decorate_notice(heading_row, notice, layout)
    local bufnr = self.bufnr
    local mark = vim.api.nvim_buf_set_extmark(
        bufnr,
        MessageWriter.NS_USER_ACTIONS,
        heading_row,
        0,
        {
            right_gravity = false,
            sign_text = notice.glyph .. " ",
            sign_hl_group = notice.glyph_hl or Theme.HL_GROUPS.GLYPH_USER,
        }
    )
    if notice.id then
        self._notices[notice.id] = { mark = mark, height = #layout.lines }
    end

    if notice.detail then
        Renderer.set_dim_range(bufnr, heading_row + 1, heading_row + 1)
    end
    local fold_offset = layout.fold_offset
    if fold_offset then
        mark_table_row_ends(
            bufnr,
            heading_row + fold_offset,
            layout.table_row_ends
        )
    end
    -- `Folds.levels` forms no fold over fewer than two drawn rows.
    if fold_offset and layout.fold_rows > 1 then
        self:_queue_fold(heading_row + fold_offset, false)
    end

    render_region_rail(
        bufnr,
        self._fence_rows,
        heading_row,
        heading_row + #layout.lines - 1
    )
end

--- Write a glyph-signed heading row that is not part of the agent's stream,
--- such as the result of a locally-handled command.
---
--- Its row carries an identity sign in the same channel as a prompt's own and
--- is navigable with `[[`/`]]`. A notice with rows under its heading grows a
--- `│`/`╰─` rail over them.
---
--- Always `##`. The heading level says whose row it is, not when it was written
--- (§ "Heading levels" in the `rendering` skill): a notice is a sibling of the
--- prompts, and `###` would file it among the running turn's tool calls.
--- Mid-turn that costs a breadcrumb — the notice closes the `## prompt`
--- section, so `queries/agentic/context.scm` pins the notice title
--- over the rest of the turn's prose (tool calls still pin their own `###`
--- head; innermost wins). Accepted: the title is the scope or model that just
--- changed, which is the more useful thing to see at that point anyway.
---
--- `mid_turn` decides only the turn boundary. Between turns the notice
--- finalizes; mid-turn it must NOT, since finalizing resets cross-turn state
--- the running turn still needs.
--- @param notice agentic.ui.MessageWriter.Notice
function MessageWriter:write_notice(notice)
    self:flush_thought_run()

    local layout = self:_notice_layout(notice)
    -- The trailing blank belongs to no notice.
    local lines = vim.list_extend(vim.list_extend({}, layout.lines), { "" })

    -- A notice ends the prose run it interrupts: without this the viewport
    -- stays anchored to the pre-notice prose, since the re-pin check only
    -- fires once the anchor is nil.
    self:_release_prose_pin()
    self:_schedule_follow()

    self:_own_edit(function(bufnr)
        -- End the prose run first, for the reason write_user_prompt documents.
        self:_end_prose_run(bufnr)

        self:_append_lines(lines)

        local heading_row = vim.api.nvim_buf_line_count(bufnr) - #lines
        self:_decorate_notice(heading_row, notice, layout)
    end)

    -- No section break to request: a `##` heading already closes whatever
    -- section it interrupts, so prose resuming after the notice needs no
    -- boundary line of its own.
    --
    -- Ends the turn directly rather than through
    -- `SessionManager:_finalize_turn`: a client-side notice dispatched nothing,
    -- so there is no usage to stamp and no hook activity to drain.
    if not notice.mid_turn then
        self:finalize_turn()
    end
end

--- The current 0-indexed row of the heading of the notice written with `id`.
--- @param id string
--- @return integer|nil row Nil when no notice has the id
function MessageWriter:notice_row(id)
    local notice = self._notices[id]
    if not notice then
        return nil
    end
    local pos = vim.api.nvim_buf_get_extmark_by_id(
        self.bufnr,
        MessageWriter.NS_USER_ACTIONS,
        notice.mark,
        {}
    )
    return pos[1]
end

--- The id of the notice whose heading or body covers `row`.
--- @param row integer 0-indexed
--- @return string|nil id Nil when no notice with an id covers it
function MessageWriter:notice_at(row)
    for id, notice in pairs(self._notices) do
        local heading_row = self:notice_row(id)
        if
            heading_row
            and row >= heading_row
            and row < heading_row + notice.height
        then
            return id
        end
    end
    return nil
end

--- Write a note from another agent as a notice headed by its kind and
--- sender, with its text as a folded markdown body.
--- @param note agentic.ui.ChatHistory.AgentNoteMessage
--- @param mid_turn boolean See `agentic.ui.MessageWriter.Notice`
function MessageWriter:write_agent_note(note, mid_turn)
    self:write_notice({
        glyph = note.customType == "agent-report" and Glyphs.HANDBACK
            or Glyphs.MESSAGE_RECEIVED,
        glyph_hl = Theme.HL_GROUPS.GLYPH_AGENT,
        title = string.format(
            "%s from agent %s",
            ChatHistory.note_kind(note),
            PiAgents.short_id(note.from)
        ),
        fold_body = vim.split(vim.trim(note.text), "\n", { plain = true }),
        mid_turn = mid_turn,
    })
end

--- Extmark option keys that `write_user_prompt` sets on a prompt heading
--- mark.
local PROMPT_MARK_KEYS = { "right_gravity", "sign_text", "sign_hl_group" }

--- Start of the notice id of a fork link, followed by the other session's id.
MessageWriter.FORK_NOTICE = "fork:"

--- Write a link to the other chat of a fork as a notice with id
--- `FORK_NOTICE .. link.chat_id`, showing the other chat's buffer name:
--- at the end, or above the prompt heading `before_mark` marks. Never ends a
--- turn: the link can be written while one runs.
--- @param link agentic.ui.ChatHistory.ForkLink
--- @param before_mark integer|nil A prompt heading mark in NS_USER_ACTIONS
function MessageWriter:write_fork_link(link, before_mark)
    --- @type agentic.ui.MessageWriter.Notice
    local notice = {
        glyph = Glyphs.FORK,
        title = link.title,
        detail = string.format(
            "Forked %s %s",
            link.direction,
            BufferNames.format({ key = link.chat_id })
        ),
        id = MessageWriter.FORK_NOTICE .. link.chat_id,
        mid_turn = true,
    }
    if not before_mark then
        self:write_notice(notice)
        return
    end

    local layout = self:_notice_layout(notice)
    local lines = vim.list_extend(vim.list_extend({}, layout.lines), { "" })
    self:_schedule_follow()
    self:_own_edit(function(bufnr)
        local mark = vim.api.nvim_buf_get_extmark_by_id(
            bufnr,
            MessageWriter.NS_USER_ACTIONS,
            before_mark,
            { details = true }
        )
        local row = mark[1]
        if not row then
            return
        end
        vim.api.nvim_buf_set_lines(bufnr, row, row, false, lines)
        self:_shift_prose_rows_below(row, #lines)
        -- The heading mark has left gravity, so it stayed on the first row
        -- inserted. Range ends at the row, such as a dim range above, stay
        -- there too, which leaves them where they were.
        local opts = { id = before_mark }
        for _, key in ipairs(PROMPT_MARK_KEYS) do
            opts[key] = mark[3][key]
        end
        vim.api.nvim_buf_set_extmark(
            bufnr,
            MessageWriter.NS_USER_ACTIONS,
            row + #lines,
            0,
            opts
        )
        self:_decorate_notice(row, notice, layout)
    end)
end

--- The nearest prompt heading at or above `row` that was written with a
--- payload, and its row.
--- @param row integer 0-indexed
--- @return { payload: any, row: integer }|nil
function MessageWriter:prompt_payload_at(row)
    if row < 0 then
        return nil
    end
    -- From the end of `row` back to the buffer start.
    local marks = vim.api.nvim_buf_get_extmarks(
        self.bufnr,
        MessageWriter.NS_USER_ACTIONS,
        { row, -1 },
        0,
        {}
    )
    for _, mark in ipairs(marks) do
        local payload = self._prompt_payloads[mark[1]]
        if payload ~= nil then
            return { payload = payload, row = mark[2] }
        end
    end
    return nil
end

--- The prompt heading mark written with `payload`.
--- @param payload any
--- @return integer|nil mark In NS_USER_ACTIONS
function MessageWriter:prompt_mark_of(payload)
    for mark, value in pairs(self._prompt_payloads) do
        if value == payload then
            return mark
        end
    end
    return nil
end

local HEADING = "## Error"
local HEADING_PREFIX_LEN = #"## "

--- The words of a string, one space between each.
--- @param text string
--- @return string
local function collapse_spaces(text)
    return vim.trim((text:gsub("%s+", " ")))
end

--- Delete the prose run's last paragraph when it says the same thing as `text`.
---
--- A fatal error reaches the chat twice: the provider streams it as assistant
--- prose, then returns it again as the prompt's JSON-RPC error. Only the second
--- copy carries the class and the reset time the plugin acts on, so the prose
--- copy is the one to drop — otherwise the reader sees the sentence, then sees
--- it again under `## Error`.
---
--- Matching is on words alone: the prose copy has been hard-wrapped to the
--- window by now and the error copy has not, so the two differ only in where
--- their line breaks fall. Only the run's *last* paragraph is a candidate, so a
--- duplicate spanning several paragraphs falls through and renders twice —
--- fail-safe, the direction that never eats prose the provider meant.
--- @param bufnr integer
--- @param run_start integer 0-indexed row the prose run began on
--- @param text string What the error is about to report
--- @return boolean removed
local function drop_repeated_prose(bufnr, run_start, text)
    local rows = vim.api.nvim_buf_get_lines(bufnr, run_start, -1, false)

    local last = #rows
    while last >= 1 and not rows[last]:match("%S") do
        last = last - 1
    end
    if last < 1 then
        return false
    end
    local first = last
    while first > 1 and rows[first - 1]:match("%S") do
        first = first - 1
    end

    local paragraph = table.concat(vim.list_slice(rows, first, last), " ")
    if collapse_spaces(paragraph) ~= collapse_spaces(text) then
        return false
    end

    -- The rows the run opened on (the empty `###` that closed the section of
    -- the block above) introduce nothing once the only paragraph they led is
    -- gone, so they go with it.
    local leads_run = table
        .concat(vim.list_slice(rows, 1, first - 1), "")
        :match("^[#%s]*$") ~= nil
    vim.api.nvim_buf_set_lines(
        bufnr,
        run_start + (leads_run and 0 or first - 1),
        -1,
        false,
        {}
    )
    return true
end

--- Stamp ERROR_BODY over every non-blank row of an inclusive range.
--- @param bufnr integer
--- @param from_row integer 0-indexed first row
--- @param to_row integer 0-indexed last row, inclusive
local function highlight_error_body(bufnr, from_row, to_row)
    local rows = vim.api.nvim_buf_get_lines(bufnr, from_row, to_row + 1, false)
    for i, line in ipairs(rows) do
        if line ~= "" then
            vim.api.nvim_buf_set_extmark(bufnr, NS_ERROR, from_row + i - 1, 0, {
                end_col = #line,
                hl_group = Theme.HL_GROUPS.ERROR_BODY,
            })
        end
    end
end

--- Write an error message to the chat buffer as a signed, red-highlighted
--- region: `## Error` on the heading row under the error glyph, the provider's
--- own words wrapped beneath it, a `│`/`╰─` rail marking how far it reaches.
---
--- The `##` heading puts the error where it belongs in the section tree: a
--- turn-level report from the provider, a sibling of the prompt it answers, not
--- one of that turn's `###` tool calls. The identity sign stays out of
--- NS_USER_ACTIONS, unlike a prompt's or a notice's: `[[`/`]]` walks what the
--- user did, and an error is not that.
---
--- Opens a response group directly under the region, outside its rail, and
--- closes any earlier error's group.
--- @param err agentic.AgentClient.Error
--- @return string|nil error_type Error class for caller to dispatch on
--- @return number|nil reset_epoch Epoch seconds when usage resets (for usage_limit errors)
function MessageWriter:write_error_message(err)
    self:flush_thought_run()

    local body_lines, error_type, reset_epoch = ErrorReport.format(err)
    local all_lines = { HEADING }
    vim.list_extend(all_lines, (self:_wrap_prose(body_lines)))

    self:_release_prose_pin()
    self:_schedule_follow()

    self:_own_edit(function(bufnr)
        -- Before the run is bracketed, not after: `_end_prose_run` leaves the
        -- final bracket's marks untracked, and marks inside a deleted range
        -- collapse onto the deletion point instead of going with the text — a
        -- `╰─` stranded on the error's own heading row, with no id to free it.
        -- Every other mark that can fall in the range is tracked and freed by
        -- id.
        local run_start = self._prose_run_start_line
        if
            run_start
            and drop_repeated_prose(
                bufnr,
                run_start,
                ErrorReport.reported_text(body_lines)
            )
        then
            self:_abandon_prose_run(bufnr)
        end

        -- An error ends the prose run. Without this the error block lands inside
        -- a fence the interrupted prose left open, and finalize_turn's reflow
        -- would later span it and move its NS_ERROR extmarks.
        self:_end_prose_run(bufnr)

        local was_empty = BufHelpers.is_buffer_blank(bufnr)
        self:_append_lines(all_lines)

        local end_row = vim.api.nvim_buf_line_count(bufnr) - 1
        local start_row = end_row - #all_lines + 1
        if was_empty then
            start_row = 0
        end

        -- Highlight "Error" portion of "## Error" (after "## ")
        vim.api.nvim_buf_set_extmark(
            bufnr,
            NS_ERROR,
            start_row,
            HEADING_PREFIX_LEN,
            {
                end_col = #HEADING,
                hl_group = Theme.HL_GROUPS.ERROR_HEADING,
                priority = 200,
            }
        )
        highlight_error_body(bufnr, start_row + 1, end_row)

        vim.api.nvim_buf_set_extmark(
            bufnr,
            Renderer.NS_DECORATIONS,
            start_row,
            0,
            {
                sign_text = Glyphs.ERROR .. " ",
                sign_hl_group = Theme.HL_GROUPS.ERROR_HEADING,
            }
        )
        render_region_rail(bufnr, self._fence_rows, start_row, end_row)

        self:_append_lines({ "" })

        self:_close_error_responses()
        self._error_responses = {
            mark_id = vim.api.nvim_buf_set_extmark(
                bufnr,
                NS_ANCHORS,
                end_row,
                0,
                {}
            ),
            first_row_joins = true,
        }
    end)

    return error_type, reset_epoch
end

--- Write a line about an error, in one of two styles, after ending an open
--- prose run.
---
--- While the last error is the last thing written in its turn, the line is a
--- response to it (when queued prompts send, a returned prompt) and goes dimmed,
--- with no sign, directly under the error and any responses already there.
--- Otherwise it is a standalone notice (a truncated queue): its own block, in the error style, with no region.
--- @param text string The action hint text (e.g. "Prompt returned to the input.")
function MessageWriter:write_error_action(text)
    self:flush_thought_run()
    self:_release_prose_pin()
    self:_schedule_follow()

    local lines = self:_wrap_prose({ text })

    self:_own_edit(function(bufnr)
        -- Mid-run, the line would otherwise land inside the run, and the
        -- run's later reflow would span its rows.
        self:_end_prose_run(bufnr)

        local group = self._error_responses
        local last_row = ends_buffer(bufnr, group)
        if group and last_row then
            local first_row = self:_insert_after(group, last_row, lines, "row")
            Renderer.set_dim_range(bufnr, first_row, first_row + #lines - 1)
            return
        end

        self:_close_error_responses()
        self:_append_lines(lines)
        self:_append_lines({ "" })

        local end_row = vim.api.nvim_buf_line_count(bufnr) - 2
        highlight_error_body(bufnr, end_row - #lines + 1, end_row)
    end)
end

--- Close out a turn: reset per-turn state, end the prose run, and leave one
--- trailing blank row.
function MessageWriter:finalize_turn()
    -- A turn ending mid-thought (a cancel, most often) still owes the reader
    -- the thinking it did. The flush ends the prose run before it, so a turn
    -- of prose → thinking closes with nothing left to bracket.
    self:flush_thought_run()

    -- Reset ALL per-turn state at the turn boundary. Any flag that was set
    -- during the turn must be cleared here, otherwise it silently corrupts
    -- subsequent turns (the "stuck 1 message behind" family of bugs).
    self._pending_section_break = false
    self:_release_prose_pin()
    self:_close_error_responses()
    self:_schedule_follow()

    self:_own_edit(function(bufnr)
        self:_end_prose_run(bufnr)
    end)
end

--- Flush the buffered thought run and end the open prose run. Touches no
--- cross-turn state, so it is safe to call mid-turn.
function MessageWriter:end_runs()
    if not vim.api.nvim_buf_is_valid(self.bufnr) then
        return
    end
    self:flush_thought_run()
    self:_release_prose_pin()
    self:_schedule_follow()
    self:_own_edit(function(bufnr)
        self:_end_prose_run(bufnr)
    end)
end

--- Append a `## <text>` heading that opens one subagent's section. Touches no
--- cross-turn state, so it is safe to call mid-turn.
--- @param text string
function MessageWriter:write_subagent_heading(text)
    self:flush_thought_run()
    -- The heading ends the prose run it interrupts, as a notice does.
    self:_release_prose_pin()
    self:_schedule_follow()
    self:_own_edit(function(bufnr)
        self:_end_prose_run(bufnr)
        self:_append_lines({ "## " .. text, "" })
    end)
end

--- Current rows of a tool call block, read from its range extmark.
--- @param block agentic.ui.MessageWriter.ToolCallBlock
--- @return integer|nil start_row header row, nil when the range extmark is absent or deleted
--- @return integer|nil end_row footer row
function MessageWriter:_block_rows(block)
    if not block.extmark_id then
        return nil, nil
    end
    local pos = vim.api.nvim_buf_get_extmark_by_id(
        self.bufnr,
        Renderer.NS_TOOL_BLOCKS,
        block.extmark_id,
        { details = true }
    )
    local details = pos[3]
    if not pos[1] or not details or not details.end_row then
        return nil, nil
    end
    return pos[1], details.end_row
end

--- The head row of a tracked tool call block.
--- @param tool_call_id string
--- @return integer|nil row 0-indexed; nil when the call is untracked or its range extmark is gone
function MessageWriter:tool_call_row(tool_call_id)
    local block = self.tool_call_blocks[tool_call_id]
    return block and (self:_block_rows(block))
end

--- Stamp the per-turn footer on the buffer's last row: dim, right-aligned
--- virt_text like `<note> · 1.2k in · 0.4k out`. Missing or all-zero usage
--- (stalls, cancels, and silent upstream auth failures emit zeros — a "0"
--- would mislead) is left out; with no note either, nothing is stamped.
--- @param usage { inputTokens?: number, outputTokens?: number }|nil
--- @param note string|nil Model-side metadata of the turn, before the usage
function MessageWriter:set_turn_usage(usage, note)
    local parts = { note }
    local input = type(usage) == "table" and usage.inputTokens or 0
    local output = type(usage) == "table" and usage.outputTokens or 0
    if input ~= 0 or output ~= 0 then
        table.insert(
            parts,
            string.format(
                "%s in · %s out",
                TextWrap.abbreviate_count(input),
                TextWrap.abbreviate_count(output)
            )
        )
    end
    if #parts == 0 or not vim.api.nvim_buf_is_valid(self.bufnr) then
        return
    end

    local text = table.concat(parts, " · ")
    local last_row = vim.api.nvim_buf_line_count(self.bufnr) - 1
    vim.api.nvim_buf_set_extmark(self.bufnr, NS_TURN_USAGE, last_row, 0, {
        virt_text = { { text, Theme.HL_GROUPS.TURN_USAGE } },
        virt_text_pos = "right_align",
    })
end

--- Rows in `first`..`last` of `bufnr` that a fenced code block of its own
--- tree covers, delimiter rows included.
--- @param bufnr integer
--- @param first integer 0-indexed
--- @param last integer 0-indexed, inclusive
--- @return table<integer, true>|nil rows 1-based offsets from `first`; nil when the buffer has no parser
local function buffer_code_rows(bufnr, first, last)
    local parser = vim.treesitter.get_parser(bufnr)
    if not parser then
        return nil
    end
    parser:parse()
    return Treesitter.code_block_rows(parser, first, last)
end

--- Reflow prose in the region written by write_message_chunk.
--- When `flush_all` is false (during streaming), only reflows complete
--- paragraphs — up to the last blank line, leaving the in-progress
--- paragraph untouched. When true (response finished), reflows everything.
---
--- `flush_all` is the end of the prose run, so it closes an unclosed fence — see
--- `close_fence` — and releases the run. Reached through `_end_prose_run`, its
--- only caller, which brackets the run the release drops.
--- The streaming path keeps `_chunk_start_line`
--- outside any open fence so that check sees the opener.
--- @param bufnr integer
--- @param flush_all? boolean
function MessageWriter:_reflow_chunks(bufnr, flush_all)
    if flush_all then
        self._prose_run_start_line = nil
        self._prose_region_ids = nil
    end

    local start = self._chunk_start_line
    if not start then
        return
    end

    local buf_end = vim.api.nvim_buf_line_count(bufnr)
    if start >= buf_end then
        -- Nothing to reflow, but still clear the marker on flush so the
        -- next turn recalculates from scratch. Without this, the stale
        -- _chunk_start_line carries over and corrupts the next turn's reflow.
        if flush_all then
            self._chunk_start_line = nil
        end
        return
    end

    local reflow_end = buf_end -- 0-indexed exclusive

    if not flush_all then
        -- Find the last blank line in the range (excluding the final line
        -- which is still being appended to). Reflow up to and including it.
        local last_blank = nil
        local lines = vim.api.nvim_buf_get_lines(bufnr, start, buf_end, false)
        for i = #lines - 1, 1, -1 do -- skip last line (index #lines)
            if lines[i]:match("^%s*$") then
                last_blank = start + (i - 1) -- lines[1] = buffer line `start`
                break
            end
        end
        if not last_blank then
            return -- no complete paragraph yet
        end
        reflow_end = last_blank + 1 -- exclusive, include the blank line

        -- Stop short of an open fence: blank lines inside a code block would
        -- otherwise advance the marker into it.
        local _, opener = TextWrap.unclosed_fence(
            vim.list_slice(lines, 1, reflow_end - start)
        )
        if opener then
            reflow_end = start + opener - 1
            if reflow_end <= start then
                return
            end
        end
    end

    local raw = vim.api.nvim_buf_get_lines(bufnr, start, reflow_end, false)
    -- Code rows come from the buffer's tree: the slice alone lacks the
    -- containers above it.
    local wrapped, table_row_ends =
        self:_wrap_prose(raw, buffer_code_rows(bufnr, start, reflow_end - 1))

    if not vim.deep_equal(raw, wrapped) then
        vim.api.nvim_buf_set_lines(bufnr, start, reflow_end, false, wrapped)
        -- The replacement displaces the signs it spans, so the live region is
        -- rebuilt over the rewrapped rows. Not on the flush path, where
        -- `_end_prose_run` stamps the final bracket straight after.
        if not flush_all then
            self:_rebuild_prose_region(bufnr)
        end
    end
    mark_table_row_ends(bufnr, start, table_row_ends)

    if flush_all then
        -- Same job as `close_fence`, but appended to the buffer: reflow_end is
        -- the end of the buffer here, and extending `wrapped` would also extend
        -- `raw`, which wrap_prose returns unchanged at `wrap_width` 0.
        local fence = TextWrap.unclosed_fence(wrapped)
        if fence then
            self:_append_lines({ fence })
        end
        self._chunk_start_line = nil
    else
        -- Advance past the reflowed region
        self._chunk_start_line = start + #wrapped
    end
end

--- Add a thought chunk to the thinking run. Thinking accumulates out of the
--- buffer until the run ends; the answer that follows is what ends it, and
--- has to be written after it (`flush_thought_run`).
--- @param chunk agentic.MessageChunk
function MessageWriter:write_thought_chunk(chunk)
    local text = chunk_text(chunk)
    if not text then
        return
    end
    self._thought_run = (self._thought_run or "") .. text
    -- The prose has stopped.
    self:hide_prose_cursor()
end

--- Append a message chunk to the prose at the end of the chat buffer.
--- @param chunk agentic.MessageChunk
--- @param starts_response boolean|nil The chunk starts a new model response, which is separated by a blank line from prose it follows
--- @param live boolean|nil The agent is still writing: show the prose cursor after the chunk, until the run ends or `hide_prose_cursor`. Else hide it.
function MessageWriter:write_message_chunk(chunk, starts_response, live)
    local text = chunk_text(chunk)
    if not text then
        return
    end
    self:flush_thought_run()

    -- A new run opens after the one blank row the block before it left, so
    -- blank lines leading the run would add to it.
    if not self._prose_run_start_line then
        text = text:gsub("^%s*\n", "")
    end

    -- Prose that resumes after a tool call must close its section so
    -- treesitter-context stops pinning the tool call's filename while the user
    -- reads the summary. Emit an empty `###` heading (no inline child, so
    -- context.scm never captures it) ahead of the prose, with a blank row
    -- after it; the run start below gives the blank above. Once per prose run
    -- — the flag resets after the first chunk.
    if self._pending_section_break then
        text = "###\n\n" .. text
        self._pending_section_break = false
    end

    self:_schedule_follow()

    -- Read before the write, which opens a run at its first chunk.
    local run_open = self._prose_run_start_line ~= nil

    self:_own_edit(function(bufnr)
        -- A new run starts on a row after one blank. Every writer leaves that
        -- blank; a run abandoned by a refresh does not.
        if not run_open and not BufHelpers.is_buffer_blank(bufnr) then
            BufHelpers.end_with_one_blank(bufnr)
            self:_append_lines({ "" })
        end

        local last_line = vim.api.nvim_buf_line_count(bufnr) - 1

        if starts_response and run_open then
            text = TextWrap.paragraph_break(
                text,
                -- The last row is the open line, so its count of blank rows
                -- is the count of newlines ending the buffer.
                BufHelpers.trailing_blank_rows(bufnr, 2)
            )
        end

        -- Record where streamed content starts (0-indexed)
        if not self._chunk_start_line then
            self._chunk_start_line = last_line
            self._prose_run_start_line = last_line
        end

        local current_line = vim.api.nvim_buf_get_lines(
            bufnr,
            last_line,
            last_line + 1,
            false
        )[1] or ""
        local start_col = #current_line

        local lines_to_write = vim.split(text, "\n", { plain = true })

        local success, err = pcall(
            vim.api.nvim_buf_set_text,
            bufnr,
            last_line,
            start_col,
            last_line,
            start_col,
            lines_to_write
        )

        if not success then
            Logger.notify(
                "Failed to write message chunk:\n" .. tostring(err),
                vim.log.levels.ERROR,
                { title = "Agentic buffer write error" }
            )
        end

        -- Pin the start of the current prose run to the top of the viewport
        -- once its first text lands. The scan stops a few lines in: the run's
        -- opening rows are the only ones that can still be blank, and a pin set
        -- far below the run start would jump the viewport past prose the reader
        -- has not seen. Skip while every window is in user control — pinning
        -- means scrolling the view, which the user opted out of.
        if self._prose_anchor_line == nil and self:any_following() then
            local total = vim.api.nvim_buf_line_count(bufnr)
            self._prose_anchor_line = first_prose_row(
                bufnr,
                self._chunk_start_line,
                math.min(self._chunk_start_line + 4, total - 1)
            )
        end

        -- Wrap the last line immediately if it overflows, so the user sees
        -- wrapping during streaming instead of after the line completes.
        -- Skip when wrap_width is 0 (the chat soft-wraps). The prose cursor
        -- takes a column after the text.
        local wrap_width = Config.windows.wrap_width
        local tail_width = live and wrap_width - 1 or wrap_width
        local end_line = vim.api.nvim_buf_line_count(bufnr) - 1
        local tail = vim.api.nvim_buf_get_lines(
            bufnr,
            end_line,
            end_line + 1,
            false
        )[1] or ""
        if wrap_width > 0 and #tail > tail_width then
            local code = buffer_code_rows(bufnr, end_line, end_line)
            local wrapped = (code and code[1]) and { tail }
                or TextWrap.wrap_single_line(tail, tail_width)
            if #wrapped > 1 then
                vim.api.nvim_buf_set_lines(
                    bufnr,
                    end_line,
                    end_line + 1,
                    false,
                    wrapped
                )
            end
        end

        -- Reflow complete paragraphs when a paragraph boundary was written
        if text:find("\n") then
            self:_reflow_chunks(bufnr)
        end

        -- Follow the rail down to the run's last drawn row, which any chunk can
        -- move: one carrying no newline still fills the blank row a paragraph
        -- break left behind, so a line-count check would miss it. A reflow that
        -- rewrote rows above has already rebuilt the region, leaving this a
        -- no-op.
        self:_extend_prose_region(bufnr)

        -- Placed again rather than moved: the wrap and the reflow replace
        -- the rows it was on.
        if live then
            local last_row = vim.api.nvim_buf_line_count(bufnr) - 1
            local last_text = vim.api.nvim_buf_get_lines(
                bufnr,
                last_row,
                last_row + 1,
                false
            )[1]
            self._prose_cursor_id = vim.api.nvim_buf_set_extmark(
                bufnr,
                NS_PROSE_CURSOR,
                last_row,
                #last_text,
                {
                    id = self._prose_cursor_id,
                    virt_text = {
                        { Glyphs.PROSE_CURSOR, Theme.HL_GROUPS.PROSE_CURSOR },
                    },
                    virt_text_pos = "inline",
                }
            )
        else
            self:hide_prose_cursor()
        end
    end)
end

--- Remove the prose cursor `write_message_chunk` shows. A no-op when none
--- shows.
function MessageWriter:hide_prose_cursor()
    local id = self._prose_cursor_id
    self._prose_cursor_id = nil
    if id then
        -- The mark may already be gone with its buffer or namespace.
        pcall(vim.api.nvim_buf_del_extmark, self.bufnr, NS_PROSE_CURSOR, id)
    end
end

--- Append `lines` at the end of the buffer, or replace its content when every
--- line is blank. Derive rows from the line count after the call, not before
--- it. Notifies on failure.
--- @param lines string[]
--- @return nil
function MessageWriter:_append_lines(lines)
    local start_line = BufHelpers.is_buffer_blank(self.bufnr) and 0 or -1

    local success, err = pcall(
        vim.api.nvim_buf_set_lines,
        self.bufnr,
        start_line,
        -1,
        false,
        lines
    )

    if not success then
        Logger.notify(
            "Failed to append lines to buffer:\n" .. tostring(err),
            vim.log.levels.ERROR,
            { title = "Agentic buffer write error" }
        )
    end
end

--- Move each of `winids` that shows the buffer to its follow target, as an
--- `_own_change`: the held tool call's block (`hold_tool_call`), else the
--- prose pin (with `follow.pause_on_prose`), else the bottom. Scrolls down
--- only, except to place the held block. Each window records whether the pin
--- held it (`_pin_held`). Scrolls windows in user control too. A no-op with
--- `follow.enabled` off.
---
--- A held block not yet written stays unplaced, and the window takes the pin
--- or bottom.
--- @param winids integer[]
function MessageWriter:_scroll(winids)
    if Config.follow and Config.follow.enabled == false then
        -- The pin holds no window it does not scroll.
        for _, winid in ipairs(winids) do
            self._pin_held[winid] = nil
        end
        return
    end
    local held = self._held_tool_call_id
        and self.tool_call_blocks[self._held_tool_call_id]
    local held_start, held_end
    if held then
        held_start, held_end = self:_block_rows(held)
    end
    -- topline is 1-indexed; _prose_anchor_line is 0-indexed.
    local pause = Config.follow and Config.follow.pause_on_prose ~= false
    local max_topline = (pause and self._prose_anchor_line)
            and (self._prose_anchor_line + 1)
        or nil
    local padding = (Config.follow and Config.follow.bottom_padding) or 0

    local placed = false
    self:_own_change(function()
        for _, winid in ipairs(winids) do
            if
                vim.api.nvim_win_is_valid(winid)
                and vim.api.nvim_win_get_buf(winid) == self.bufnr
            then
                if self._newly_shown[winid] then
                    self._newly_shown[winid] = nil
                    vim.api.nvim_win_call(winid, function()
                        vim.fn.winrestview({ topline = 1, lnum = 1, col = 0 })
                    end)
                end
                if not held_start then
                    self._pin_held[winid] = BufHelpers.scroll_down(
                        winid,
                        padding,
                        max_topline
                    ) or nil
                elseif self._hold_unplaced then
                    BufHelpers.show_rows(winid, padding, held_start, held_end)
                    placed = true
                    self._pin_held[winid] = nil
                else
                    BufHelpers.scroll_down(winid, padding, held_start + 1)
                    self._pin_held[winid] = nil
                end
            end
        end
    end)
    -- Left unplaced while no window took it, for the next one that follows,
    -- and while fold ops wait (insert mode): placed against folds still open,
    -- the block is placed again once they close.
    if placed and #self._pending_fold_ops == 0 then
        self._hold_unplaced = false
    end
end

--- If a write owes a scroll, scroll every window showing the buffer that is
--- not in user control.
function MessageWriter:_scroll_followers()
    if not self._scroll_owed then
        return
    end
    local winids = {}
    for _, winid in ipairs(vim.fn.win_findbuf(self.bufnr)) do
        if not self._user_controlled[winid] then
            table.insert(winids, winid)
        end
    end
    self:_scroll(winids)
end

--- `TextWrap.wrap_prose` at the chat's wrap width, with table cells measured
--- as this buffer shows them.
--- @param lines string[]
--- @param code table<integer, true>|nil See `TextWrap.wrap_prose`
--- @return string[] wrapped
--- @return integer[] table_row_ends
function MessageWriter:_wrap_prose(lines, code)
    return TextWrap.wrap_prose(
        lines,
        Config.windows.wrap_width,
        ChatBuffer.cell_measure(self.bufnr),
        code
    )
end

--- Owe a scroll for a write and schedule it after the current synchronous
--- write. It goes to the windows not in user control when it runs. Coalesces
--- the calls of one tick into one scroll.
---
--- When the write queued a fold op, the scroll is owned by
--- `flush_pending_fold_ops` instead: that runs strictly after treesitter's
--- fold-level recompute, so it measures the already-*closed* fold. Scrolling
--- here would race the recompute and park the viewport at the unfolded bottom
--- (the fold-vs-follow timing bug). The callback skips when fold ops are
--- pending, leaving the owed scroll for flush — except in insert mode, where
--- the callback scrolls and still leaves the scroll owed.
function MessageWriter:_schedule_follow()
    self._scroll_owed = true

    if self._scroll_callback_queued then
        return
    end
    self._scroll_callback_queued = true

    vim.schedule(function()
        self._scroll_callback_queued = false

        -- Fold-close owns the scroll on this tick — leave it owed.
        -- Except in insert mode: the ops wait as long as the user keeps
        -- typing, and deferring to a flush that will not run until then
        -- freezes the viewport for every write in between.
        if #self._pending_fold_ops > 0 and not BufHelpers.in_insert_mode() then
            return
        end

        if vim.api.nvim_buf_is_valid(self.bufnr) then
            self:_scroll_followers()
        end

        -- Ops held for insert mode leave it owed, so the flush after the
        -- rebuild scrolls again against the closed folds.
        if #self._pending_fold_ops == 0 then
            self._scroll_owed = false
        end
    end)
end

--- Queue an open/close of the fold that starts at `anchor_row`.
--- `anchor_row` is the first body line of a foldable fence, the first row of
--- its fold at any depth (the fold starts at `code_fence_content`, so the
--- concealed opening fence lies outside it). Only that fold changes, and
--- the folds that nest it or nest in it keep their states. Anchoring on a body line (not the delimiter) also keeps a
--- closed fold's first screen row visible, so the `··· N lines ···`
--- foldtext shows.
---
--- An anchor extmark tracks the row across later edits, and the op is deferred
--- so it can wait for a chat window: with none visible the anchor stays pending
--- until BufWinEnter.
--- @param anchor_row integer 0-indexed buffer row of the block's first body line
--- @param open boolean Desired state — true opens the fold, false closes it
function MessageWriter:_queue_fold(anchor_row, open)
    self:_queue_fold_op(self:_place_fold_anchor(anchor_row), open)
end

--- Place a fold anchor: an extmark in NS_FOLD_ANCHORS that tracks `row`
--- across later edits.
--- @param row integer 0-indexed buffer row
--- @return integer id Extmark id
function MessageWriter:_place_fold_anchor(row)
    return vim.api.nvim_buf_set_extmark(self.bufnr, NS_FOLD_ANCHORS, row, 0, {})
end

--- Queue an open or close of the fold at an anchor extmark, and schedule a
--- flush of the queue.
--- @param id integer Anchor extmark id in NS_FOLD_ANCHORS
--- @param open boolean True opens the fold, false closes it
function MessageWriter:_queue_fold_op(id, open)
    table.insert(self._pending_fold_ops, { id = id, open = open })
    vim.schedule(function()
        self:flush_pending_fold_ops()
    end)
end

--- Forget a tool call block's folds: delete their anchor extmarks and the
--- fold states recorded for them, and clear the block's fold list.
--- @param block agentic.ui.MessageWriter.ToolCallBlock
function MessageWriter:_drop_block_folds(block)
    for _, fold in ipairs(block.folds or {}) do
        vim.api.nvim_buf_del_extmark(
            self.bufnr,
            NS_FOLD_ANCHORS,
            fold.anchor_id
        )
        self._fold_states[fold.anchor_id] = nil
    end
    block.folds = nil
end

--- Queue the fold states a tool call block should have: each fold open when
--- its layout wants it open, the outer fold also when a hold reveals the
--- block (`hold_tool_call`), else closed. Skips a fold whose state is the
--- one last queued, so a repeated call does not undo a fold the user changed
--- by hand.
--- @param block agentic.ui.MessageWriter.ToolCallBlock
function MessageWriter:_sync_block_folds(block)
    local revealed = self._hold_reveals
        and self._held_tool_call_id == block.tool_call_id
    for i, fold in ipairs(block.folds or {}) do
        local open = fold.open or i == 1 and revealed
        if open ~= fold.sent then
            self:_queue_fold_op(fold.anchor_id, open)
            fold.sent = open
        end
    end
end

--- Place a rendered tool call block's fold anchors and queue their fold
--- states. The anchors are new, so each state is always queued: a fold whose
--- lines a re-render replaced keeps its old flag, and a new one copies the
--- flag of the fold before it.
--- @param block agentic.ui.MessageWriter.ToolCallBlock
--- @param start_row integer 0-indexed first row of the block
--- @param folds agentic.ui.ToolCallLayout.Fold[] Outermost first
function MessageWriter:_render_block_folds(block, start_row, folds)
    block.folds = vim.tbl_map(function(fold)
        --- @type agentic.ui.MessageWriter.BlockFold
        local block_fold = {
            anchor_id = self:_place_fold_anchor(start_row + fold.anchor),
            open = fold.state == "open",
        }
        return block_fold
    end, folds)
    self:_sync_block_folds(block)
end

--- Set the fold states a tool call block's layout wants, by index, and sync
--- them (`_sync_block_folds`).
--- @param block agentic.ui.MessageWriter.ToolCallBlock
--- @param folds agentic.ui.ToolCallLayout.Fold[] The layout's folds for the block's current lines, one per fold of `block`
function MessageWriter:_settle_block_folds(block, folds)
    for i, fold in ipairs(block.folds or {}) do
        fold.open = folds[i].state == "open"
    end
    self:_sync_block_folds(block)
end

--- Rewrite a block's status footer and, once the status is final, settle
--- its folds to `folds`.
--- @param block agentic.ui.MessageWriter.ToolCallBlock
--- @param footer_row integer 0-indexed footer row
--- @param folds agentic.ui.ToolCallLayout.Fold[] fold states for a final status
function MessageWriter:_write_status_and_settle_folds(block, footer_row, folds)
    self:_write_footer(block, footer_row)
    if is_final_status(block.status) then
        self:_settle_block_folds(block, folds)
    end
end

--- Once the user leaves insert mode, rebuild the folds of every window showing
--- the buffer, then replay the held windows' fold states and apply the
--- pending fold ops. No-op while a rebuild is already waiting.
---
--- In insert or replace mode, in any buffer, neovim drops the fold updates of
--- a text change, and leaving it does not recompute expression folds, so rows
--- written meanwhile have no fold until a rebuild.
--- @private
function MessageWriter:_rebuild_folds_after_insert()
    if self._rebuild_armed then
        return
    end
    self._rebuild_armed = true
    -- ModeChanged, unlike InsertLeave, also fires on a `<C-c>` exit. Not
    -- buffer-scoped: the insert session it waits on is in another buffer.
    vim.api.nvim_create_autocmd("ModeChanged", {
        group = self._augroup,
        callback = function()
            if BufHelpers.in_insert_mode() then
                return
            end
            -- Rebuild here rather than scheduled, so no flush or replay
            -- scheduled during insert runs against the stale folds first.
            for _, winid in ipairs(vim.fn.win_findbuf(self.bufnr)) do
                BufHelpers.recompute_folds(winid)
                if self._replay_held[winid] then
                    self:replay_folds(winid)
                end
            end
            self._replay_held = {}
            self:flush_pending_fold_ops()
            -- Cleared with the autocmd's deletion, after the work: an error
            -- above keeps both, and the next mode change retries.
            self._rebuild_armed = false
            return true
        end,
    })
end

--- Give every applied fold its recorded state in `winid`. Fold state is
--- window-local, so a window opened later would otherwise show every block
--- open. Forgets the states whose anchor extmark is gone. In insert mode,
--- waits for the rebuild after it. Reports the first fold that could not be
--- changed.
--- @param winid integer
function MessageWriter:replay_folds(winid)
    if BufHelpers.in_insert_mode() then
        self._replay_held[winid] = true
        self:_rebuild_folds_after_insert()
        return
    end
    local err
    self:_own_change(function()
        for id, open in pairs(self._fold_states) do
            local pos = vim.api.nvim_buf_get_extmark_by_id(
                self.bufnr,
                NS_FOLD_ANCHORS,
                id,
                {}
            )
            if pos[1] then
                local fold_err = BufHelpers.set_fold(winid, pos[1] + 1, open)
                err = err or fold_err
            else
                self._fold_states[id] = nil
            end
        end
    end)
    if err then
        Logger.notify("Failed to open or close a chat fold:\n" .. err)
    end
end

--- Apply every pending fold op (see _queue_fold). Resolves each anchor
--- extmark's current row so edits since the render are accounted for. No-op
--- when nothing is pending. When no chat window exists yet, or the user is in
--- insert mode, the anchors stay pending until a chat window opens or insert
--- mode ends, respectively.
--- Reports the first fold that could not be changed.
--- Then scrolls the windows that follow, if a write owes a scroll.
--- Public so the BufWinEnter autocmd closure can reach it without tripping
--- LuaLS's invisible-field check.
function MessageWriter:flush_pending_fold_ops()
    if #self._pending_fold_ops == 0 then
        return
    end
    if not vim.api.nvim_buf_is_valid(self.bufnr) then
        self._pending_fold_ops = {}
        return
    end
    local winids = vim.fn.win_findbuf(self.bufnr)
    if #winids == 0 then
        return
    end
    if BufHelpers.in_insert_mode() then
        self:_rebuild_folds_after_insert()
        -- For a write whose `_schedule_follow` callback ran before insert
        -- mode began and so left its scroll to this flush; the scroll stays
        -- owed, as in that callback's insert-mode branch.
        self:_scroll_followers()
        return
    end

    local err
    -- An own change: collapsing or expanding a fold shifts the view.
    self:_own_change(function()
        for _, op in ipairs(self._pending_fold_ops) do
            local pos = vim.api.nvim_buf_get_extmark_by_id(
                self.bufnr,
                NS_FOLD_ANCHORS,
                op.id,
                {}
            )
            if pos[1] then
                for _, winid in ipairs(winids) do
                    local fold_err =
                        BufHelpers.set_fold(winid, pos[1] + 1, op.open)
                    err = err or fold_err
                end
                self._fold_states[op.id] = op.open
            end
        end
    end)
    self._pending_fold_ops = {}
    if err then
        Logger.notify("Failed to open or close a chat fold:\n" .. err)
    end

    -- The fold path's single scroll. The folds are now closed, so the
    -- fold-aware scroll_down measures the collapsed height — `_schedule_follow`'s
    -- callback skipped while these ops were pending and deferred to here.
    self:_scroll_followers()
    self._scroll_owed = false
end

--- Paint a laid-out block whose rows are in the buffer from `start_row`:
--- the range extmark, highlights, region signs, fold, dim, status footer
--- and injections. Records the extmark ids on `block`.
--- @param block agentic.ui.MessageWriter.ToolCallBlock
--- @param start_row integer 0-indexed header row
--- @param layout agentic.ui.ToolCallLayout.Layout
function MessageWriter:_paint_tool_call_block(block, start_row, layout)
    local bufnr = self.bufnr
    local end_row = start_row + #layout.lines - 1

    -- right_gravity=true so the start moves past content inserted at the
    -- boundary by a preceding block's update_tool_call_block.
    -- set_lines(buf, prev_start, prev_end+1) has its exclusive end at this
    -- block's start row — right_gravity=false would pull the start into the
    -- replacement range, corrupting this extmark.
    block.extmark_id = vim.api.nvim_buf_set_extmark(
        bufnr,
        Renderer.NS_TOOL_BLOCKS,
        start_row,
        0,
        {
            id = block.extmark_id,
            end_row = end_row,
            right_gravity = true,
            end_right_gravity = false,
        }
    )

    Renderer.apply_block_highlights(bufnr, start_row, layout)

    block.decoration_extmark_ids =
        Renderer.render_decorations(bufnr, start_row, end_row, block.kind)

    self:_render_block_folds(block, start_row, layout.folds)
    for _, row in ipairs(layout.titled) do
        vim.api.nvim_buf_set_extmark(
            bufnr,
            Folds.NS_TITLED,
            start_row + row,
            0,
            {}
        )
    end
    if layout.dim then
        local dim_id = Renderer.set_dim_range(
            bufnr,
            start_row + layout.dim[1],
            start_row + layout.dim[2]
        )
        table.insert(block.decoration_extmark_ids, dim_id)
    end

    self:_write_footer(block, end_row)

    materialize_injections(bufnr, start_row, end_row)
end

--- Write a block's status footer: its status word and footer note.
--- @param block agentic.ui.MessageWriter.ToolCallBlock
--- @param footer_row integer 0-indexed footer row
function MessageWriter:_write_footer(block, footer_row)
    Renderer.apply_status_footer(
        self.bufnr,
        footer_row,
        footer_status(block),
        footer_note(block, self.run_clocks)
    )
end

--- Rewrite a tracked block's status footer, so its running time shows the
--- clock's current value. No-op for an untracked block or one whose rows
--- are gone.
--- @param tool_call_id string
function MessageWriter:refresh_status(tool_call_id)
    local block = self.tool_call_blocks[tool_call_id]
    if not block then
        return
    end
    local _, footer_row = self:_block_rows(block)
    if not footer_row then
        return
    end
    self:_schedule_follow()
    self:_own_edit(function()
        self:_write_footer(block, footer_row)
    end)
end

--- @param tool_call_block agentic.ui.MessageWriter.ToolCallBlock
function MessageWriter:write_tool_call_block(tool_call_block)
    -- Thinking interrupted by a tool call belongs above it.
    self:flush_thought_run()

    -- A tool call ends the current prose run, and with it the prose pin.
    self:_release_prose_pin()

    self:_schedule_follow()

    self:_own_edit(function(bufnr)
        -- End the prose run before writing the tool call block. Without this,
        -- finalize_turn's reflow would later process a range that includes these
        -- tool call lines, destroying extmarks (decorations, status, range
        -- tracking) via nvim_buf_set_lines.
        self:_end_prose_run(bufnr)

        local layout = ToolCallLayout.build(
            tool_call_block,
            Config.windows.wrap_width,
            ChatBuffer.cell_measure(self.bufnr)
        )
        if layout.diff_blocks then
            tool_call_block.cached_diff_blocks = layout.diff_blocks
        end

        self:_append_lines(layout.lines)
        local start_row = vim.api.nvim_buf_line_count(bufnr) - #layout.lines

        self.tool_call_blocks[tool_call_block.tool_call_id] = tool_call_block
        if tool_call_block.is_compaction then
            self._last_compaction_id = tool_call_block.tool_call_id
        end
        self:_paint_tool_call_block(tool_call_block, start_row, layout)

        self:_append_lines({ "" })
        self:_mark_section_break()
    end)
end

--- Ids of the tracked tool call blocks whose status can still change.
---
--- A collected list, not a live iterator: a caller stamping each id resizes the
--- buffer, and `update_tool_call_block` drops a tracker outright when its range
--- extmark has collapsed — both mutate `tool_call_blocks` mid-walk.
--- @return string[] tool_call_ids
function MessageWriter:nonfinal_tool_call_ids()
    local ids = {}
    for id, block in pairs(self.tool_call_blocks) do
        if not is_final_status(block.status) then
            table.insert(ids, id)
        end
    end
    return ids
end

--- Give this writer's tool call blocks that have no final status yet an
--- `ended_as`, and `status` when given. A block keeps the `ended_as` it has:
--- the first end of its run is the one that closed it. A subagent's launch
--- block is left alone: its status reports the launch, not the run.
--- @param ended_as string
--- @param status? agentic.ui.ToolCallStatus nil keeps each block's own
--- @return agentic.ui.MessageWriter.ToolCallBase[] updates The updates applied
function MessageWriter:stamp_open_calls(ended_as, status)
    local updates = {}
    for _, id in ipairs(self:nonfinal_tool_call_ids()) do
        local block = self.tool_call_blocks[id]
        if not block.subagent then
            --- @type agentic.ui.MessageWriter.ToolCallBase
            local update = {
                tool_call_id = id,
                status = status or block.status,
                ended_as = block.ended_as or ended_as,
            }
            self:update_tool_call_block(update)
            table.insert(updates, update)
        end
    end
    return updates
end

--- Follow a prose row across a tool call block's resize, so a row recorded
--- before the edit still points at the content it was recorded for. A row that
--- fell inside the old block range comes back just past the new one: nothing
--- tracking prose may point into block lines, where a reflow's `set_lines` would
--- destroy the block's extmarks.
--- @param row integer|nil
--- @param start_row integer 0-indexed first row of the block
--- @param old_end_row integer 0-indexed last row of the block before the edit
--- @param new_end_row integer 0-indexed last row of the block after the edit
--- @return integer|nil
local function shift_across_block(row, start_row, old_end_row, new_end_row)
    if not row or row <= start_row then
        return row
    end
    if row > old_end_row then
        return row + (new_end_row - old_end_row)
    end
    return new_end_row + 1
end

--- Apply an update to its tracked block, and stamp `duration_ms` on the
--- given update when it ends the call: the time its run clock measured.
--- @param tool_call_block agentic.ui.MessageWriter.ToolCallBase
function MessageWriter:update_tool_call_block(tool_call_block)
    local tracker = self.tool_call_blocks[tool_call_block.tool_call_id]

    if not tracker then
        Logger.notify(
            "Tool call update for unknown block: "
                .. tostring(tool_call_block.tool_call_id),
            vim.log.levels.WARN,
            {
                title = "Agentic sync: missing tracker",
                key = "tool-call-update-unknown-block",
            }
        )
        return
    end

    if
        self.run_clocks
        and is_final_status(tool_call_block.status)
        and not is_final_status(tracker.status)
    then
        tool_call_block.duration_ms =
            self.run_clocks:finish(tool_call_block.tool_call_id)
    end

    -- Some ACP providers don't send the diff on the first tool_call
    local already_has_diff = tracker.diff ~= nil
    local previous_body = tracker.body

    tracker = vim.tbl_deep_extend("force", tracker, tool_call_block)

    -- Merge body: append new to previous with divider if both exist and are different
    if
        previous_body
        and tool_call_block.body
        and not vim.deep_equal(previous_body, tool_call_block.body)
    then
        local merged = vim.list_extend({}, previous_body)
        vim.list_extend(merged, { "", "---", "" })
        vim.list_extend(merged, tool_call_block.body)
        tracker.body = merged
    end

    self.tool_call_blocks[tool_call_block.tool_call_id] = tracker
    self:_rerender_tool_call_block(tracker, already_has_diff)
end

--- Show a tool call's output tail: replace the rows, so a shorter tail leaves
--- none of the old ones, and re-render the block. Does nothing for an
--- untracked call.
--- @param tool_call_id string
--- @param rows string[]
--- @param live boolean The tail is still followed
function MessageWriter:set_output_tail(tool_call_id, rows, live)
    local tracker = self.tool_call_blocks[tool_call_id]
    if not tracker then
        return
    end
    -- Assigned, not merged: `tbl_deep_extend` merges lists by index.
    tracker.output_tail = rows
    tracker.output_live = live
    self:_rerender_tool_call_block(tracker, tracker.diff ~= nil)
end

--- Write a tracked block's current layout over its rows, or only its status
--- footer when the content is unchanged or its diff is frozen. Drops the
--- tracker when its range extmark has collapsed.
--- @param tracker agentic.ui.MessageWriter.ToolCallBlock
--- @param diff_frozen boolean The block's diff was rendered before
function MessageWriter:_rerender_tool_call_block(tracker, diff_frozen)
    local pos = vim.api.nvim_buf_get_extmark_by_id(
        self.bufnr,
        Renderer.NS_TOOL_BLOCKS,
        tracker.extmark_id,
        { details = true }
    )

    if not pos or not pos[1] then
        Logger.notify(
            "Tool call extmark lost: " .. tostring(tracker.tool_call_id),
            vim.log.levels.WARN,
            { title = "Agentic sync: extmark lost" }
        )
        return
    end

    local start_row = pos[1]
    local details = pos[3]
    local old_end_row = details and details.end_row

    if not old_end_row then
        Logger.notify(
            "Tool call extmark has no end_row: "
                .. tostring(tracker.tool_call_id),
            vim.log.levels.WARN,
            { title = "Agentic sync: extmark corrupt" }
        )
        return
    end

    if start_row >= old_end_row then
        Logger.debug_to_file(
            "COLLAPSED EXTMARK — tool call block range is degenerate, bailing out",
            {
                tool_call_id = tracker.tool_call_id,
                kind = tracker.kind,
                argument = tracker.argument,
                start_row = start_row,
                old_end_row = old_end_row,
                status = tracker.status,
                diff_frozen = diff_frozen,
                line_count = vim.api.nvim_buf_line_count(self.bufnr),
            }
        )
        -- Remove from tracking — the block is corrupt and cannot be updated
        if tracker.placed and tracker.placed.mark_id then
            vim.api.nvim_buf_del_extmark(
                self.bufnr,
                NS_ANCHORS,
                tracker.placed.mark_id
            )
        end
        self.tool_call_blocks[tracker.tool_call_id] = nil
        if self.run_clocks then
            self.run_clocks:drop(tracker.tool_call_id)
        end
        return
    end

    self:_schedule_follow()

    self:_own_edit(function(bufnr)
        -- Diff blocks don't change after the initial render
        -- only update status highlights - don't replace content.
        -- Exceptions: the transition to `failed`, so the failure reason
        -- renders below the diff and the diff folds closed (`diff_body` in
        -- tool_call_layout), and a rejected call, laid out anew on every
        -- update so the reason section renders below the closed diff.
        -- Re-extraction is safe — a failed or rejected file-mutating tool
        -- never applied its change, so the file is unchanged and reproduces
        -- the same diff. A call its run's end closed (`ended_as`) may have
        -- applied it, so it keeps its frozen diff.
        if
            diff_frozen
            and (tracker.status ~= "failed" or tracker.ended_as)
            and not CanonicalToolCall.rejection_line(tracker)
        then
            if old_end_row > vim.api.nvim_buf_line_count(bufnr) then
                Logger.notify(
                    string.format(
                        "Tool call footer out of bounds: row %d, buf has %d lines",
                        old_end_row,
                        vim.api.nvim_buf_line_count(bufnr)
                    ),
                    vim.log.levels.WARN,
                    { title = "Agentic sync: footer OOB" }
                )
                return false
            end

            -- Decorations (kind glyph, │, ╰─) are stable — leave them in place.
            -- A non-failed diff's fold state does not depend on the status,
            -- so the state stored at render still holds.
            self:_write_footer(tracker, old_end_row)
            return false
        end

        local layout = ToolCallLayout.build(
            tracker,
            Config.windows.wrap_width,
            ChatBuffer.cell_measure(self.bufnr)
        )
        if layout.diff_blocks then
            tracker.cached_diff_blocks = layout.diff_blocks
        end
        local new_lines = layout.lines

        -- Compare content lines excluding the footer — the buffer's footer
        -- has status text while the layout holds "" for it.
        local current_lines =
            vim.api.nvim_buf_get_lines(bufnr, start_row, old_end_row + 1, false)
        local content_unchanged = #new_lines == #current_lines
        if content_unchanged then
            for i = 1, #new_lines - 1 do
                if new_lines[i] ~= current_lines[i] then
                    content_unchanged = false
                    break
                end
            end
        end

        if content_unchanged then
            self:_write_status_and_settle_folds(
                tracker,
                old_end_row,
                layout.folds
            )
            return false
        end

        Renderer.clear_decoration_extmarks(
            bufnr,
            tracker.decoration_extmark_ids
        )
        Renderer.clear_status_namespace(bufnr, start_row, old_end_row)
        -- A mark in replaced rows survives `set_lines` at the range's edge.
        vim.api.nvim_buf_clear_namespace(
            bufnr,
            Folds.NS_TITLED,
            start_row,
            old_end_row + 1
        )

        -- Clear diff highlights BEFORE set_lines. `line_hl_group` (DIFF_ADD/
        -- DIFF_DELETE) extmarks migrate to the edge of the replaced range when
        -- set_lines runs — to EOF when the block is the last thing in the
        -- buffer. A clear afterwards using the pre-edit range then misses the
        -- migrated marks, leaving an orphaned diff-bg highlight on a line
        -- outside the block. The re-render only runs for diffs on the failed
        -- transition, which is why this only bit failed edits.
        pcall(
            vim.api.nvim_buf_clear_namespace,
            bufnr,
            Renderer.NS_DIFF_HIGHLIGHTS,
            start_row,
            old_end_row + 1
        )

        self:_drop_block_folds(tracker)

        vim.api.nvim_buf_set_lines(
            bufnr,
            start_row,
            old_end_row + 1,
            false,
            new_lines
        )

        local new_end_row = start_row + #new_lines - 1

        -- Follow the rows that track the live prose run across the line count
        -- change (e.g. diff data arriving late), so that _reflow_chunks does not
        -- process tool call block lines and the run is still bracketed from its
        -- own first row. The region's own signs need no help: extmarks move with
        -- the lines below a replacement.
        local line_delta = new_end_row - old_end_row
        if line_delta ~= 0 then
            self._chunk_start_line = shift_across_block(
                self._chunk_start_line,
                start_row,
                old_end_row,
                new_end_row
            )
            self._prose_run_start_line = shift_across_block(
                self._prose_run_start_line,
                start_row,
                old_end_row,
                new_end_row
            )
        end

        -- Same shift for the prose run anchor: prose is written after the
        -- most recent tool call, but updates can resize *older* blocks above
        -- it. The anchor must move with the lines it points to so the pin
        -- stays on the same content. Not `shift_across_block`: a row swallowed
        -- by the block releases the pin rather than relocating, since a pin is
        -- a viewport promise about specific content and there is no equivalent
        -- of "just past the block" that keeps it.
        if line_delta ~= 0 and self._prose_anchor_line then
            if self._prose_anchor_line > old_end_row then
                self._prose_anchor_line = self._prose_anchor_line + line_delta
            elseif self._prose_anchor_line >= start_row then
                -- Block ate the anchor line (shouldn't happen for prose
                -- written after this block, but bail out safely).
                self:_clear_prose_pin()
            end
        end

        self:_paint_tool_call_block(tracker, start_row, layout)
    end)
end

return MessageWriter
