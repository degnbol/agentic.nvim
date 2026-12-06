--- Fallback session picker using quickfix window (no external deps).
--- Keymaps: <CR> resume, dd delete, u undo delete, <Tab> toggle scope, q close.
--- Deletions are deferred: pi's session files are removed from disk only when the picker closes.
local Logger = require("agentic.utils.logger")
local SessionResume = require("agentic.session_resume")

--- @class agentic.SessionResumeBuiltin
local M = {}

--- @class agentic.SessionResumeBuiltin.Opts
--- @field scope agentic.SessionResume.Scope
--- @field mods? vim.api.keyset.cmd_mods
--- @field marked_id? string pi session id to mark

--- @class agentic.SessionResumeBuiltin.DeleteEntry
--- @field index integer Original index in items list at time of deletion
--- @field item agentic.SessionResume.PickerItem

--- Populate the quickfix list with session items.
--- Uses standard qf fields (filename, lnum, text) so quicker.nvim and other qf
--- plugins render aligned columns automatically.
--- @param items agentic.SessionResume.PickerItem[]
--- @param scope agentic.SessionResume.Scope
--- @param marked_id string|nil
--- @return integer|nil current_idx 1-based index of the marked session, if found
local function set_qf_items(items, scope, marked_id)
    local scope_label = scope == "all" and "all projects" or "this project"
    local qf_items = {}
    local current_idx --- @type integer|nil
    for i, item in ipairs(items) do
        local date_str = os.date("%Y-%m-%d %H:%M", item.modified) --[[@as string]]
        local title = item.display:match("│ (.+)$") or item.display
        table.insert(qf_items, {
            filename = date_str,
            text = title,
        })
        if marked_id and item.id == marked_id then
            current_idx = i
        end
    end
    --- vim.fn.setqflist: no API equivalent; quickfixtextfunc must be a funcref
    local qf_opts = {
        title = string.format(
            "Sessions (%s) │ date  name or first prompt │ <CR>:resume  dd:delete  u:undo  <Tab>:scope  q:close",
            scope_label
        ),
        items = qf_items,
    }
    if current_idx then
        qf_opts.idx = current_idx
    end
    vim.fn.setqflist({}, " ", qf_opts)
    return current_idx
end

--- Commit pending deletions to disk.
--- @param pending agentic.SessionResumeBuiltin.DeleteEntry[]
--- @return integer deleted
--- @return integer failed
local function commit_deletes(pending)
    if #pending == 0 then
        return 0, 0
    end
    local deleted, failed = 0, 0
    for _, entry in ipairs(pending) do
        if os.remove(entry.item.path) then
            deleted = deleted + 1
        else
            failed = failed + 1
        end
    end
    return deleted, failed
end

--- @param items agentic.SessionResume.PickerItem[]
--- @param on_select fun(item: agentic.SessionResume.PickerItem)
--- @param opts agentic.SessionResumeBuiltin.Opts
function M.show(items, on_select, opts) -- luacheck: ignore
    local scope = opts.scope or "local"
    --- @type agentic.SessionResumeBuiltin.DeleteEntry[]
    local pending_deletes = {}
    local committed = false

    local function commit_and_notify()
        if committed then
            return
        end
        committed = true
        local deleted, failed = commit_deletes(pending_deletes)
        if deleted > 0 then
            local msg = deleted == 1 and "Deleted 1 session"
                or string.format("Deleted %d sessions", deleted)
            if failed > 0 then
                msg = msg .. string.format(" (%d failed)", failed)
            end
            Logger.notify(msg, vim.log.levels.INFO)
        elseif failed > 0 then
            Logger.notify("Failed to delete sessions", vim.log.levels.WARN)
        end
    end

    --- @param has_current boolean Whether the current session was found in the list
    local function setup_qf_win(has_current)
        local win = vim.api.nvim_get_current_win()
        -- Show QuickFixLine only when the current session is in the list,
        -- otherwise clear it to avoid implying the first entry is "current".
        local whl = has_current and "QuickFixFilename:AgenticPickerDate"
            or "QuickFixLine:,QuickFixFilename:AgenticPickerDate"
        vim.api.nvim_set_option_value("winhighlight", whl, { win = win })
        vim.api.nvim_set_option_value("signcolumn", "no", { win = win })
        vim.api.nvim_set_option_value("conceallevel", 0, { win = win })
        vim.api.nvim_set_option_value("statuscolumn", "", { win = win })
        vim.api.nvim_set_option_value("number", false, { win = win })
        vim.api.nvim_set_option_value("relativenumber", false, { win = win })
        vim.api.nvim_set_option_value("wrap", false, { win = win })
    end

    local function open_qf()
        local current_idx = set_qf_items(items, scope, opts.marked_id)
        vim.cmd("botright copen")
        setup_qf_win(current_idx ~= nil)
    end

    open_qf()

    local qf_buf = vim.api.nvim_get_current_buf()
    local map_opts = { buffer = qf_buf, nowait = true, silent = true }

    local augroup =
        vim.api.nvim_create_augroup("agentic_session_picker", { clear = true })

    -- Commit deletions when the qf buffer is closed by any means (:q, :cclose, q)
    vim.api.nvim_create_autocmd("BufUnload", {
        group = augroup,
        buffer = qf_buf,
        once = true,
        callback = function()
            vim.schedule(commit_and_notify)
        end,
    })

    --- Remove items at indices [from, to] (1-based, inclusive) from the list,
    --- except sessions a chat holds, which it refuses with an error.
    --- @param from integer
    --- @param to integer
    local function delete_range(from, to)
        local count = 0
        local refused = false
        for i = to, from, -1 do
            local item = items[i]
            if item and SessionResume.is_open(item.id) then
                refused = true
            elseif item then
                table.insert(pending_deletes, { index = i, item = item })
                table.remove(items, i)
                count = count + 1
            end
        end
        if refused then
            Logger.notify(SessionResume.OPEN_DELETE_ERROR, vim.log.levels.ERROR)
        end
        if count > 0 then
            open_qf()
            local new_idx = math.min(from, #items)
            if new_idx > 0 then
                vim.api.nvim_win_set_cursor(0, { new_idx, 0 })
            end
        end
    end

    vim.keymap.set("n", "u", function()
        if #pending_deletes == 0 then
            return
        end
        local entry = table.remove(pending_deletes)
        local idx = math.min(entry.index, #items + 1)
        table.insert(items, idx, entry.item)
        open_qf()
        vim.api.nvim_win_set_cursor(0, { idx, 0 })
    end, map_opts)

    vim.keymap.set("n", "<CR>", function()
        local idx = vim.api.nvim_win_get_cursor(0)[1]
        local item = items[idx]
        if item then
            commit_and_notify()
            -- `:cclose` returns focus to the window the picker opened from,
            -- where `on_select` shows the chat.
            vim.cmd("cclose")
            on_select(item)
        end
    end, map_opts)

    vim.keymap.set("n", "dd", function()
        local idx = vim.api.nvim_win_get_cursor(0)[1]
        delete_range(idx, idx)
    end, map_opts)

    --- vim.fn.line: no API equivalent for "v" mark
    vim.keymap.set("x", "d", function()
        local from = vim.fn.line("v")
        local to = vim.fn.line(".")
        if from > to then
            from, to = to, from
        end
        vim.api.nvim_feedkeys(
            vim.api.nvim_replace_termcodes("<Esc>", true, false, true),
            "nx",
            false
        )
        delete_range(from, to)
    end, map_opts)

    vim.keymap.set("n", "<Tab>", function()
        commit_and_notify()
        vim.cmd("cclose")
        local new_scope = scope == "all" and "local" or "all"
        SessionResume.show_picker({
            scope = new_scope,
            mods = opts.mods,
            marked_id = opts.marked_id,
        })
    end, map_opts)

    vim.keymap.set("n", "q", function()
        vim.cmd("cclose")
    end, map_opts)
end

return M
