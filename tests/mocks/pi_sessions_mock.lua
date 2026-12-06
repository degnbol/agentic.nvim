local PiSessions = require("agentic.pi.pi_sessions")

--- A mock of pi's saved sessions (`agentic.pi.PiSessions`), so a test runs
--- no `session-summary` script. A test sets the sessions and parents it
--- needs; each answer comes on a later event-loop iteration, as the
--- script's does.
--- @class tests.mocks.PiSessionsMock
local M = {}

--- The saved sessions `list` gives, newest first.
--- @type agentic.pi.PiSessions.Info[]
M.sessions = {}

--- The parent of each forked session, by session id.
--- @type table<string, string>
M.parents = {}

local original = {
    list = PiSessions.list,
    parent = PiSessions.parent,
    show = PiSessions.show,
}

--- Make `PiSessions` answer from `sessions` and `parents`, both emptied.
function M.install()
    M.sessions = {}
    M.parents = {}
    PiSessions.list = function(cwd, callback)
        local sessions = vim.tbl_filter(function(s)
            return cwd == nil or s.cwd == cwd
        end, M.sessions)
        vim.schedule(function()
            callback(sessions, nil)
        end)
    end
    PiSessions.parent = function(_cwd, session_id, callback)
        vim.schedule(function()
            callback(M.parents[session_id], nil)
        end)
    end
    PiSessions.show = function(_cwd, session_id)
        return { "summary of " .. session_id }
    end
end

--- Make `PiSessions` run the script again.
function M.revert()
    for name, fn in pairs(original) do
        PiSessions[name] = fn
    end
end

return M
