local BufHelpers = require("agentic.utils.buf_helpers")
local BufferNames = require("agentic.utils.buffer_names")
local Config = require("agentic.config")
local Logger = require("agentic.utils.logger")
local PiSessions = require("agentic.pi.pi_sessions")
local SessionRegistry = require("agentic.session_registry")
local Trash = require("agentic.utils.trash")

--- @class agentic.SessionResume.PickerItem : agentic.pi.PiSessions.Info
--- @field display string

--- @class agentic.SessionResume
local SessionResume = {}

--- The error for a picker delete of a session a chat holds: its pi process
--- could write the file again. `/delete` in that chat deletes it.
SessionResume.OPEN_DELETE_ERROR =
    "Cannot delete a session that a chat holds: use /delete in its chat"

--- Whether a live chat holds the pi session `id`.
--- @param id string
--- @return boolean
function SessionResume.is_open(id)
    return SessionRegistry.session_for_acp_id(id) ~= nil
end

--- Move the saved file of `item`'s session to the trash, unless a chat
--- holds the session. Does not notify.
--- @param item agentic.SessionResume.PickerItem
--- @return boolean ok
--- @return string|nil err `OPEN_DELETE_ERROR` for a session a chat holds
function SessionResume.delete(item)
    if SessionResume.is_open(item.id) then
        return false, SessionResume.OPEN_DELETE_ERROR
    end
    return Trash.put(item.path, Config.sessions.trash_size)
end

--- Move the saved file of each of `items` to the trash, as
--- `SessionResume.delete` does. Then notify once: how many went to the
--- trash, and how many did not, with the first error.
--- @param items agentic.SessionResume.PickerItem[]
--- @return table<string, true> deleted The pi session ids of the items moved to the trash
function SessionResume.delete_each(items)
    local deleted = {} --- @type table<string, true>
    local n_deleted, n_failed = 0, 0
    local first_err --- @type string|nil
    for _, item in ipairs(items) do
        local ok, err = SessionResume.delete(item)
        if ok then
            deleted[item.id] = true
            n_deleted = n_deleted + 1
        else
            n_failed = n_failed + 1
            first_err = first_err or err
        end
    end
    local parts = {} --- @type string[]
    if n_deleted > 0 then
        table.insert(
            parts,
            string.format(
                "Moved %d session%s to the trash (:Agentic recover)",
                n_deleted,
                n_deleted == 1 and "" or "s"
            )
        )
    end
    if n_failed > 0 then
        table.insert(
            parts,
            string.format("%d not deleted: %s", n_failed, first_err)
        )
    end
    if #parts > 0 then
        Logger.notify(
            table.concat(parts, "; "),
            n_failed > 0 and vim.log.levels.ERROR or vim.log.levels.INFO
        )
    end
    return deleted
end

--- The pi session ids of the session files in the trash, newest first.
--- @return string[]
function SessionResume.trashed_ids()
    local ids = {} --- @type string[]
    for _, entry in ipairs(Trash.list()) do
        table.insert(ids, PiSessions.id_of_file(entry.original))
    end
    return ids
end

--- Restore a session file from the trash: the newest, or the newest whose
--- pi session id starts with `query`. Notifies the restored session's id,
--- or the error.
--- @param query string|nil Nil or "" takes the newest
function SessionResume.recover(query)
    local name --- @type string|nil
    if query and query ~= "" then
        local entry = vim.iter(Trash.list()):find(function(e)
            local id = PiSessions.id_of_file(e.original)
            return id ~= nil and vim.startswith(id, query)
        end) --[[@as agentic.Trash.Entry|nil]]
        if not entry then
            Logger.notify(
                "No session in the trash matches: " .. query,
                vim.log.levels.ERROR
            )
            return
        end
        name = entry.name
    end
    local restored, err = Trash.restore(name)
    if not restored then
        Logger.notify(
            "Cannot recover: " .. (err or "unknown error"),
            vim.log.levels.ERROR
        )
        return
    end
    Logger.notify(
        "Restored session " .. (PiSessions.id_of_file(restored) or restored),
        vim.log.levels.INFO
    )
end

--- The preview of `item`'s session: its model, prompt and tool call counts,
--- the plans and files it edited, its first and last prompt, and the last
--- reply. Waits for pi's session summary.
--- @param item agentic.SessionResume.PickerItem
--- @return string
function SessionResume.preview(item)
    return table.concat(PiSessions.show(item.cwd, item.id), "\n")
end

--- Shorten a path for display: the home directory becomes `~`, and a path with
--- more than 3 components keeps only the last 2 (`~/a/b/c/d` gives `…/c/d`).
--- @param cwd string
--- @return string
local function shorten_cwd(cwd)
    cwd = vim.fn.fnamemodify(cwd, ":~")
    local parts = vim.split(cwd, "/", { trimempty = true })
    if #parts > 3 then
        return "…/" .. table.concat(parts, "/", #parts - 1)
    end
    return cwd
end

--- Build the list of picker items from saved sessions. A row shows the
--- session's name, else the first line of its first message, and the
--- matched line of a search.
--- @param sessions agentic.pi.PiSessions.Info[]
--- @param opts { show_cwd?: boolean }|nil
--- @return agentic.SessionResume.PickerItem[]
function SessionResume.build_items(sessions, opts)
    local show_cwd = opts and opts.show_cwd or false
    local items = {} --- @type agentic.SessionResume.PickerItem[]
    for _, s in ipairs(sessions) do
        local date_str = os.date("%Y-%m-%d %H:%M", s.modified) --[[@as string]]
        local title = s.name
            or s.first_message:match("^([^\n]+)")
            or "(no prompt)"

        local display = string.format("%s │ %s", date_str, title)
        if s.line then
            display = string.format("%s │ %s", display, s.line)
        end
        if show_cwd and s.cwd ~= "" then
            display = string.format("%s  [%s]", display, shorten_cwd(s.cwd))
        end

        local item = vim.tbl_extend("force", s, { display = display }) --[[@as agentic.SessionResume.PickerItem]]
        table.insert(items, item)
    end
    return items
end

--- The picker item of one row of `session-summary search`.
--- @param row string One JSON line
--- @param opts { show_cwd?: boolean }|nil
--- @return agentic.SessionResume.PickerItem|nil item Nil for a session of a child agent, and for a bad row, which it notifies
function SessionResume.search_item(row, opts)
    local ok, sessions = pcall(PiSessions.parse_list, row)
    if not ok then
        Logger.notify(
            "Bad session search row: " .. tostring(sessions),
            vim.log.levels.ERROR
        )
        return nil
    end
    local session = sessions[1]
    if not session or session.agent_task then
        return nil
    end
    return SessionResume.build_items({ session }, opts)[1]
end

--- @alias agentic.SessionResume.Scope "local"|"all"

--- The directory whose sessions `scope` holds.
--- @param scope agentic.SessionResume.Scope
--- @return string|nil cwd `vim.fn.getcwd()` for "local", nil (every directory) for "all"
function SessionResume.scope_cwd(scope)
    return scope ~= "all" and vim.fn.getcwd() or nil
end

--- Warn that pi's sessions could not be listed.
--- @param err string|nil
local function warn_unlisted(err)
    Logger.notify(
        "Could not list pi's sessions: " .. (err or "unknown error"),
        vim.log.levels.WARN
    )
end

--- Find pi's saved session `id`, of any directory. Warns, and does not call
--- `callback`, when pi's sessions cannot be listed.
--- @param id string The full pi session id
--- @param callback fun(saved: agentic.pi.PiSessions.Info|nil) Nil when no saved session has `id`
local function find_saved(id, callback)
    PiSessions.list(nil, function(sessions, err)
        if not sessions then
            warn_unlisted(err)
            return
        end
        callback(vim.iter(sessions):find(function(s)
            return s.id == id
        end))
    end)
end

--- pi's saved sessions of `scope`, newest first: "local" is those of
--- `vim.fn.getcwd()`, "all" those of every directory. The sessions of child
--- agents are left out. Warns and gives none when pi's sessions cannot be
--- listed.
--- @param scope agentic.SessionResume.Scope
--- @param callback fun(sessions: agentic.pi.PiSessions.Info[])
function SessionResume.list(scope, callback)
    PiSessions.list(SessionResume.scope_cwd(scope), function(sessions, err)
        if not sessions then
            warn_unlisted(err)
        end
        callback(vim.tbl_filter(function(s)
            return not s.agent_task
        end, sessions or {}))
    end)
end

--- @class agentic.SessionResume.ResumeOpts
--- @field mods? vim.api.keyset.cmd_mods A split or tab modifier shows the chat in a new window
--- @field winid? integer Show the chat in this window; `mods` is then ignored

--- Show `session`'s chat as `opts` places it.
--- @param session agentic.SessionManager
--- @param opts agentic.SessionResume.ResumeOpts
local function show_chat(session, opts)
    if opts.winid then
        session.widget:show_in(opts.winid)
    else
        session.widget:show(
            BufHelpers.mods_opener(opts.mods),
            SessionRegistry.target_win()
        )
    end
end

--- A pi session to resume.
--- @class agentic.SessionResume.Ref
--- @field id string The pi session id
--- @field cwd? string Working directory of the session; nil takes the editor's
--- @field path? string Path of the session's saved file, which pi then opens instead of looking up `id`

--- Show the chat of the open session whose pi session id is `ref.id`. Else
--- create a session, apply `sessions.cd_on_load`, load the pi session into
--- it and show its chat. A session whose cwd no longer exists continues as a
--- fork in the editor's cwd.
--- @param ref agentic.SessionResume.Ref
--- @param opts agentic.SessionResume.ResumeOpts|nil
--- @return agentic.SessionManager|nil session The session shown, open or created; nil when none could be created
function SessionResume.resume(ref, opts)
    opts = opts or {}
    local open_session = SessionRegistry.session_for_acp_id(ref.id)
    if open_session then
        show_chat(open_session, opts)
        return open_session
    end

    local cwd = ref.cwd
    local session = SessionRegistry.create({ session_id = ref.id })
    if not session then
        return nil
    end
    if Config.sessions.cd_on_load and cwd then
        local st = vim.uv.fs_stat(cwd)
        if st and st.type == "directory" then
            vim.api.nvim_set_current_dir(cwd)
        end
    end
    session:load_acp_session(ref.id, cwd, ref.path)
    show_chat(session, opts)
    return session
end

--- Delete the buffer `:e` made for a name, once it is valid and no window
--- shows it: a window that refused the shown buffer (`'winfixbuf'`) keeps it.
--- @param bufnr integer
local function drop_placeholder(bufnr)
    if vim.api.nvim_buf_is_valid(bufnr) and #vim.fn.win_findbuf(bufnr) == 0 then
        vim.api.nvim_buf_delete(bufnr, { force = true })
    end
end

--- Whether `bufnr` is the live buffer of the name `parts` stand for.
--- @param parts agentic.BufferNames.Parts
--- @param bufnr integer
--- @return boolean
local function holds_name(parts, bufnr)
    local session = SessionRegistry.session_for_acp_id(parts.key)
    return session ~= nil and session:buf_of(parts.part) == bufnr
end

--- `BufReadCmd` of `agentic://*` names (`agentic.BufferNames`): show the
--- buffer the name stands for in the window reading it. A live session shows
--- its buffer, made again when wiped; a saved pi session is resumed when
--- the name is its chat's, once pi's sessions are listed. Notifies an error
--- for a name
--- that stands for no such buffer. Does nothing for a session buffer
--- reloading after an unload (its own `BufReadCmd` refills it), and for a
--- read in no window or the autocmd window (`bufload`).
--- @param args vim.api.keyset.create_autocmd.callback_args
function SessionResume.open_name(args)
    local parts = BufferNames.parse(args.match)
    if not parts or holds_name(parts, args.buf) then
        return
    end
    local winid = vim.fn.bufwinid(args.buf)
    -- `bufload` and `nvim_buf_call` read in the autocmd window.
    if winid == -1 or vim.fn.win_gettype(winid) == "autocmd" then
        return
    end
    local session = SessionRegistry.session_for_acp_id(parts.key)
    if session then
        local bufnr = session:open_buf(parts.part)
        if not bufnr then
            Logger.notify(
                "No Agentic buffer to open: " .. args.match,
                vim.log.levels.ERROR
            )
            return
        end
        -- Made under the name, the buffer took its window already.
        if bufnr == session.widget.buf_nrs.agent then
            session.widget:show_in(winid)
        elseif vim.api.nvim_win_get_buf(winid) ~= bufnr then
            vim.api.nvim_win_set_buf(winid, bufnr)
        end
        drop_placeholder(args.buf)
        return
    end

    local function not_found()
        Logger.notify(
            "No Agentic session to open: " .. args.match,
            vim.log.levels.ERROR
        )
    end
    if parts.part then
        not_found()
        return
    end
    find_saved(parts.key, function(saved)
        if not saved then
            not_found()
            return
        end
        if not vim.api.nvim_win_is_valid(winid) then
            return
        end
        SessionResume.resume(
            { id = saved.id, cwd = saved.cwd, path = saved.path },
            { winid = winid }
        )
        -- Until the load names the chat, the name must reach no stale buffer.
        drop_placeholder(args.buf)
    end)
end

--- Resume the saved session `id` of any directory in its recorded cwd and
--- show its chat. Shows the open session that holds `id` without
--- listing pi's sessions. Notifies an error when no saved session has `id`.
--- @param id string The full pi session id
--- @param opts agentic.SessionResume.ResumeOpts|nil
function SessionResume.resume_id(id, opts)
    if SessionRegistry.session_for_acp_id(id) then
        SessionResume.resume({ id = id }, opts)
        return
    end
    find_saved(id, function(saved)
        if not saved then
            Logger.notify("No saved session: " .. id, vim.log.levels.ERROR)
            return
        end
        SessionResume.resume(
            { id = saved.id, cwd = saved.cwd, path = saved.path },
            opts
        )
    end)
end

--- pi's saved sessions of all directories whose id starts with `query`,
--- also the sessions of child agents, newest first.
--- @param query string
--- @param callback fun(matches: agentic.pi.PiSessions.Info[])
function SessionResume.find(query, callback)
    PiSessions.list(nil, function(sessions, err)
        if not sessions then
            warn_unlisted(err)
        end
        callback(vim.tbl_filter(function(s)
            return vim.startswith(s.id, query)
        end, sessions or {}))
    end)
end

--- @class agentic.SessionResume.PickerOpts
--- @field scope? agentic.SessionResume.Scope "local" (default) or "all"
--- @field mods? vim.api.keyset.cmd_mods
--- @field marked_id? string pi session id to mark
--- @field sessions? agentic.pi.PiSessions.Info[] Sessions to show. Default: the saved sessions of `scope`
--- @field notice? string Notified before the picker shows
--- @field live? boolean Search the message text of the sessions (backends with a query only), not the rows
--- @field query? string The text in the query prompt

--- The options of a picker backend.
--- @class agentic.SessionResume.BackendOpts
--- @field scope agentic.SessionResume.Scope
--- @field mods? vim.api.keyset.cmd_mods
--- @field marked_id? string pi session id to mark
--- @field live? boolean Search the message text of the sessions, not the rows
--- @field query? string The text in the query prompt

--- Show saved sessions in a picker and resume the picked one. The picker
--- opens also when there are none, so its scope can still be toggled.
--- @param opts agentic.SessionResume.PickerOpts|nil
function SessionResume.show_picker(opts)
    opts = opts or {}
    local scope = opts.scope or "local"

    --- @param sessions agentic.pi.PiSessions.Info[]
    local function show(sessions)
        if opts.notice then
            Logger.notify(opts.notice, vim.log.levels.INFO)
        end

        local items =
            SessionResume.build_items(sessions, { show_cwd = scope == "all" })

        --- @param item agentic.SessionResume.PickerItem
        local function on_select(item)
            SessionResume.resume(
                { id = item.id, cwd = item.cwd, path = item.path },
                { mods = opts.mods }
            )
        end

        --- @type agentic.SessionResume.BackendOpts
        local picker_opts = {
            scope = scope,
            mods = opts.mods,
            marked_id = opts.marked_id,
            live = opts.live,
            query = opts.query,
        }
        local picker_name = Config.sessions.picker or "auto"

        if picker_name == "select" then
            vim.ui.select(items, {
                prompt = "Sessions:",
                format_item = function(item)
                    return item.display
                end,
            }, function(item)
                if item then
                    on_select(item)
                end
            end)
            return
        end

        -- A backend's show returns false when its plugin is not installed.
        local backends = {
            snacks = "agentic.session_resume_snacks",
            ["fzf-lua"] = "agentic.session_resume_fzf",
        }
        local tried = picker_name == "auto" and { "snacks", "fzf-lua" }
            or backends[picker_name] and { picker_name }
            or {}
        for _, name in ipairs(tried) do
            if require(backends[name]).show(items, on_select, picker_opts) then
                return
            end
            if picker_name ~= "auto" then
                Logger.notify(
                    name .. " not installed, falling back to quickfix picker",
                    vim.log.levels.WARN
                )
            end
        end

        require("agentic.session_resume_builtin").show(items, picker_opts)
    end

    if opts.sessions then
        show(opts.sessions)
    else
        SessionResume.list(scope, show)
    end
end

--- Resume the saved session of any project whose id starts with `query`.
--- Several matches: pick among them. No match: notify and pick among the
--- sessions of this project. Nil or "" `query`: pick among the sessions of
--- this project.
--- @param query string|nil
--- @param opts { mods?: vim.api.keyset.cmd_mods, marked_id?: string }|nil
function SessionResume.pick(query, opts)
    opts = opts or {}
    if not query or query == "" then
        SessionResume.show_picker({
            mods = opts.mods,
            marked_id = opts.marked_id,
        })
        return
    end
    SessionResume.find(query, function(matches)
        if #matches == 1 then
            SessionResume.resume({
                id = matches[1].id,
                cwd = matches[1].cwd,
                path = matches[1].path,
            }, { mods = opts.mods })
        elseif #matches > 1 then
            SessionResume.show_picker({
                scope = "all",
                sessions = matches,
                mods = opts.mods,
                marked_id = opts.marked_id,
            })
        else
            SessionResume.show_picker({
                notice = "No saved session matches: " .. query,
                mods = opts.mods,
                marked_id = opts.marked_id,
            })
        end
    end)
end

return SessionResume
