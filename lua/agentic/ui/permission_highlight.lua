local Renderer = require("agentic.ui.tool_call_renderer")
local TextWrap = require("agentic.utils.text_wrap")
local Theme = require("agentic.theme")

--- Transient highlighting of the parts of an execute permission prompt that
--- no rule approves. Reads the command lines verbatim from inside the block's
--- code fence (the displayed text) and washes the ranges the permission
--- decision gives while the prompt is shown. Pure UI: worst case it
--- highlights nothing while the prompt still fires.
---
--- The command body is the lines between a `^`+lang` opener and the first row
--- that closes it by the markdown closer rule (`TextWrap.closes_fence`).
--- @class agentic.ui.PermissionHighlight
local M = {}

--- Captures the opener's backtick run.
local OPEN_FENCE = "^(`+)%a*$"

--- Extmark priority — above injected bash syntax (priority 100) so the warning
--- wash wins, consistent with other chat extmarks.
local HL_PRIORITY = 200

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

--- Find the first code-fence pair inside a row span: the first row that
--- opens a backtick fence, and the first later row that closes it.
--- @param bufnr integer
--- @param start_row integer 0-indexed
--- @param end_row integer 0-indexed
--- @return integer|nil open_row 0-indexed
--- @return integer|nil close_row 0-indexed
local function find_fences(bufnr, start_row, end_row)
    local lines =
        vim.api.nvim_buf_get_lines(bufnr, start_row, end_row + 1, false)
    local opener, open_idx
    for i, line in ipairs(lines) do
        if not opener then
            opener = line:match(OPEN_FENCE)
            open_idx = opener and i
        elseif TextWrap.closes_fence(opener, line) then
            return start_row + open_idx - 1, start_row + i - 1
        end
    end
    return nil, nil
end

--- Place one warning extmark over a 0-indexed buffer range.
--- @param bufnr integer
--- @param ns integer
--- @param srow integer
--- @param scol integer
--- @param erow integer
--- @param ecol integer
local function wash(bufnr, ns, srow, scol, erow, ecol)
    vim.api.nvim_buf_set_extmark(bufnr, ns, srow, scol, {
        end_row = erow,
        end_col = ecol,
        hl_group = Theme.HL_GROUPS.UNAPPROVED_COMMAND,
        priority = HL_PRIORITY,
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

--- Highlight the unapproved parts of the execute command rendered in
--- `block`. No-op if the buffer, the block's extmark, or its code fence cannot
--- be resolved. The whole command is washed when a range is false, or when the
--- fence's text is not `command`, so the ranges would not line up.
--- @param bufnr integer chat buffer
--- @param ns integer highlight namespace
--- @param block agentic.ui.MessageWriter.ToolCallBlock
--- @param command string The command the ranges are in
--- @param ranges (integer[]|false)[] Per unapproved part, its `{ start, end }` in UTF-8 bytes of `command`, end exclusive; false for a part with no range
function M.apply(bufnr, ns, block, command, ranges)
    if not vim.api.nvim_buf_is_valid(bufnr) or #ranges == 0 then
        return
    end
    local start_row, end_row = block_span(bufnr, block)
    if not start_row or not end_row then
        return
    end
    local open_row, close_row = find_fences(bufnr, start_row, end_row)
    if not open_row or not close_row then
        return
    end

    local first = open_row + 1
    local body = vim.api.nvim_buf_get_lines(bufnr, first, close_row, false)
    if #body == 0 then
        return
    end

    local text = table.concat(body, "\n")
    if text ~= command or vim.list_contains(ranges, false) then
        for i, line in ipairs(body) do
            wash(bufnr, ns, first + i - 1, 0, first + i - 1, #line)
        end
        return
    end

    for _, range in ipairs(ranges) do
        wash(
            bufnr,
            ns,
            unpack(position(text, first, range --[[@as integer[] ]]))
        )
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
