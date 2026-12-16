local SessionRegistry = require("agentic.session_registry")

--- Resolves file names that gf cannot find in an Agentic buffer.
--- @class agentic.GotoFile
local GotoFile = {}

--- 'includeexpr' value that calls `resolve`.
GotoFile.EXPR = "v:lua.require'agentic.goto_file'.resolve(v:fname)"

--- The file that defines the command under the cursor, as the provider of the
--- session that owns the current buffer reported it. `/skill:name` names a
--- skill; `/name` names the command `name`, else the skill `name`; a bare
--- `name` names the skill `name`. gf calls 'includeexpr' only when no file
--- `fname` exists, so a file of that name wins. Returns `fname` unchanged when
--- the cursor is on no command, the buffer has no session, or the session has
--- no such command, so gf reports its own E447.
--- @param fname string Name under the cursor (`v:fname`)
--- @return string path
function GotoFile.resolve(fname)
    local session = SessionRegistry.owner_of_buf(vim.api.nvim_get_current_buf())
    if not session then
        return fname
    end
    -- 'isfname' has no `:`, so `v:fname` holds only one part of `/skill:name`.
    local skill = vim.fn.expand("<cWORD>"):match("^[^%w/]*/skill:([%w-]+)")
    if skill then
        return session:command_path("skill:" .. skill) or fname
    end
    local name = fname:match("^/([%w_.-]+)$")
    if name then
        return session:command_path(name)
            or session:command_path("skill:" .. name)
            or fname
    end
    return session:command_path("skill:" .. fname) or fname
end

return GotoFile
