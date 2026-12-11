--- Session picker in the quickfix window (no external deps). Each entry
--- names its session's `agentic://<id>` buffer, so the stock `<CR>` resumes
--- it. Keys: `dd`, `D` and visual `d` move the row's session to the trash
--- at once. `u` restores the newest trashed session.
--- `keymaps.listing.toggle_scope` toggles the scope.
local BufferNames = require("agentic.utils.buffer_names")
local Config = require("agentic.config")
local SessionResume = require("agentic.session_resume")

--- @class agentic.SessionResumeBuiltin
local M = {}

--- The open picker's maps.
--- @class agentic.SessionResumeBuiltin.Maps
--- @field buf integer The quickfix buffer
--- @field keys { mode: string, lhs: string }[] The maps it set
--- @field hidden table[] `maparg()` dicts of the buffer maps they replaced

-- All quickfix lists share one buffer. The picker's maps leave it, and the
-- maps they hid come back, when the picker's window closes or a map finds
-- another list current.
--- @type agentic.SessionResumeBuiltin.Maps|nil
local open_maps = nil

--- Remove the open picker's maps and set again the buffer maps they hid.
--- Does nothing without an open picker.
local function teardown()
    local maps = open_maps
    if not maps then
        return
    end
    open_maps = nil
    if not vim.api.nvim_buf_is_valid(maps.buf) then
        return
    end
    vim.api.nvim_buf_call(maps.buf, function()
        for _, key in ipairs(maps.keys) do
            vim.keymap.del(key.mode, key.lhs, { buffer = maps.buf })
        end
        for _, hidden in ipairs(maps.hidden) do
            vim.fn.mapset(hidden) -- no nvim_* equivalent
        end
    end)
end

--- Fill the quickfix list `qf_id` with `items`, or make a new list.
--- An entry names its session's `agentic://` buffer, shows its date as its
--- module and its name or first prompt as its text.
--- @param items agentic.SessionResume.PickerItem[]
--- @param scope agentic.SessionResume.Scope
--- @param marked_id string|nil pi session id whose entry becomes current in a new list
--- @param qf_id integer|nil The list to refill, which keeps its current entry; nil makes a new one
--- @return integer qf_id
--- @return boolean has_marked Whether `marked_id` has an entry
local function set_qf_items(items, scope, marked_id, qf_id)
    local qf_items = {}
    local marked_idx --- @type integer|nil
    for i, item in ipairs(items) do
        table.insert(qf_items, {
            filename = BufferNames.format({ key = item.id }),
            module = os.date("%Y-%m-%d %H:%M", item.modified),
            text = item.display:match("│ (.+)$") or item.display,
        })
        if item.id == marked_id then
            marked_idx = i
        end
    end
    local what = {
        title = string.format(
            "Sessions (%s) │ date  name or first prompt │ dd/D:delete  u:restore newest  %s:scope",
            scope == "all" and "all projects" or "this project",
            Config.keymaps.listing.toggle_scope
        ),
        items = qf_items,
        idx = marked_idx,
    }
    -- no nvim_* equivalent of setqflist()
    if qf_id then
        what.id = qf_id
        what.idx =
            math.min(vim.fn.getqflist({ id = qf_id, idx = 0 }).idx, #items)
        vim.fn.setqflist({}, "r", what)
    else
        vim.fn.setqflist({}, " ", what)
        qf_id = vim.fn.getqflist({ id = 0 }).id --[[@as integer]]
    end
    return qf_id, marked_idx ~= nil
end

--- Set the options of the picker's window.
--- @param winid integer
--- @param has_marked boolean Whether the marked session has an entry
local function setup_qf_win(winid, has_marked)
    -- QuickFixLine only marks the marked session: else it would imply the
    -- first entry is the current session.
    local whl = has_marked and "QuickFixFilename:AgenticPickerDate"
        or "QuickFixLine:,QuickFixFilename:AgenticPickerDate"
    local wo = vim.wo[winid]
    wo.winhighlight = whl
    wo.signcolumn = "no"
    wo.conceallevel = 0
    wo.statuscolumn = ""
    wo.number = false
    wo.relativenumber = false
    wo.wrap = false
end

--- Show `items` in the quickfix window as a picker.
--- @param items agentic.SessionResume.PickerItem[]
--- @param opts agentic.SessionResume.BackendOpts
function M.show(items, opts)
    teardown()
    local scope = opts.scope or "local"

    local qf_id, has_marked = set_qf_items(items, scope, opts.marked_id, nil)
    vim.cmd("botright copen")
    local winid = vim.api.nvim_get_current_win()
    local qf_buf = vim.api.nvim_get_current_buf()
    setup_qf_win(winid, has_marked)

    --- Fill the picker's list again from `items`, while it exists.
    local function refresh()
        if vim.fn.getqflist({ id = qf_id }).id ~= 0 then
            set_qf_items(items, scope, opts.marked_id, qf_id)
        end
    end

    --- Move the sessions of rows [from, to] to the trash and drop their rows.
    --- @param from integer
    --- @param to integer
    local function delete_rows(from, to)
        local deleted =
            SessionResume.delete_each(vim.list_slice(items, from, to))
        if vim.tbl_isempty(deleted) then
            return
        end
        items = vim.tbl_filter(function(item)
            return not deleted[item.id]
        end, items)
        refresh()
        local row = math.min(from, #items)
        if row > 0 then
            vim.api.nvim_win_set_cursor(0, { row, 0 })
        end
    end

    local function restore()
        SessionResume.recover(nil)
        SessionResume.list(scope, function(sessions)
            items = SessionResume.build_items(
                sessions,
                { show_cwd = scope == "all" }
            )
            refresh()
        end)
    end

    local function delete_row()
        local row = vim.api.nvim_win_get_cursor(0)[1]
        delete_rows(row, row)
    end

    --- @type { mode: string, lhs: string, fn: fun() }[]
    local keys = {
        { mode = "n", lhs = "dd", fn = delete_row },
        { mode = "n", lhs = "D", fn = delete_row },
        {
            mode = "x",
            lhs = "d",
            fn = function()
                local from = vim.fn.line("v") -- no nvim_* equivalent
                local to = vim.fn.line(".")
                if from > to then
                    from, to = to, from
                end
                vim.api.nvim_feedkeys(vim.keycode("<Esc>"), "nx", false)
                delete_rows(from, to)
            end,
        },
        { mode = "n", lhs = "u", fn = restore },
        {
            mode = "n",
            lhs = Config.keymaps.listing.toggle_scope,
            fn = function()
                vim.cmd("cclose")
                SessionResume.show_picker({
                    scope = scope == "all" and "local" or "all",
                    mods = opts.mods,
                    marked_id = opts.marked_id,
                })
            end,
        },
    }

    --- @type agentic.SessionResumeBuiltin.Maps
    local maps = { buf = qf_buf, keys = {}, hidden = {} }
    for _, key in ipairs(keys) do
        local prior = vim.fn.maparg(key.lhs, key.mode, false, true)
        if prior.buffer == 1 then
            table.insert(maps.hidden, prior)
        end
        table.insert(maps.keys, { mode = key.mode, lhs = key.lhs })
        vim.keymap.set(key.mode, key.lhs, function()
            if vim.fn.getqflist({ id = 0 }).id == qf_id then
                key.fn()
                return
            end
            -- Another list took the buffer: the key is its own again.
            teardown()
            vim.api.nvim_feedkeys(vim.keycode(key.lhs), "mi", false)
        end, { buffer = qf_buf, nowait = true, silent = true })
    end
    open_maps = maps

    local augroup =
        vim.api.nvim_create_augroup("agentic_session_picker", { clear = true })
    vim.api.nvim_create_autocmd("WinClosed", {
        group = augroup,
        pattern = tostring(winid),
        once = true,
        callback = teardown,
    })
    -- A resume wipes the buffer its entry names: name it again.
    vim.api.nvim_create_autocmd("BufWipeout", {
        group = augroup,
        pattern = "agentic://*",
        callback = function(args)
            local parts = BufferNames.parse(args.match)
            if parts and not parts.part then
                vim.schedule(refresh)
            end
        end,
    })
end

return M
