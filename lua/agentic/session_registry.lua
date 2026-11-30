local Logger = require("agentic.utils.logger")
local Config = require("agentic.config")
local Listeners = require("agentic.utils.listeners")

--- Extension registration, not per-session state.
local created = Listeners:new()

--- @class agentic.SessionRegistry
--- @field by_id table<integer, agentic.SessionManager> Live sessions by `SessionManager.id`. Removed only by `destroy`
--- @field last_active_id? integer `SessionManager.id` of the session created or whose buffer was entered last
local SessionRegistry = {
    by_id = {},
}

--- Record `session` as the last active one.
--- @param session agentic.SessionManager
function SessionRegistry.set_active(session)
    SessionRegistry.last_active_id = session.id
end

--- The live session owning an Agentic buffer.
--- @param bufnr integer
--- @return agentic.SessionManager|nil
function SessionRegistry.owner_of_buf(bufnr)
    local id = vim.b[bufnr].agentic_session_id
    return id and SessionRegistry.by_id[id]
end

--- The owner of the current buffer, else the last active session.
--- @return agentic.SessionManager|nil
function SessionRegistry.current()
    local owner = SessionRegistry.owner_of_buf(vim.api.nvim_get_current_buf())
    local id = SessionRegistry.last_active_id
    return owner or (id and SessionRegistry.by_id[id])
end

--- The window to show a chat in: the `ChatWidget:target_win()` of the
--- current buffer's live owner, else the current window.
--- @return integer|nil winid
function SessionRegistry.target_win()
    local owner = SessionRegistry.owner_of_buf(vim.api.nvim_get_current_buf())
    if owner then
        return owner.widget:target_win()
    end
    return vim.api.nvim_get_current_win()
end

--- Create and register a new session, and activate it unless it is a spawned
--- agent (`opts.parent_id`). Nil with a notify when the pi command is not
--- executable, else nil when creation fails.
--- @param opts agentic.SessionManager.Opts|nil
--- @return agentic.SessionManager|nil
function SessionRegistry.create(opts)
    local command = Config.pi.command
    if vim.fn.executable(vim.fn.expand(command)) ~= 1 then
        Logger.notify(
            ("pi command `%s` is not executable. Run :checkhealth agentic"):format(
                command
            ),
            vim.log.levels.ERROR
        )
        return nil
    end

    local SessionManager = require("agentic.session_manager")
    local session = SessionManager:new(opts) --[[@as agentic.SessionManager|nil]]
    if session then
        SessionRegistry.by_id[session.id] = session
        if not session.parent_id then
            SessionRegistry.set_active(session)
        end
        created:call(session)
    end
    return session
end

--- Run `listener` for each session `create` makes, after registration.
--- @param listener fun(session: agentic.SessionManager)
--- @return fun() unsubscribe
function SessionRegistry.on_create(listener)
    return created:add(listener)
end

--- `current()`, else `create()`.
--- @return agentic.SessionManager|nil
function SessionRegistry.get_or_create()
    return SessionRegistry.current() or SessionRegistry.create()
end

--- Destroy a session and the agents it spawned, theirs first, and drop them
--- from the registry. When it was the last active session, the newest
--- remaining one that is no spawned agent becomes last active. The one
--- destroy path. A no-op on a session already destroyed.
--- @param session agentic.SessionManager
function SessionRegistry.destroy(session)
    if session.destroyed then
        return
    end
    for _, child in ipairs(SessionRegistry.children(session)) do
        SessionRegistry.destroy(child)
    end

    local ok, err = pcall(session.destroy, session)
    if not ok then
        Logger.notify(
            "Session destroy error: " .. tostring(err),
            vim.log.levels.ERROR
        )
    end

    SessionRegistry.by_id[session.id] = nil
    if SessionRegistry.last_active_id == session.id then
        local ids = vim.tbl_filter(function(id)
            return not SessionRegistry.by_id[id].parent_id
        end, vim.tbl_keys(SessionRegistry.by_id))
        SessionRegistry.last_active_id = #ids > 0 and math.max(unpack(ids))
            or nil
    end
    local parent = session.parent_id
        and SessionRegistry.by_id[session.parent_id]
    if parent then
        parent:on_child_changed()
    end
end

--- The live sessions `session` spawned, in creation order.
--- @param session agentic.SessionManager
--- @return agentic.SessionManager[] children
function SessionRegistry.children(session)
    --- @type agentic.SessionManager[]
    local children = vim.tbl_filter(function(other)
        return other.parent_id == session.id
    end, vim.tbl_values(SessionRegistry.by_id))
    table.sort(children, function(a, b)
        return a.id < b.id
    end)
    return children
end

--- The live sessions `session` spawned, and theirs, at any depth.
--- @param session agentic.SessionManager
--- @return agentic.SessionManager[] descendants
function SessionRegistry.descendants(session)
    --- @type agentic.SessionManager[]
    local descendants = {}
    for _, child in ipairs(SessionRegistry.children(session)) do
        table.insert(descendants, child)
        vim.list_extend(descendants, SessionRegistry.descendants(child))
    end
    return descendants
end

--- The top of the spawner chain of `session`: the first session up the
--- chain that no live session spawned.
--- @param session agentic.SessionManager
--- @return agentic.SessionManager root
function SessionRegistry.root(session)
    local parent = session.parent_id
        and SessionRegistry.by_id[session.parent_id]
    return parent and SessionRegistry.root(parent) or session
end

--- Find the session whose agent session id is `session_id`, across all
--- sessions. Linear scan; there is at most a handful of live sessions.
--- @param session_id string
--- @return agentic.SessionManager|nil
function SessionRegistry.session_for_acp_id(session_id)
    for _, session in pairs(SessionRegistry.by_id) do
        if session.session_id == session_id then
            return session
        end
    end
    return nil
end

--- The live session whose `chat_id()` is `key`, the key of a buffer name
--- (`agentic.BufferNames.Parts`).
--- @param key string
--- @return agentic.SessionManager|nil
function SessionRegistry.session_for_key(key)
    for _, session in pairs(SessionRegistry.by_id) do
        if session:chat_id() == key then
            return session
        end
    end
    return nil
end

return SessionRegistry
