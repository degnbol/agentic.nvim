local BufHelpers = require("agentic.utils.buf_helpers")
local ChatBuffer = require("agentic.ui.chat_buffer")
local Config = require("agentic.config")
local Renderer = require("agentic.ui.tool_call_renderer")
local SessionRegistry = require("agentic.session_registry")
local ToolCallLayout = require("agentic.ui.tool_call_layout")

local BLOCK_NAMESPACES = Renderer.BLOCK_NAMESPACES

--- The index of `value` in `list`.
--- @param list any[]
--- @param value any
--- @return integer|nil index Nil when `list` does not hold `value`
local function index_of(list, value)
    for i, item in ipairs(list) do
        if item == value then
            return i
        end
    end
    return nil
end

--- A read-only buffer of the tool call blocks of a view's members, in add
--- order. A member shows once `block_of` returns its block. A blank row
--- follows each block. The buffer does not change the blocks.
--- @class agentic.ui.ViewBuffer
--- @field bufnr integer
--- @field _block_of fun(tool_call_id: string): agentic.ui.MessageWriter.ToolCallBlock|nil
--- @field _members string[] Tool call ids, in add order
--- @field _heights table<string, integer> By tool call id, the rows of each shown member, its blank row included
local ViewBuffer = {}
ViewBuffer.__index = ViewBuffer

--- Create a listed, read-only scratch buffer named `name`.
--- @param name string The buffer name
--- @param block_of fun(tool_call_id: string): agentic.ui.MessageWriter.ToolCallBlock|nil The current block of a tool call, nil while it has none
--- @return agentic.ui.ViewBuffer
function ViewBuffer:new(name, block_of)
    local bufnr = vim.api.nvim_create_buf(true, true)
    for option, value in pairs({
        swapfile = false,
        buftype = "nofile",
        bufhidden = "hide",
        modifiable = false,
        filetype = "AgenticChat",
    }) do
        vim.bo[bufnr][option] = value
    end
    ChatBuffer.setup(bufnr)
    BufHelpers.claim_name(bufnr, name)

    return setmetatable({
        bufnr = bufnr,
        _block_of = block_of,
        _members = {},
        _heights = {},
    }, self)
end

--- Apply a view's deltas in order. Ignores `row` deltas.
--- @param deltas agentic.pi.PiViews.Delta[]
function ViewBuffer:apply(deltas)
    for _, delta in ipairs(deltas) do
        if delta.type == "reset" then
            BufHelpers.with_modifiable(self.bufnr, function(bufnr)
                for _, ns in ipairs(BLOCK_NAMESPACES) do
                    vim.api.nvim_buf_clear_namespace(bufnr, ns, 0, -1)
                end
                vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, {})
            end)
            self._members = {}
            self._heights = {}
        elseif delta.type == "add" or delta.type == "remove" then
            local id = delta.toolCallId --[[@as string]]
            local index = index_of(self._members, id)
            if delta.type == "add" and not index then
                table.insert(self._members, id)
                self:_draw(id)
            elseif delta.type == "remove" and index then
                self:_erase(id)
                table.remove(self._members, index)
            end
        end
    end
end

--- Redraw the member `tool_call_id` from its current block, e.g. after the
--- block changed or first appeared. No-op for a call that is not a member.
--- @param tool_call_id string
function ViewBuffer:refresh(tool_call_id)
    if index_of(self._members, tool_call_id) then
        self:_draw(tool_call_id)
    end
end

--- Delete the buffer.
function ViewBuffer:destroy()
    if vim.api.nvim_buf_is_valid(self.bufnr) then
        vim.api.nvim_buf_delete(self.bufnr, { force = true })
    end
end

--- The first row of the member `id`: the rows of the members before it.
--- @param id string
--- @return integer row 0-indexed
function ViewBuffer:_start_row(id)
    local row = 0
    for _, member in ipairs(self._members) do
        if member == id then
            break
        end
        row = row + (self._heights[member] or 0)
    end
    return row
end

--- Replace the rows of the member `id` with `lines`, and clear the block
--- extmarks on its old rows. Does not update `_heights`. Call with the
--- buffer modifiable.
--- @param id string
--- @param lines string[]
--- @return integer start_row 0-indexed first row of `lines`
function ViewBuffer:_replace(id, lines)
    local start_row = self:_start_row(id)
    local end_row = start_row + (self._heights[id] or 0)
    for _, ns in ipairs(BLOCK_NAMESPACES) do
        vim.api.nvim_buf_clear_namespace(self.bufnr, ns, start_row, end_row)
    end
    vim.api.nvim_buf_set_lines(self.bufnr, start_row, end_row, false, lines)
    return start_row
end

--- Remove the rows of the member `id`. No-op when it shows none.
--- @param id string
function ViewBuffer:_erase(id)
    if not self._heights[id] then
        return
    end
    BufHelpers.with_modifiable(self.bufnr, function()
        self:_replace(id, {})
    end)
    self._heights[id] = nil
end

--- Draw the current block of the member `id` in place of its rows, or
--- nothing while it has no block.
--- @param id string
function ViewBuffer:_draw(id)
    local block = self._block_of(id)
    if not block then
        self:_erase(id)
        return
    end
    local layout = ToolCallLayout.build(
        block,
        Config.windows.wrap_width,
        ChatBuffer.cell_measure(self.bufnr),
        SessionRegistry.cwd_of_buf(self.bufnr)
    )
    local lines = vim.list_extend(vim.list_slice(layout.lines), { "" })
    BufHelpers.with_modifiable(self.bufnr, function(bufnr)
        local start_row = self:_replace(id, lines)
        Renderer.paint_block(bufnr, start_row, layout, block, nil)
    end)
    self._heights[id] = #lines
end

return ViewBuffer
