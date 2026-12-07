local SessionResume = require("agentic.session_resume")

--- @class agentic.SessionResumeSnacks
local M = {}

--- A snacks picker item of a session.
--- @class agentic.SessionResumeSnacks.Item
--- @field text string The row, which the matcher reads
--- @field session agentic.SessionResume.PickerItem

--- Show the snacks session picker: fuzzy matching on the rows, a preview,
--- `<CR>` resume, `<C-x>` delete (to the trash) and `<C-g>` scope toggle.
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
    --- @type table<string, string>
    local preview_cache = {}

    local keys = {
        ["<c-x>"] = { "agentic_session_delete", mode = { "n", "i" } },
        ["<c-g>"] = { "agentic_session_scope", mode = { "n", "i" } },
    }

    Snacks.picker.pick({
        title = string.format(
            "Sessions (%s)",
            scope == "all" and "all projects" or "this project"
        ),
        -- snacks copies its options: the finder reads the live list.
        finder = function()
            return vim.tbl_map(function(item)
                --- @type agentic.SessionResumeSnacks.Item
                return { text = item.display, session = item }
            end, items)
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
            ctx.preview:set_lines(vim.split(preview_cache[item.id], "\n"))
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
                })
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
