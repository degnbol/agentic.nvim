--- @class agentic.utils.SpawnEnv
local M = {}

--- The editor's environment with `additions`, as the `K=V` list that
--- `vim.uv.spawn` takes. libuv gives a process only the environment it is
--- given, so the editor's must be in the list.
--- @param additions table<string, string> Variables to add or replace
--- @return string[]
function M.list(additions)
    local list = {} --- @type string[]
    for k, v in pairs(vim.tbl_extend("force", vim.fn.environ(), additions)) do
        table.insert(list, k .. "=" .. v)
    end
    return list
end

return M
