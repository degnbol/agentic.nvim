local Renderer = require("agentic.ui.tool_call_renderer")
local TextAlign = require("agentic.utils.text_align")
local Theme = require("agentic.theme")
local ToolCallLayout = require("agentic.ui.tool_call_layout")

--- Transient highlighting of a tool call block while its permission prompt
--- shows: the block's footer, and the parts of its shell command that no
--- rule approves. Pure UI: worst case it highlights nothing while the prompt
--- still shows.
--- @class agentic.ui.PermissionHighlight
local M = {}

--- Extmark priority of a command part — above injected bash syntax
--- (priority 100) so the highlight wins, consistent with other chat extmarks.
local COMMAND_PRIORITY = 200

--- Extmark priority of the footer — above the status word's mark, which has
--- the default priority (4096).
local FOOTER_PRIORITY = 4097

--- Resolve a tool-call block's current row span from its NS_TOOL_BLOCKS extmark.
--- @param bufnr integer
--- @param block agentic.ui.MessageWriter.ToolCallBlock
--- @return integer|nil start_row 0-indexed
--- @return integer|nil end_row 0-indexed
local function block_span(bufnr, block)
    if not block.extmark_id then
        return nil, nil
    end
    local pos = vim.api.nvim_buf_get_extmark_by_id(
        bufnr,
        Renderer.NS_TOOL_BLOCKS,
        block.extmark_id,
        { details = true }
    )
    local start_row = pos[1]
    local details = pos[3]
    if start_row and details and details.end_row then
        return start_row, details.end_row
    end
    return nil, nil
end

--- Place one unapproved-highlight extmark over a 0-indexed buffer range.
--- @param bufnr integer
--- @param ns integer
--- @param srow integer
--- @param scol integer
--- @param erow integer
--- @param ecol integer
local function highlight(bufnr, ns, srow, scol, erow, ecol)
    vim.api.nvim_buf_set_extmark(bufnr, ns, srow, scol, {
        end_row = erow,
        end_col = ecol,
        hl_group = Theme.HL_GROUPS.UNAPPROVED_COMMAND,
        priority = COMMAND_PRIORITY,
    })
end

--- Highlight a block's footer row. The mark grows with text inserted at its
--- edges, so it covers the footer after the status is written or rewritten
--- whole.
--- @param bufnr integer
--- @param ns integer
--- @param row integer 0-indexed footer row
local function highlight_footer(bufnr, ns, row)
    local footer = vim.api.nvim_buf_get_lines(bufnr, row, row + 1, false)[1]
    vim.api.nvim_buf_set_extmark(bufnr, ns, row, 0, {
        end_row = row,
        end_col = #footer,
        hl_group = Theme.HL_GROUPS.UNAPPROVED_COMMAND,
        priority = FOOTER_PRIORITY,
        right_gravity = false,
        end_right_gravity = true,
    })
end

--- The 0-indexed `{ srow, scol, erow, ecol }` of a byte range of `text`,
--- whose lines start at buffer row `first`.
--- @param text string
--- @param first integer
--- @param range integer[] `{ start, end }` 0-indexed UTF-8 bytes, end exclusive
--- @return integer[] position
local function position(text, first, range)
    local function at(offset)
        local before = text:sub(1, offset)
        local _, newlines = before:gsub("\n", "")
        local line_start = before:match(".*\n()") or 1
        return first + newlines, offset - line_start + 1
    end
    local srow, scol = at(range[1])
    local erow, ecol = at(range[2])
    return { srow, scol, erow, ecol }
end

--- Highlight the footer of `block` and, with `command`, the parts of the
--- shell command it shows that `ranges` give. The ranges are mapped onto the
--- displayed command (`ToolCallLayout.command_text`) with
--- `TextAlign.map_ranges`. No command part is highlighted when the rows at
--- the block's `command_offset` do not show `command`. No-op if the buffer
--- or the block's extmark cannot be resolved.
--- @param bufnr integer chat buffer
--- @param ns integer highlight namespace
--- @param block agentic.ui.MessageWriter.ToolCallBlock
--- @param command string|nil The shell command the ranges are in; nil for a call that runs none
--- @param ranges integer[][] Per unapproved part, its `{ start, end }` in UTF-8 bytes of `command`, end exclusive
function M.apply(bufnr, ns, block, command, ranges)
    if not vim.api.nvim_buf_is_valid(bufnr) then
        return
    end
    local start_row, end_row = block_span(bufnr, block)
    if not start_row or not end_row then
        return
    end
    highlight_footer(bufnr, ns, end_row)

    if not command or not block.command_offset then
        return
    end
    local text = ToolCallLayout.command_text(command)
    local first = start_row + block.command_offset
    local _, breaks = text:gsub("\n", "")
    local rows =
        vim.api.nvim_buf_get_lines(bufnr, first, first + breaks + 1, false)
    if table.concat(rows, "\n") ~= text then
        return
    end
    for _, range in ipairs(TextAlign.map_ranges(command, text, ranges)) do
        highlight(bufnr, ns, unpack(position(text, first, range)))
    end
end

--- Clear all permission highlights in the buffer.
--- @param bufnr integer
--- @param ns integer
function M.clear(bufnr, ns)
    if vim.api.nvim_buf_is_valid(bufnr) then
        vim.api.nvim_buf_clear_namespace(bufnr, ns, 0, -1)
    end
end

return M
