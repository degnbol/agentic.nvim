local Logger = require("agentic.utils.logger")
local PiSessions = require("agentic.pi.pi_sessions")
local SessionResume = require("agentic.session_resume")

--- @class agentic.SessionResumeFzf
local M = {}

--- @class agentic.SessionResumeFzf.Opts
--- @field scope agentic.SessionResume.Scope
--- @field mods? vim.api.keyset.cmd_mods
--- @field marked_id? string

--- Show the fzf-lua session picker with preview and scope toggle.
--- @param items agentic.SessionResume.PickerItem[]
--- @param on_select fun(item: agentic.SessionResume.PickerItem)
--- @param opts agentic.SessionResumeFzf.Opts
--- @return boolean success
function M.show(items, on_select, opts)
    local fzf_ok, fzf = pcall(require, "fzf-lua")
    if not fzf_ok then
        return false
    end

    local scope = opts.scope or "local"

    -- Map display string -> item for lookup after selection.
    -- Rebuilt on reload via the content function.
    local display_to_item = {}

    --- @type table<string, string>
    local preview_cache = {}

    local function make_header()
        local scope_label = scope == "all" and "all projects" or "this project"
        return string.format(
            "ctrl-g: toggle scope (%s) │ ctrl-x: delete",
            scope_label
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
            preview_cache[item.id] =
                table.concat(PiSessions.show(item.cwd, item.id), "\n")
        end
        return preview_cache[item.id]
    end, {}, "{}") --[[@as string]]

    fzf.fzf_exec(build_content, {
        prompt = "Sessions> ",
        fzf_opts = {
            ["--preview"] = previewer,
            ["--preview-window"] = "down:60%",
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
            ["ctrl-g"] = function()
                SessionResume.show_picker({
                    scope = scope == "all" and "local" or "all",
                    mods = opts.mods,
                    marked_id = opts.marked_id,
                })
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
                    if SessionResume.is_open(item.id) then
                        Logger.notify(
                            SessionResume.OPEN_DELETE_ERROR,
                            vim.log.levels.ERROR
                        )
                        return
                    end
                    local ok, err = os.remove(item.path)
                    if ok then
                        for i, it in ipairs(items) do
                            if it.id == item.id then
                                table.remove(items, i)
                                break
                            end
                        end
                        preview_cache[item.id] = nil
                        Logger.notify("Deleted session", vim.log.levels.INFO)
                    else
                        Logger.notify(
                            "Failed to delete: " .. (err or "unknown"),
                            vim.log.levels.WARN
                        )
                    end
                end,
                reload = true,
                noclose = true,
            },
        },
    })

    return true
end

return M
