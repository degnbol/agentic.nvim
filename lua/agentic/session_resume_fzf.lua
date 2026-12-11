local Config = require("agentic.config")
local Logger = require("agentic.utils.logger")
local PiSessions = require("agentic.pi.pi_sessions")
local SessionResume = require("agentic.session_resume")

--- @class agentic.SessionResumeFzf
local M = {}

--- Show the fzf-lua session picker with preview, scope toggle and search
--- toggle. The search mode matches the message text of the sessions
--- (`session-summary search`), in pi's relevance order, and shows the
--- matched line in each row.
--- @param items agentic.SessionResume.PickerItem[]
--- @param on_select fun(item: agentic.SessionResume.PickerItem)
--- @param opts agentic.SessionResume.BackendOpts
--- @return boolean shown False when fzf-lua is not installed
function M.show(items, on_select, opts)
    local fzf_ok, fzf = pcall(require, "fzf-lua")
    if not fzf_ok then
        return false
    end

    local scope = opts.scope or "local"
    local show_cwd = scope == "all"
    local scope_key = require("fzf-lua.utils").neovim_bind_to_fzf(
        Config.keymaps.listing.toggle_scope
    )

    -- Map display string -> item for lookup after selection.
    -- Rebuilt on reload via the content function.
    local display_to_item = {}

    --- @type table<string, string>
    local preview_cache = {}

    local function make_header()
        local scope_label = scope == "all" and "all projects" or "this project"
        return string.format(
            "%s: toggle scope (%s) │ alt-t: %s │ ctrl-x: delete",
            scope_key,
            scope_label,
            opts.live and "search titles" or "search messages"
        )
    end

    --- Build display lines and lookup map from current items.
    local function build_content(fzf_cb)
        display_to_item = {}
        for _, item in ipairs(items) do
            display_to_item[item.display] = item
            fzf_cb(item.display)
        end
        fzf_cb()
    end

    --- The run of the last query. A new query kills it, and the rows of an
    --- older run are dropped.
    --- @type vim.SystemObj|nil
    local search_run

    --- The contents of the query `args[1]` in search mode: the title rows
    --- without a query, else the rows of a search of the messages.
    --- @param args string[]
    local function search_content(args)
        local query = args[1] or ""
        if search_run then
            search_run:kill(15)
            search_run = nil
        end
        if query == "" then
            return build_content
        end
        return function(fzf_cb)
            local command = PiSessions.command({
                "search",
                query,
                SessionResume.scope_cwd(scope),
            })
            local run --- @type vim.SystemObj
            run = vim.system(
                vim.list_extend({ command.cmd }, command.args),
                { text = true, env = command.env },
                function(result)
                    vim.schedule(function()
                        if search_run ~= run then
                            fzf_cb()
                            return
                        end
                        search_run = nil
                        if result.code ~= 0 then
                            Logger.notify(
                                "Session search failed: "
                                    .. vim.trim(result.stderr or ""),
                                vim.log.levels.WARN
                            )
                        end
                        if result.code == 0 then
                            -- Adds to the map, never replaces it: the rows
                            -- fzf shows of an earlier query keep their items.
                            for row in
                                vim.gsplit(
                                    result.stdout or "",
                                    "\n",
                                    { trimempty = true }
                                )
                            do
                                local item = SessionResume.search_item(
                                    row,
                                    { show_cwd = show_cwd }
                                )
                                if item then
                                    display_to_item[item.display] = item
                                    fzf_cb(item.display)
                                end
                            end
                        end
                        fzf_cb()
                    end)
                end
            )
            search_run = run
        end
    end

    local previewer = fzf.shell.stringify_data(function(selected)
        if type(selected) == "table" then
            selected = selected[1]
        end
        if type(selected) ~= "string" or selected == "" then
            return "No session selected"
        end

        local item = display_to_item[selected]
        if not item then
            return "Unknown session: " .. selected
        end

        if not preview_cache[item.id] then
            preview_cache[item.id] = SessionResume.preview(item)
        end
        return preview_cache[item.id]
    end, {}, "{}") --[[@as string]]

    --- Open the picker again with `changes` to its options.
    --- @param changes agentic.SessionResume.PickerOpts
    local function reopen(changes)
        SessionResume.show_picker(vim.tbl_extend("force", {
            scope = scope,
            mods = opts.mods,
            marked_id = opts.marked_id,
            live = opts.live,
        }, changes))
    end

    local picker_opts = {
        prompt = opts.live and "Messages> " or "Sessions> ",
        query = opts.query,
        fzf_opts = {
            ["--preview"] = previewer,
            ["--preview-window"] = "down:60%:follow",
            ["--no-multi"] = "",
            ["--header"] = make_header(),
        },
        actions = {
            ["enter"] = function(selected)
                if not selected or #selected == 0 then
                    return
                end
                local item = display_to_item[selected[1]]
                if item then
                    on_select(item)
                end
            end,
            -- pi lists sessions asynchronously, so the picker opens again
            -- rather than reloading in place.
            [scope_key] = function(_, fzf_state)
                reopen({
                    scope = scope == "all" and "local" or "all",
                    query = fzf_state.last_query,
                })
            end,
            -- fzf-lua has no toggle between fuzzy and live in place.
            ["alt-t"] = function(_, fzf_state)
                reopen({ live = not opts.live, query = fzf_state.last_query })
            end,
            ["ctrl-x"] = {
                fn = function(selected)
                    if not selected or #selected == 0 then
                        return
                    end
                    local item = display_to_item[selected[1]]
                    if not item then
                        return
                    end
                    if not SessionResume.delete_each({ item })[item.id] then
                        return
                    end
                    for i, it in ipairs(items) do
                        if it.id == item.id then
                            table.remove(items, i)
                            break
                        end
                    end
                    preview_cache[item.id] = nil
                end,
                reload = true,
                noclose = true,
            },
        },
    }
    if opts.live then
        fzf.fzf_live(search_content, picker_opts)
    else
        fzf.fzf_exec(build_content, picker_opts)
    end

    return true
end

return M
