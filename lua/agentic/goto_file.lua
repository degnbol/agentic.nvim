local SessionRegistry = require("agentic.session_registry")

--- Resolves file names that gf cannot find in an Agentic buffer.
--- @class agentic.GotoFile
local GotoFile = {}

--- 'includeexpr' value that calls `resolve`.
GotoFile.EXPR = "v:lua.require'agentic.goto_file'.resolve(v:fname)"

--- SKILL.md of the skill under the cursor, written `/skill:name` or `/name`,
--- as the provider of the session that owns the current buffer reported it.
--- Returns `fname` unchanged when the cursor is on no skill
--- name, the buffer has no session, or the session has no such skill, so gf
--- reports its own E447.
--- @param fname string Name under the cursor (`v:fname`)
--- @return string path
function GotoFile.resolve(fname)
    local name = fname:match("^/([%w-]+)$")
    if not name or name == "skill" then
        -- 'isfname' has no `:`, so `v:fname` holds only one part of `/skill:name`.
        name = vim.fn.expand("<cWORD>"):match("^[^%w/]*/skill:([%w-]+)")
    end
    if not name then
        return fname
    end
    local session = SessionRegistry.owner_of_buf(vim.api.nvim_get_current_buf())
    return session and session:command_path("skill:" .. name) or fname
end

return GotoFile
