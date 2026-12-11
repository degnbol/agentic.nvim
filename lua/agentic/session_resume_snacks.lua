local Config = require("agentic.config")
local PiSessions = require("agentic.pi.pi_sessions")
local SessionResume = require("agentic.session_resume")
local SpawnEnv = require("agentic.utils.spawn_env")

--- @class agentic.SessionResumeSnacks
local M = {}

--- A snacks picker item of a session.
--- @class agentic.SessionResumeSnacks.Item
--- @field text string The row, which the matcher reads
--- @field session agentic.SessionResume.PickerItem

--- Show the snacks session picker: fuzzy matching on the rows, a preview,
--- `<CR>` resume, `<C-x>` delete (to the trash),
--- `keymaps.listing.toggle_scope` scope toggle and `<a-t>` search toggle.
--- The search mode matches the message text of the sessions (`session-summary search`), in pi's relevance order, and shows
--- the matched line in each row.
--- @param items agentic.SessionResume.PickerItem[] Rows, newest first. A delete removes its items from the list.
--- @param on_select fun(item: agentic.SessionResume.PickerItem)
--- @param opts agentic.SessionResume.BackendOpts
--- @return boolean shown False when snacks.nvim is not installed
function M.show(items, on_select, opts)
    local snacks_ok, Snacks = pcall(require, "snacks")
    if not snacks_ok then
        return false
    end

    local scope = opts.scope or "local"
    local show_cwd = scope == "all"
    --- @type table<string, string>
    local preview_cache = {}

    --- @return agentic.SessionResumeSnacks.Item[]
    local function title_rows()
        return vim.tbl_map(function(item)
            --- @type agentic.SessionResumeSnacks.Item
            return { text = item.display, session = item }
        end, items)
    end

    local keys = {
        ["<c-x>"] = { "agentic_session_delete", mode = { "n", "i" } },
        [Config.keymaps.listing.toggle_scope] = {
            "agentic_session_scope",
            mode = { "n", "i" },
        },
        ["<a-t>"] = { "agentic_session_live", mode = { "n", "i" } },
    }

    Snacks.picker.pick({
        title = string.format(
            "Sessions (%s)",
            scope == "all" and "all projects" or "this project"
        ),
        live = opts.live == true,
        search = opts.live and opts.query or nil,
        pattern = not opts.live and opts.query or nil,
        -- snacks copies its options: the finder reads the live list.
        finder = function(finder_opts, ctx)
            local query = ctx.filter.search
            if not finder_opts.live or query == "" then
                return title_rows()
            end
            local command = PiSessions.command({
                "search",
                query,
                SessionResume.scope_cwd(scope),
            })
            return require("snacks.picker.source.proc").proc(
                ctx:opts({
                    cmd = command.cmd,
                    args = command.args,
                    -- proc gives `env` to libuv as it is.
                    env = command.env and SpawnEnv.list(command.env),
                    transform = function(row)
                        local session = SessionResume.search_item(row.text, {
                            show_cwd = show_cwd,
                        })
                        if not session then
                            return false
                        end
                        --- @type agentic.SessionResumeSnacks.Item
                        local item =
                            { text = session.display, session = session }
                        return item
                    end,
                }),
                ctx
            )
        end,
        format = "text",
        -- Equal scores keep the newest first, not the shortest row.
        sort = { fields = { "score:desc", "idx" } },
        show_empty = true,
        auto_confirm = false,
        preview = function(ctx)
            local item = ctx.item.session --[[@as agentic.SessionResume.PickerItem]]
            preview_cache[item.id] = preview_cache[item.id]
                or SessionResume.preview(item)
            ctx.preview:reset()
            local lines = vim.split(preview_cache[item.id], "\n")
            ctx.preview:set_lines(lines)
            -- The end shows what the session reached. Not `preview:loc()`:
            -- its `zz` centres the last line.
            vim.api.nvim_win_set_cursor(ctx.win, { #lines, 0 })
        end,
        confirm = function(picker, item)
            picker:close()
            if item then
                on_select(item.session)
            end
        end,
        actions = {
            agentic_session_delete = function(picker)
                local selected = vim.tbl_map(function(item)
                    return item.session
                end, picker:selected({ fallback = true }))
                if #selected == 0 then
                    return
                end
                local deleted = SessionResume.delete_each(selected)
                for i = #items, 1, -1 do
                    if deleted[items[i].id] then
                        preview_cache[items[i].id] = nil
                        table.remove(items, i)
                    end
                end
                picker:refresh()
            end,
            -- pi lists sessions asynchronously, so the picker opens again
            -- rather than reloading in place.
            agentic_session_scope = function(picker)
                picker:close()
                SessionResume.show_picker({
                    scope = scope == "all" and "local" or "all",
                    mods = opts.mods,
                    marked_id = opts.marked_id,
                    live = picker.opts.live,
                    query = picker.input:get(),
                })
            end,
            -- Not snacks' toggle_live: it runs the finder again only when
            -- the search changes, so the rows of the other mode stay. The
            -- typed text moves along, so a query that matched no row
            -- searches the messages.
            agentic_session_live = function(picker)
                local text = picker.input:get()
                picker.opts.live = not picker.opts.live
                if picker.opts.live then
                    picker.input:set("", text)
                else
                    picker.input:set(text, "")
                end
                picker:find({ refresh = true })
            end,
        },
        win = {
            input = { keys = keys },
            list = { keys = keys },
        },
    })
    return true
end

return M
