local BufHelpers = require("agentic.utils.buf_helpers")
local Columns = require("agentic.utils.columns")
local Logger = require("agentic.utils.logger")

--- An agent the session spawned, as a row of the panel.
--- @class agentic.ui.AgentsPanel.Entry
--- @field session_id integer The agent's `SessionManager.id`
--- @field state "working"|"waiting"|"idle"
--- @field name string Its chat's buffer name
--- @field title string Its chat's title

--- The calls the panel's rows act through.
--- @class agentic.ui.AgentsPanel.Actions
--- @field buf_of fun(session_id: integer): integer|nil An agent's chat buffer, while the agent lives
--- @field open fun(session_id: integer, open: agentic.OpenWin|nil) Show an agent's chat: in the new window `open` opens, else in the window the session's chats show in

--- The agents a session spawned, one row each: how its work stands, its
--- chat's name and its title.
--- @class agentic.ui.AgentsPanel
--- @field _get_buf fun(): integer|nil
--- @field _actions agentic.ui.AgentsPanel.Actions
--- @field _entries agentic.ui.AgentsPanel.Entry[] Last rendered entries, by row
local AgentsPanel = {}
AgentsPanel.__index = AgentsPanel

--- @param get_buf fun(): integer|nil The buffer to render to, nil while there is none
--- @param actions agentic.ui.AgentsPanel.Actions
--- @return agentic.ui.AgentsPanel
function AgentsPanel:new(get_buf, actions)
    return setmetatable({
        _get_buf = get_buf,
        _actions = actions,
        _entries = {},
    }, self)
end

--- One row per entry, in columns `<state>  <name>  <title>` padded to align.
--- @param entries agentic.ui.AgentsPanel.Entry[]
--- @return string[] lines
function AgentsPanel.lines(entries)
    return Columns.align(
        vim.tbl_map(function(entry)
            return { entry.state, entry.name, entry.title }
        end, entries),
        "  "
    )
end

--- Write the rows of `entries`, or a placeholder without one. No-op while
--- `get_buf` gives nil.
--- @param entries agentic.ui.AgentsPanel.Entry[]
function AgentsPanel:render(entries)
    self._entries = entries
    local bufnr = self._get_buf()
    if not bufnr then
        return
    end
    BufHelpers.with_modifiable(bufnr, function(buf)
        vim.api.nvim_buf_set_lines(
            buf,
            0,
            -1,
            false,
            AgentsPanel.lines(entries)
        )
    end)
end

--- `:bdelete` the chat of each row from `first` to `last` (1-based,
--- inclusive). A chat whose agent or one of its agents works refuses, as its
--- buffer is modified; each refusal is notified.
--- @param first integer
--- @param last integer
function AgentsPanel:delete_rows(first, last)
    for row = first, last do
        local entry = self._entries[row]
        local bufnr = entry and self._actions.buf_of(entry.session_id)
        if bufnr then
            local ok, err = pcall(vim.cmd.bdelete, tostring(bufnr))
            if not ok then
                Logger.notify(
                    "Cannot delete " .. entry.name .. ": " .. tostring(err),
                    vim.log.levels.ERROR,
                    { title = "Agentic" }
                )
            end
        end
    end
end

--- Show the chat of the agent on `row` (1-based). No-op past the last row.
--- @param row integer
--- @param open agentic.OpenWin|nil Opens a new window for it; nil for the window the session's chats show in
function AgentsPanel:open_row(row, open)
    local entry = self._entries[row]
    if entry then
        self._actions.open(entry.session_id, open)
    end
end

--- 'operatorfunc' that runs `delete_rows` over the `'[` to `']` rows, on the
--- panel of the session owning the current buffer. 'operatorfunc' takes only
--- a named function, so the panel is found from the buffer.
function AgentsPanel.delete_operator()
    local SessionRegistry = require("agentic.session_registry")
    local owner = SessionRegistry.owner_of_buf(vim.api.nvim_get_current_buf())
    if owner then
        owner.agents_panel:delete_rows(
            vim.api.nvim_buf_get_mark(0, "[")[1],
            vim.api.nvim_buf_get_mark(0, "]")[1]
        )
    end
end

local OPERATORFUNC = "v:lua.require'agentic.ui.agents_panel'.delete_operator"

--- Bind in `bufnr`: `d` as an operator over rows (`dd`, `d{motion}`, visual
--- `d`) running `delete_rows`, and the keys that open the cursor row's chat
--- as `gf`, `<C-w>f` and `<C-w>gf` open a file (`BufHelpers.OPEN_PREFIXES`),
--- `<CR>` as `gf`.
--- @param bufnr integer
function AgentsPanel:bind_keymaps(bufnr)
    for _, map in ipairs({
        { mode = { "n", "x" }, lhs = "d", keys = "g@" },
        { mode = "n", lhs = "dd", keys = "g@_" },
    }) do
        BufHelpers.keymap_set(bufnr, map.mode, map.lhs, function()
            vim.o.operatorfunc = OPERATORFUNC
            return map.keys
        end, {
            expr = true,
            desc = "Agentic: Delete agent chats",
        })
    end
    for _, variant in ipairs(BufHelpers.OPEN_PREFIXES) do
        local keys = variant.prefix == "" and { "gf", "<CR>" }
            or { variant.prefix .. "f" }
        BufHelpers.multi_keymap_set(keys, bufnr, function()
            self:open_row(vim.api.nvim_win_get_cursor(0)[1], variant.open)
        end, { desc = "Agentic: Open agent chat: " .. variant.name })
    end
end

return AgentsPanel
